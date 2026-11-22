/** What the client can ask of the runtime, as the actions and the run-control feature see it. */
export type ControlResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** `once` allows this one request, `always` grants it from now on, `deny` refuses it. */
export type ApprovalChoice = "once" | "always" | "deny";

/** A workspace file a prompt mentions: its path and, when only part is meant, 1-based inclusive lines. */
export interface FileRef {
  readonly path: string;
  readonly from?: number;
  readonly to?: number;
}

export interface RuntimeControl {
  /**
   * Submit `text` as a prompt to the active session; the runtime reads each of `attachments` inside
   * the workspace and sends it to the model with the prompt. Resolves once the runtime admitted or
   * refused it, and refuses the whole prompt when an attachment cannot be read.
   */
  send(text: string, attachments?: readonly FileRef[]): Promise<ControlResult>;
  /**
   * Run `command` as the user's own shell command in the workspace. The runtime applies the same
   * grants and approvals as for the agent's commands and streams the output into the transcript;
   * resolves once the command started or was refused. `addToContext` shares its output with the
   * model on the next prompt.
   */
  shell(command: string, addToContext: boolean): Promise<ControlResult>;
  /**
   * Ask the runtime to stop what is running: the user's shell command if there is one, else the
   * active run. Resolves once the request was acknowledged, not when the work ended.
   */
  stop(): Promise<ControlResult>;
  /**
   * Answer the approval `approvalId` and no other. Refuses, without answering anything, when the
   * runtime no longer has that approval pending (it was resolved elsewhere or the run ended).
   */
  approve(approvalId: string, choice: ApprovalChoice): Promise<ControlResult>;
  /** What the runtime says about the context window; `undefined` before any request measured it. */
  context?(): Promise<ContextView | undefined>;
  /** Called whenever the runtime reports a change in the context readback. Returns the unsubscribe. */
  onContextChanged?(listener: () => void): () => void;
  /**
   * Compact the conversation before the next request (`instructions` steer the summary), or with
   * `cancel` withdraw one not yet started. Resolves `ok` once the runtime has staged or withdrawn it.
   */
  compact?(request: {
    readonly instructions?: string;
    readonly cancel?: boolean;
  }): Promise<ControlResult>;
  /** Answer the compaction consent the runtime is waiting for. */
  decideCompaction?(choice: "once" | "decline"): Promise<ControlResult>;
  /** One question on a thread of its own that reads and writes nothing of the conversation. */
  side?: {
    ask(askId: string, question: string): Promise<SideOutcome>;
    cancel(askId: string): Promise<ControlResult>;
  };
  /** Move the session to another directory: the runtime restarts there and a session of its own opens. */
  changeDirectory?(directory: string): Promise<DirectoryResult>;
  /** Present only when the goal package is installed: the session's durable goal. */
  goal?: GoalControl;
}

/** The session's goal as the goal package reports it. */
export interface GoalView {
  readonly objective: string;
  readonly status: "active" | "paused" | "complete";
  /** Steps recorded so far. */
  readonly step: number;
  /** Planned steps, when the goal knows them. */
  readonly total?: number;
  /** The latest progress note. */
  readonly note?: string;
}

export interface GoalControl {
  /** The current goal; `undefined` while the session has none. */
  state(): Promise<GoalView | undefined>;
  /** Called whenever the goal changes. Returns the unsubscribe. */
  onChanged(listener: () => void): () => void;
  start(objective: string): Promise<ControlResult>;
  resume(): Promise<ControlResult>;
  /** Pause: no further steps start until resumed. */
  stop(): Promise<ControlResult>;
}

/** The runtime's compaction states, as the readback names them. */
export type ContextPhase =
  | "ready"
  | "awaiting-consent"
  | "preparing"
  | "committed"
  | "declined"
  | "failed"
  | "cancelled"
  | "blocked";

/** The context readback of the latest request, reduced to what the surfaces show. */
export interface ContextView {
  readonly phase: ContextPhase;
  /** Share of the window the request used (1 = full); `null` when the model's limits are unknown. */
  readonly ratio: number | null;
  /** The runtime's own words for the state. */
  readonly reason: string;
  /** Identifies the request the readback is about, so one compaction is reported once. */
  readonly requestId: string;
  /** Text of the checkpoint a committed compaction installed. */
  readonly summary: string | undefined;
  /** How many records that compaction replaced. */
  readonly replaced: number | undefined;
}

/** What a side question cost, as the provider reported it; null where it stated nothing. */
export interface SideUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly totalTokens: number | null;
  readonly costUsd: number | null;
}

export type SideOutcome =
  | { readonly status: "answered"; readonly text: string; readonly usage?: SideUsage }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly reason: string; readonly usage?: SideUsage };

export type DirectoryResult =
  | {
      readonly ok: true;
      /** The directory now served, as the runtime resolved it. */
      readonly workspace: string;
      readonly profile: string;
      /** The session the new runtime opened, to show next. */
      readonly sessionId: string | undefined;
    }
  | { readonly ok: false; readonly reason: string };

export const failure = (error: unknown): ControlResult => ({
  ok: false,
  reason: error instanceof Error ? error.message : String(error),
});
