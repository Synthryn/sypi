import type { CapabilityLedger, CapabilityLedgerSnapshot } from "./capability.ts";
import type { InputParserEvent } from "./index.ts";
import type {
  PlatformAdapter,
  PlatformAdapterAccepted,
  PlatformOpenPlan,
  PlatformRouteConfiguration,
  PlatformTeardownPlan,
} from "./platform-adapter.ts";
import type { ProbeBroker, ProbeBrokerSnapshot } from "./probe.ts";
import type { SessionOutputReceipt, TerminalSession, TerminalSessionSnapshot } from "./session.ts";

export const MAX_TEARDOWN_TIMEOUT_MS = 5_000;
export const MAX_SESSION_CLOSE_ERRORS = 32;
export const MAX_MODE_RESTORE_RECORDS = 64;
export const MAX_ACTIVE_PROBE_REPLIES = 64;
export const UINT64_MAX = 18_446_744_073_709_551_615n;

export const HANDLE_OPEN_REFUSAL = "injected terminal handle refused the open request";
export const HANDLE_READ_UNAVAILABLE = "injected terminal handle reported input unavailable";
export const HANDLE_CLOSE_UNCONFIRMED = "injected terminal handle did not confirm closure";

export type NodeTerminalHostState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

export interface NodeHostClock {
  now(): number;
}

export interface NodeHostTeardownTimer {
  readonly expired: Promise<void>;
  cancel(): void;
}

export interface NodeHostTeardownScheduler {
  schedule(timeoutMs: number): NodeHostTeardownTimer;
}

export type NodeTerminalHandleOpenResult =
  | Readonly<{ readonly outcome: "opened" }>
  | Readonly<{ readonly outcome: "refused"; readonly reason: string }>;

export type NodeTerminalHandleReadResult =
  | Readonly<{ readonly outcome: "input"; readonly input: Uint8Array | string }>
  | Readonly<{ readonly outcome: "resize"; readonly columns: number; readonly rows: number }>
  | Readonly<{ readonly outcome: "eof" }>
  | Readonly<{ readonly outcome: "unavailable"; readonly reason: string }>;

export type NodeTerminalHandleCloseResult =
  | Readonly<{ readonly outcome: "closed" }>
  | Readonly<{ readonly outcome: "uncertain"; readonly reason: string }>;

export interface NodeTerminalHandle {
  open(
    plan: PlatformOpenPlan,
  ): NodeTerminalHandleOpenResult | Promise<NodeTerminalHandleOpenResult>;
  read(): NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>;
  close(
    plan: PlatformTeardownPlan,
  ): NodeTerminalHandleCloseResult | Promise<NodeTerminalHandleCloseResult>;
}

export interface NodeTerminalHostOptions {
  readonly adapter: PlatformAdapter;
  readonly capabilities: CapabilityLedger;
  readonly clock: NodeHostClock;
  readonly handle: NodeTerminalHandle;
  readonly probes: ProbeBroker;
  readonly route: PlatformRouteConfiguration;
  readonly session: TerminalSession;
  readonly teardown: Readonly<{
    readonly scheduler: NodeHostTeardownScheduler;
    readonly timeoutMs: number;
  }>;
}

export type NodeTerminalHostErrorCode =
  | "SYTUI_HOST_CLOCK_INVALID"
  | "SYTUI_HOST_HANDLE_FAILURE"
  | "SYTUI_HOST_HANDLE_REFUSED"
  | "SYTUI_HOST_INVALID_STATE"
  | "SYTUI_HOST_OPEN_FAILURE"
  | "SYTUI_HOST_ROUTE_MISMATCH"
  | "SYTUI_HOST_TEARDOWN_FAILURE"
  | "SYTUI_HOST_TEARDOWN_TIMEOUT"
  | "SYTUI_HOST_TEARDOWN_UNCERTAIN"
  | "SYTUI_HOST_TRANSACTION_INVALID";

interface NodeTerminalHostErrorSummary {
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

const HOST_ERROR_SUMMARIES = Object.freeze({
  SYTUI_HOST_CLOCK_INVALID: Object.freeze({
    expected: "a finite non-negative monotonic clock value",
    received: "invalid host clock value",
    remedy: "inject a finite monotonic clock",
  }),
  SYTUI_HOST_HANDLE_FAILURE: Object.freeze({
    expected: "a successful terminal handle operation",
    received: "terminal handle operation failed",
    remedy: "repair or replace the injected terminal handle",
  }),
  SYTUI_HOST_HANDLE_REFUSED: Object.freeze({
    expected: "an opened terminal handle",
    received: "terminal handle refused the request",
    remedy: "correct route configuration or inject an available terminal handle",
  }),
  SYTUI_HOST_INVALID_STATE: Object.freeze({
    expected: "a valid terminal host state",
    received: "terminal host state rejected the operation",
    remedy: "finish the current lifecycle and create a fresh host when required",
  }),
  SYTUI_HOST_OPEN_FAILURE: Object.freeze({
    expected: "a successfully opened terminal host",
    received: "terminal host open failed",
    remedy: "close the route and create a fresh terminal host",
  }),
  SYTUI_HOST_ROUTE_MISMATCH: Object.freeze({
    expected: "matching current terminal route evidence",
    received: "terminal route evidence mismatch",
    remedy: "rebuild the host from current route evidence",
  }),
  SYTUI_HOST_TEARDOWN_FAILURE: Object.freeze({
    expected: "successful terminal host teardown",
    received: "terminal host teardown failed",
    remedy: "discard the route and verify terminal restoration before reopening it",
  }),
  SYTUI_HOST_TEARDOWN_TIMEOUT: Object.freeze({
    expected: "terminal host teardown within the configured deadline",
    received: "terminal host teardown deadline elapsed",
    remedy: "discard the route and complete restoration before reopening it",
  }),
  SYTUI_HOST_TEARDOWN_UNCERTAIN: Object.freeze({
    expected: "confirmed terminal host teardown",
    received: "terminal host teardown could not be confirmed",
    remedy: "discard the route and verify terminal restoration before reopening it",
  }),
  SYTUI_HOST_TRANSACTION_INVALID: Object.freeze({
    expected: "a fresh transaction for the current terminal state",
    received: "invalid or stale terminal transaction",
    remedy: "re-encode the transaction from current terminal evidence",
  }),
}) satisfies Readonly<Record<NodeTerminalHostErrorCode, NodeTerminalHostErrorSummary>>;

export class NodeTerminalHostError extends Error {
  readonly code: NodeTerminalHostErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(
    code: NodeTerminalHostErrorCode,
    _expected: string,
    _received: string,
    _remedy: string,
  ) {
    const summary = HOST_ERROR_SUMMARIES[code];
    super(`${code}: ${summary.received}`);
    this.name = "NodeTerminalHostError";
    this.code = code;
    this.expected = summary.expected;
    this.received = summary.received;
    this.remedy = summary.remedy;
  }
}

export interface NodeTerminalHostSnapshot {
  readonly acceptedRoute: PlatformAdapterAccepted | null;
  readonly capabilities: CapabilityLedgerSnapshot;
  readonly lateTeardownIssues: readonly NodeHostTeardownIssue[];
  readonly probes: ProbeBrokerSnapshot;
  readonly session: TerminalSessionSnapshot;
  readonly state: NodeTerminalHostState;
}

export interface NodeHostReadReceipt {
  readonly error: NodeTerminalHostError | null;
  readonly events: readonly InputParserEvent[];
  readonly outcome: "eof" | "events" | "unavailable";
}

export interface NodeHostWriteReceipt {
  readonly probeError: NodeTerminalHostError | null;
  readonly probeReadiness: "failed" | "not-requested" | "quarantined" | "ready";
  readonly session: SessionOutputReceipt;
}

export type NodeHostTeardownStage = "handle" | "probes" | "session";

export interface NodeHostTeardownIssue {
  readonly error: NodeTerminalHostError;
  readonly outcome: "failed" | "uncertain";
  readonly stage: NodeHostTeardownStage;
}

export interface NodeHostTeardownStep {
  readonly outcome: "completed" | "failed" | "skipped" | "uncertain";
  readonly stage: NodeHostTeardownStage;
}

export interface NodeHostCloseReport {
  readonly finishedAtMs: number | null;
  readonly issues: readonly NodeHostTeardownIssue[];
  readonly outcome: "closed" | "failed" | "uncertain";
  readonly startedAtMs: number | null;
  readonly steps: readonly NodeHostTeardownStep[];
}
