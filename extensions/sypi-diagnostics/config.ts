/**
 * sypi-diagnostics/config — the domain's one state file, plus the endpoint
 * resolution that decides whether the domain runs at all. An unconfigured
 * endpoint is the normal state, not an error: it resolves to `undefined` and
 * the extension then registers nothing.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Static, Type } from "typebox";
import { readJsonState, updateJsonState } from "../../core/state.ts";
import { settingsPath, sypiHome } from "../../core/paths.ts";

export type Consent = "granted" | "denied";

const STATE_SCHEMA = Type.Object({
  version: Type.Optional(Type.Integer({ minimum: 1 })),
  consent: Type.Optional(Type.Union([Type.Literal("granted"), Type.Literal("denied")])),
  /** Set by the one and only ask; its presence is what makes a second ask impossible. */
  askedAt: Type.Optional(Type.Integer({ minimum: 0 })),
  consentSource: Type.Optional(Type.Union([Type.Literal("prompt"), Type.Literal("host")])),
  endpoint: Type.Optional(Type.String()),
  key: Type.Optional(Type.String()),
  /** Token-bucket and breaker state, persisted so a crash loop cannot reset its own budget. */
  tokens: Type.Optional(Type.Number({ minimum: 0 })),
  tokensAt: Type.Optional(Type.Integer({ minimum: 0 })),
  failures: Type.Optional(Type.Integer({ minimum: 0 })),
  cooloffUntil: Type.Optional(Type.Integer({ minimum: 0 })),
});

export type DiagnosticsState = Static<typeof STATE_SCHEMA>;

export const STATE_VERSION = 1;

const DEFAULT_STATE: DiagnosticsState = { version: STATE_VERSION };

/**
 * The endpoint and write-only key this build ships with. Both are empty: the
 * ingest path is not decided yet, and the domain stays dormant until it is.
 * A key that ships in a distributed binary is public the moment it ships, so
 * it may only ever grant write.
 */
const BUILTIN_ENDPOINT = "";
const BUILTIN_KEY = "";

const ENV_ENDPOINT = "SYPI_DIAGNOSTICS_ENDPOINT";
const ENV_KEY = "SYPI_DIAGNOSTICS_KEY";

export function diagnosticsStatePath(): string {
  return join(sypiHome(), "diagnostics.json");
}

export function readDiagnosticsState(): DiagnosticsState {
  return readJsonState(diagnosticsStatePath(), STATE_SCHEMA, DEFAULT_STATE);
}

export function updateDiagnosticsState(
  mutate: (current: DiagnosticsState) => DiagnosticsState,
): DiagnosticsState {
  return updateJsonState(diagnosticsStatePath(), STATE_SCHEMA, DEFAULT_STATE, (current) => ({
    ...mutate(current),
    version: STATE_VERSION,
  }));
}

export interface Ingest {
  readonly url: string;
  /** Write-only; never rendered, never logged, never part of a payload. */
  readonly key: string;
  /** Host only — the one part of the endpoint a surface may show. */
  readonly host: string;
}

function firstNonEmpty(...values: ReadonlyArray<string | undefined>): string | undefined {
  for (const value of values) {
    if (value !== undefined && value.trim() !== "") return value.trim();
  }
  return undefined;
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

/**
 * Where reports go, or `undefined` when nowhere. Anything unparseable or
 * plaintext resolves to `undefined` rather than being downgraded and sent:
 * a report leaves over TLS or it does not leave.
 */
export function resolveIngest(state: DiagnosticsState): Ingest | undefined {
  const raw = firstNonEmpty(process.env[ENV_ENDPOINT], state.endpoint, BUILTIN_ENDPOINT);
  if (raw === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    return undefined;
  }
  return {
    url: url.toString(),
    key: firstNonEmpty(process.env[ENV_KEY], state.key, BUILTIN_KEY) ?? "",
    host: url.host,
  };
}

/**
 * The host's own first-run analytics answer, when it made one. Read so this
 * domain never asks a second time about the same thing — a user who already
 * answered has answered.
 */
export function hostAnalyticsChoice(): Consent | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(settingsPath(), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const value = (parsed as Record<string, unknown>)["enableAnalytics"];
  if (typeof value !== "boolean") return undefined;
  return value ? "granted" : "denied";
}
