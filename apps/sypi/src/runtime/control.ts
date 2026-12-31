import type { HistoryMessage } from "../state/history.ts";
import type { ModelRole } from "../../../../packages/protocol/src/model-controls.ts";
import type { TurnsControl } from "./turns-control.ts";
import type { AddressControl } from "./address-types.ts";
import type {
  CompactionState,
  ContextControl,
  ContextTrigger,
  LibraryRemoval,
} from "./context-control.ts";
import type { DirectoriesControl } from "./directories-control.ts";
import type { ForkControl } from "./fork-control.ts";
import type { HandoffControl } from "./handoff-control.ts";
import type { HostToolControl } from "./host-tool-control.ts";
import type { InstructionPreviewControl } from "./instructions.ts";
import type { ToolPreviewControls } from "./tools.ts";
import type { JobOutputResult } from "./job-control.ts";
import type { OriginalsControl } from "./originals.ts";
import type { PackControl } from "./pack-control.ts";
import type { PluginOutcomeControl } from "./plugin-outcomes.ts";
import type { SavedRequestsControl } from "./saved-requests.ts";
import type { StatsSource } from "./stats-source.ts";
import type { DirectoryResult } from "./directory-result.ts";
export type ControlResult =
  | {
      readonly ok: true;
      /** Something done, but the person should know more (shown as a notice). */
      readonly note?: string;
      /** The run a sent message starts, when it was sent as a submission. */
      readonly submissionId?: string;
      /** A command's request to keep working, as the person decided it (set only when one was made). */
      readonly continuation?: "armed" | "denied" | "refused";
      readonly shellId?: string;
    }
  | { readonly ok: false; readonly reason: string; readonly fix?: string };

/** The session the runtime serves after a switch, or why it did not switch. */
export type SessionSwitch =
  | { readonly ok: true; readonly sessionId: string }
  | { readonly ok: false; readonly reason: string };

/** `session`: this exact command again, without asking, until the session ends; commands only. */
export type ApprovalChoice = "once" | "session" | "always" | "deny";

/**
 * The changes (hunks, zero-based, in the order the diff draws them) of a file edit the person kept,
 * and the new text they typed for some. With `once`, the runtime writes exactly this selection and
 * tells the model; it refuses a selection that does not fit the edit.
 */
export interface ApprovalReview {
  readonly accepted: readonly number[];
  readonly edits: readonly { readonly hunk: number; readonly text: string }[];
}

/** A workspace file a prompt mentions: its path and, when only part is meant, 1-based inclusive lines. */
export interface FileRef {
  readonly path: string;
  readonly from?: number;
  readonly to?: number;
}

/** A picture attached to a prompt: PNG, JPEG, GIF or WebP bytes as base64, which the model sees as an image part. */
export interface ImagePart {
  readonly name: string;
  readonly mimeType: string;
  readonly data: string;
}

/** What the client can ask of the runtime, as the actions and the run-control feature see it. */
export interface RuntimeControl
  extends AddressControl, ContextControl, PluginOutcomeControl, ToolPreviewControls {
  /**
   * Submit `text` to the active session with `files` (read inside the workspace) and `images`.
   * Resolves once admitted or refused; one unreadable file refuses it all. `role` picks the model.
   */
  send(
    text: string,
    files?: readonly FileRef[],
    images?: readonly ImagePart[],
    role?: ModelRole,
  ): Promise<ControlResult>;
  /**
   * Run `command` as the user's own shell command in the workspace. The runtime applies the same
   * grants and approvals as for the agent's commands and streams the output into the transcript;
   * resolves once the command started or was refused. `addToContext` shares its output with the
   * model on the next prompt.
   */
  shell(command: string, addToContext: boolean): Promise<ControlResult>;
  /** Stop the user's shell command, else the active run. Resolves once acknowledged, not once it ended. */
  stop(): Promise<ControlResult>;
  /** Hand `text` to the running turn, read at its next safe boundary instead of queued. */
  steer?(text: string): Promise<ControlResult>;
  /**
   * Answer the approval `approvalId` and no other. Refuses, without answering anything, when the
   * runtime no longer has that approval pending (it was resolved elsewhere or the run ended).
   * With `always`, `pattern` names one of the offered patterns (`ApprovalDetail.patterns`); without
   * it the exact request is granted.
   */
  approve(
    approvalId: string,
    choice: ApprovalChoice,
    pattern?: string,
    review?: ApprovalReview,
    /** With `deny` of a command: what to do instead; the model reads it as the reason. */
    note?: string,
  ): Promise<ControlResult>;
  /**
   * Answer the question `askId` the model asked, with the options ticked and any words, or `null` to
   * skip it. Refuses, answering nothing, when the question is no longer waiting.
   */
  answerAsk?(
    askId: string,
    answer: { readonly selected: readonly string[]; readonly text: string } | null,
  ): Promise<ControlResult>;
  /** Stops the time limit of the question `askId`, which the person has started on. */
  holdAsk?(askId: string): Promise<ControlResult>;
  readonly hostTools?: HostToolControl;
  /** Stop the background command `jobId`; refuses when it is no longer running. */
  cancelJob?(jobId: string): Promise<ControlResult>;
  /** Up to `limit` bytes of the output of background job `jobId` from `offset`. */
  jobOutput?(jobId: string, offset: number, limit: number): Promise<JobOutputResult>;
  /** What the runtime says about the context window; `undefined` before any request measured it. */
  context?(): Promise<ContextView | undefined>;
  /** Called whenever the runtime reports a change in the context readback. Returns the unsubscribe. */
  onContextChanged?(listener: () => void): () => void;
  /** Compact before the next request (`instructions` steer the summary; `method: "shake"` trims old tool results, no model call), or `cancel` one not yet started. */
  compact?(request: {
    readonly instructions?: string;
    readonly cancel?: boolean;
    readonly method?: "shake";
  }): Promise<ControlResult>;
  /** Answer the compaction consent the runtime is waiting for. */
  decideCompaction?(choice: "once" | "decline"): Promise<ControlResult>;
  /** One question on a thread of its own that reads and writes nothing of the conversation. */
  side?: {
    /** `context` is the conversation so far; the side thread reads it and can change nothing. */
    ask(askId: string, question: string, context?: string): Promise<SideOutcome>;
    cancel(askId: string): Promise<ControlResult>;
  };
  /** Move the session to another directory: the runtime restarts there and a session of its own opens. */
  changeDirectory?(directory: string): Promise<DirectoryResult>;
  /** Present only when the goal package is installed: the session's durable goal. */
  goal?: GoalControl;
  /** The runtime's session catalogue; absent when the runtime keeps none. */
  library?: LibraryControl | undefined;
  /** Start a fresh session named `name` under the active session's profile and serve it from now on. */
  newSession?: (options?: { readonly leaveRunning?: boolean }) => Promise<SessionSwitch>;
  /** Fork the active session through a message into a new session; absent when the runtime cannot. */
  fork?: ForkControl | undefined;
  /** Summarize the active session and continue it in a new one; absent when the runtime cannot. */
  handoff?: HandoffControl | undefined;
  /** Extra directories of the session's workspace; absent when the runtime cannot hold them. */
  directories?: DirectoriesControl | undefined;
  /** Called when a package asks to show a workspace file in the editor pane (an absolute path); returns the unsubscribe. */
  onPluginOpenFile?: (listener: (request: PluginOpenFile) => void) => () => void;
  /** Called when a package asks to open an address in the person's browser (consent already given); returns the unsubscribe. */
  onPluginOpenUrl?: (listener: (url: string) => void) => () => void;
  onPluginHandoff?: (listener: (note: string) => void) => () => void;
  /** Older saved messages of the active session; absent when the runtime keeps none. */
  history?: HistoryControl | undefined;
  /** Token and cost totals of the active session's requests; `undefined` with no session open. */
  usage?: (() => Promise<SessionUsage | undefined>) | undefined;
  /** The saved requests of the active session and their provider receipts. */
  savedRequests?: SavedRequestsControl | undefined;
  /** Saved requests of every session, for the stats page; absent when the runtime cannot page them. */
  stats?: StatsSource | undefined;
  /** Stored originals of tool outputs. */
  originals?: OriginalsControl | undefined;
  /** The instructions the next admission would compose. */
  instructionPreview?: InstructionPreviewControl | undefined;
}
/** A package's request to show `path` in the editor pane, with the cursor on `line` when it names one. */
export interface PluginOpenFile {
  readonly path: string;
  readonly line?: number;
}

/** The session's goal as the goal package reports it. */
export interface GoalView {
  readonly objective: string;
  /** `limited`: the token budget is spent; `blocked`: the agent needs the person. */
  readonly status: "active" | "paused" | "limited" | "blocked" | "complete";
  /** Continuation turns the goal has started. */
  readonly step: number;
  /** The latest progress note. */
  readonly note?: string;
  /** Tokens spent on the goal. */
  readonly tokensUsed: number;
  /** The token budget, when the goal has one. */
  readonly tokenBudget?: number;
  /** Seconds the goal has been active, as of the package's last update. */
  readonly elapsedSeconds: number;
  readonly cost?: string; // The package's words on the spend, for a priced model.
}

export interface GoalControl {
  /** The current goal; `undefined` while the session has none. */
  state(): Promise<GoalView | undefined>;
  /** Called whenever the goal changes. Returns the unsubscribe. */
  onChanged(listener: () => void): () => void;
  /** Start a goal, or run any other `/goal` argument (`budget 200k`, `status`...) as typed. */
  start(text: string): Promise<ControlResult>;
  resume(): Promise<ControlResult>;
  /** Pause: no further turns start until resumed. */
  pause(): Promise<ControlResult>;
  /** Mark the goal done as the person's own decision. */
  complete(): Promise<ControlResult>;
  /** Forget the goal. */
  drop(): Promise<ControlResult>;
}

export interface LibraryControl extends LibraryRemoval {
  /** Every session the catalogue holds, archived ones included. */
  list(): Promise<readonly LibrarySession[]>;
  /** Change one session's metadata; refuses when someone changed it since `session` was read. */
  update(session: LibrarySession, change: LibraryChange): Promise<LibraryResult>;
  /**
   * Make `session` the one the composer continues: the runtime serves it from now on, so the next
   * send lands in it. Refuses, saying why, while a run is active. Absent when the runtime cannot
   * switch sessions.
   */
  resume?: (session: Pick<LibrarySession, "id" | "title">) => Promise<SessionSwitch>;
  profileId?: () => string | undefined;
  /** Saved admissions, saved-message search and session filters; absent when the runtime has none. */
  recorded?: RecordedControl | undefined;
  /** Writing a session to a pack file and importing one; absent when the runtime cannot. */
  pack?: PackControl | undefined;
}

/** One page of a saved list; `next` continues it, `undefined` at the end. */
export interface Paged<T> {
  readonly items: readonly T[];
  readonly next: string | undefined;
}

/** A saved admission: one prompt of a session and how it ended. */
export interface AdmissionRow {
  readonly submissionId: string;
  readonly profileId: string;
  /** Decimal string; larger is more recent. */
  readonly sequence: string;
  readonly completed: boolean;
}

/** A saved message that matched a search. */
export interface SavedMessageHit {
  readonly sessionId: string;
  readonly submissionId: string;
  readonly sequence: string;
  readonly kind: "user" | "assistant";
  readonly excerpt: string;
}

/** The runtime's recovery state of a saved session. */
export const RECOVERY_STATES = ["pending", "outcome-unknown", "completed", "terminal"] as const;
export type RecoveryName = (typeof RECOVERY_STATES)[number];
/** A stored message as read back, one per sequence number. */
export interface StoredMessage {
  readonly sequence: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface RecordedControl extends TurnsControl {
  /** The admissions of one stored session, newest first. */
  admissions(sessionId: string, cursor?: string): Promise<Paged<AdmissionRow>>;
  /** The runtime's metadata of one admission as `name: value` lines; `undefined` when it has none. */
  preview(submissionId: string): Promise<readonly string[] | undefined>;
  /** Saved messages containing `query`, across every session. */
  search(query: string, cursor?: string): Promise<Paged<SavedMessageHit>>;
  /** Ids of every session recorded under `profileId` and in `state`; `null` leaves that open. */
  matching(filter: {
    readonly profileId: string | null;
    readonly state: RecoveryName | null;
  }): Promise<ReadonlySet<string>>;
  /** The first thing the user said in a stored session; `undefined` when it has no stored message. */
  opening(sessionId: string): Promise<string | undefined>;
  /** The last `count` stored messages of a session across its admissions, oldest first. */
  recent(sessionId: string, count: number): Promise<readonly StoredMessage[]>;
  /** The stored messages of one admission, or of the latest one when `submissionId` is absent. */
  messages(
    sessionId: string,
    submissionId?: string,
  ): Promise<
    | { readonly ok: true; readonly messages: readonly StoredMessage[] }
    | { readonly ok: false; readonly reason: string }
  >;
}

/** One saved message of the active session, as a page of older history returns it. */
export type HistoryEntry = HistoryMessage;

export interface HistoryPage {
  readonly cursor: string;
  /** `null` when nothing older is saved. */
  readonly next: string | null;
  /** Oldest first. */
  readonly entries: readonly HistoryEntry[];
}

export interface HistoryControl {
  /** Names the session and profile pages come from; changes when either does. */
  owner(): string | undefined;
  /**
   * The page at `cursor`; without one, the newest page older than what the transcript shows, or
   * with `from: "newest"` the newest of the whole saved history. Rejects when unavailable.
   */
  page(cursor: string | undefined, limit: number, from?: "shown" | "newest"): Promise<HistoryPage>;
}

/** The context readback of the latest request, reduced to what the surfaces show. */
export interface ContextView extends CompactionState {
  /** Share of the window the request used (1 = full); `null` when the model's limits are unknown. */
  readonly ratio: number | null;
  /** Why the runtime would compact this request: `none`, or the threshold or limit it reached. */
  readonly trigger?: ContextTrigger;
  /** The runtime's own words for the state. */
  readonly reason: string;
  /** Identifies the request the readback is about, so one compaction is reported once. */
  readonly requestId: string;
  /** Text of the checkpoint a committed compaction installed. */
  readonly summary: string | undefined;
  /** How many records that compaction replaced. */
  readonly replaced: number | undefined;
  /** Tokens of the latest request, with how the runtime came by the number. */
  readonly input?: Measured;
  /** Tokens the window allows the input, with where the limit comes from. */
  readonly window?: Measured;
}

/** `known`: the provider reported it; `estimated`: the runtime worked it out; `unavailable`: neither. */
export type Certainty = "known" | "estimated" | "unavailable";

/** A number together with how sure it is and the runtime's words for where it came from. */
export interface Measured {
  readonly value: number | null;
  readonly certainty: Certainty;
  readonly source: string;
}

export interface SessionUsage {
  readonly requests: number; // the totals cover this many
  readonly input: Measured;
  readonly output: Measured;
  /** In US dollars. */
  readonly cost: Measured;
  readonly cacheRead?: Measured;
}

/** What a side question cost, as the provider reported it; null where it stated nothing. */
export interface SideUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly totalTokens: number | null;
  readonly costUsd: number | null;
}

/** A session as the catalogue lists it; `profileId` is `null` when it predates sessions keeping their own, `profileDeleted` when that profile is gone (still listed and readable, never opened). */
export interface LibrarySession {
  readonly id: string;
  readonly title: string | null; // `null` until the user names it
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly profileId: string | null;
  readonly profileDeleted?: true;
  /** Admission order as a decimal string; a larger number is more recent. */
  readonly sequence: string;
  readonly revision: string; // the metadata revision an update is checked against
  /** When it last changed (epoch ms), where its last turn stands, its message count and the folder it was recorded in, each if known; `private` when a private run started it, `helper` when it is a helper agent's, which cannot be opened. */
  readonly updatedAt?: number;
  readonly recovery?: RecoveryName;
  readonly messages?: number;
  readonly workspace?: string;
  readonly private?: true;
  readonly helper?: true;
}

export interface LibraryChange {
  readonly title?: string | null;
  readonly pinned?: boolean;
  readonly archived?: boolean;
}

export type LibraryResult =
  | { readonly ok: true; readonly session: LibrarySession }
  | { readonly ok: false; readonly reason: string };
export type SideOutcome =
  | { readonly status: "answered"; readonly text: string; readonly usage?: SideUsage }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly reason: string; readonly usage?: SideUsage };

export const failure = (error: unknown): { readonly ok: false; readonly reason: string } => ({
  ok: false,
  reason: error instanceof Error ? error.message : String(error),
});
/** A runtime too old to answer a method says so this way; any other failure is a real one. */
export const methodMissing = (error: unknown): boolean =>
  error instanceof Error && error.message === "method not found";
