/**
 * sypi-diagnostics/config — the domain's one state file, plus the endpoint
 * resolution that decides whether the domain runs at all. An unconfigured
 * endpoint is the normal state, not an error: it resolves to `undefined` and
 * the extension then registers nothing.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type Static, Type } from "typebox";
import { readJsonState, updateJsonState } from "../../core/state.ts";
import { sypiHome } from "../../core/paths.ts";

export type Consent = "granted" | "denied";

const STATE_SCHEMA = Type.Object({
  version: Type.Optional(Type.Integer({ minimum: 1 })),
  consent: Type.Optional(Type.Union([Type.Literal("granted"), Type.Literal("denied")])),
  /** Set by the one and only ask; its presence is what makes a second ask impossible. */
  askedAt: Type.Optional(Type.Integer({ minimum: 0 })),
  /**
   * Only ever `prompt`. The literal is kept so a state file written by a build
   * that imported another vendor's analytics answer fails validation and reads
   * back as unanswered, rather than migrating into a consent nobody gave us.
   */
  consentSource: Type.Optional(Type.Literal("prompt")),
  /** Random, never derived. Minted on first grant; see {@link ensureInstallId}. */
  installId: Type.Optional(Type.String()),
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
 * The id that groups one install's reports, minted on first use and never
 * again. Random and only random: nothing about the machine, the account, or
 * anything else on disk contributes to it, so it identifies an install to
 * itself over time and to nothing else ever.
 */
export function ensureInstallId(): string {
  const existing = readDiagnosticsState().installId;
  if (existing !== undefined) return existing;
  const minted = randomUUID();
  // The lock inside the update decides; a racing process that got there first
  // keeps its id and this one's freshly minted value is discarded.
  return (
    updateDiagnosticsState((current) => ({
      ...current,
      installId: current.installId ?? minted,
    })).installId ?? minted
  );
}
