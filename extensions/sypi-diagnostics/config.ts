/**
 * sypi-diagnostics/config — the domain's one state file and the dormant,
 * product-owned transport seam. No user setting or environment variable can
 * make diagnostics send.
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
  /** Token-bucket and breaker state, persisted so a crash loop cannot reset its own budget. */
  tokens: Type.Optional(Type.Number({ minimum: 0 })),
  tokensAt: Type.Optional(Type.Integer({ minimum: 0 })),
  failures: Type.Optional(Type.Integer({ minimum: 0 })),
  cooloffUntil: Type.Optional(Type.Integer({ minimum: 0 })),
});

export type DiagnosticsState = Static<typeof STATE_SCHEMA>;

export const STATE_VERSION = 1;

const DEFAULT_STATE: DiagnosticsState = { version: STATE_VERSION };

export function diagnosticsStatePath(): string {
  return join(sypiHome(), "diagnostics.json");
}

export function readDiagnosticsState(): DiagnosticsState {
  return readJsonState(diagnosticsStatePath(), STATE_SCHEMA, DEFAULT_STATE);
}

export function updateDiagnosticsState(
  mutate: (current: DiagnosticsState) => DiagnosticsState,
): DiagnosticsState {
  return updateJsonState(diagnosticsStatePath(), STATE_SCHEMA, DEFAULT_STATE, (current) => {
    const {
      endpoint: _endpoint,
      key: _key,
      ...persisted
    } = current as DiagnosticsState & {
      endpoint?: unknown;
      key?: unknown;
    };
    const {
      endpoint: _nextEndpoint,
      key: _nextKey,
      ...next
    } = mutate(persisted) as DiagnosticsState & {
      endpoint?: unknown;
      key?: unknown;
    };
    return { ...next, version: STATE_VERSION };
  });
}

export interface Ingest {
  readonly url: string;
  /** Write-only; never rendered, never logged, never part of a payload. */
  readonly key: string;
  /** Host only — the one part of the endpoint a surface may show. */
  readonly host: string;
}

/**
 * The future relay must be an immutable product-owned HTTPS destination with
 * a write-only credential baked into the build. Until that service exists,
 * no configuration can activate this domain.
 */
const PRODUCT_OWNED_INGEST: Ingest | undefined = undefined;

/**
 * Where reports go. This remains a seam for the future product-owned relay;
 * persisted state and process environment are deliberately not inputs.
 */
export function resolveIngest(_state: DiagnosticsState): Ingest | undefined {
  return PRODUCT_OWNED_INGEST;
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
