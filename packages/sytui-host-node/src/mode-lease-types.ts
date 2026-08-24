export type TerminalMode =
  | "alternate-screen"
  | "bracketed-paste"
  | "cursor"
  | "focus"
  | "mouse"
  | "raw";

export type ModeSurfaceKind = "fullscreen" | "inline" | "fixed";
export type ModePriorState = "disabled" | "enabled" | "unknown";
export type ModeLeaseState = "acquired" | "released" | "restoring";

export interface ModeController {
  read(mode: TerminalMode): ModePriorState | Promise<ModePriorState>;
  set(mode: TerminalMode, enabled: boolean): void | Promise<void>;
}

export const NOOP_MODE_CONTROLLER: ModeController = Object.freeze({
  read: () => "unknown" as const,
  set: () => undefined,
});

export type ModeLeaseErrorCode =
  | "SYTUI_MODE_INVALID_SURFACE"
  | "SYTUI_MODE_CONTROLLER_FAILURE"
  | "SYTUI_MODE_LIMIT_EXCEEDED"
  | "SYTUI_MODE_CLOSED";

export class ModeLeaseError extends Error {
  readonly code: ModeLeaseErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: ModeLeaseErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "ModeLeaseError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export interface ModeLeaseRequest {
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
}

export interface ModeLeaseRecord {
  readonly mode: TerminalMode;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  readonly count: number;
  readonly priorState: ModePriorState;
  readonly targetState: "enabled";
  readonly state: ModeLeaseState;
}

export interface ModeLeaseResult {
  readonly mode: TerminalMode;
  readonly surfaceId: string;
  readonly restored: boolean;
  readonly record: ModeLeaseRecord;
  readonly error: ModeLeaseError | null;
}

export interface ModeRestoreReport {
  readonly restored: readonly ModeLeaseRecord[];
  readonly errors: readonly ModeLeaseError[];
}

export interface ModeLeaseToken {
  readonly mode: TerminalMode;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  release(): Promise<ModeLeaseResult>;
}

export interface ModeLeaseSnapshot {
  readonly epoch: string;
  readonly suspended: boolean;
  readonly leases: readonly ModeLeaseRecord[];
}
