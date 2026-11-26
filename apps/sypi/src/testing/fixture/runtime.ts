import type {
  EventEnvelope,
  EventHistoryIdentity,
  EventProjectionSnapshot,
  LifecycleEvent,
  SubmissionTerminal,
  TodoPhase,
} from "../../../../../packages/protocol/src/event-contract.ts";
import type { ExecutionIdentity } from "../../../../../packages/protocol/src/handshake-contract.ts";
import type { ApprovalDetail } from "../../state/entities.ts";
import { realClock, type Clock } from "./clock.ts";

/** An agent-side transcript row: the same fields as the client's stream entries. */
export interface StreamEntry {
  readonly id: string;
  readonly kind: "assistant" | "tool" | "reasoning" | "system";
  readonly status: "queued" | "running" | "completed" | "failed" | "cancelled";
  readonly title?: string;
  readonly content: string;
  readonly tool?: string;
  readonly error?: string;
}

/** A transcript row as the client shows it: the stream entry shape plus the user's own messages. */
export type FixtureEntry =
  | StreamEntry
  | {
      readonly id: string;
      readonly kind: "user";
      readonly status: "completed";
      readonly content: string;
    };

export type FixtureOutput =
  | { readonly kind: "event"; readonly frame: Uint8Array; readonly event: LifecycleEvent }
  | { readonly kind: "entry"; readonly entry: FixtureEntry }
  /** What an approval asks for; published before its `approval.waiting` event. */
  | { readonly kind: "approval"; readonly approvalId: string; readonly detail: ApprovalDetail };

export type ApprovalDecision = "approved" | "denied" | "cancelled";

export interface FixtureScript {
  /** Rows already in the transcript before the turn starts. */
  readonly history?: () => readonly FixtureEntry[];
  run(turn: FixtureTurn): Promise<void>;
}

export interface FixtureOptions {
  readonly script: FixtureScript;
  readonly clock?: Clock;
  /** Answer approvals by themselves after `afterMs`; without it they wait for `resolveApproval`. */
  readonly autoApprove?: { readonly afterMs: number; readonly decision: ApprovalDecision };
}

export const FIXTURE_IDENTITY: EventHistoryIdentity = {
  runtimeId: "fixture-runtime",
  historyId: "fixture-history",
  sessionId: "fixture-session",
};
const CLIENT_ID = "fixture-client";
/** What a person answers a question with: the options ticked and their own words. */
export interface AskAnswerInput {
  readonly selected: readonly string[];
  readonly text: string;
}
const EXECUTION: ExecutionIdentity = {
  profileId: "fixture-profile",
  runId: "run-1",
  generation: "generation-1",
  configRevision: "revision-1",
};
const VERSION = { major: 1, minor: 0 };
const encoder = new TextEncoder();

class Cancelled extends Error {}

/** What a script does during its one submission; every call emits the same shapes the runtime does. */
export class FixtureTurn {
  readonly clock: Clock;
  readonly #emit: (event: LifecycleEvent) => void;
  readonly #entry: (entry: FixtureEntry) => void;
  readonly #detail: (approvalId: string, detail: ApprovalDetail) => void;
  readonly #open = new Map<string, FixtureEntry>();
  readonly #toolStarts = new Map<string, number>();
  readonly #asking = new Map<string, (answer: AskAnswerInput | null) => void>();
  readonly #cancelled: Promise<never>;
  readonly #waiting = new Map<string, (decision: ApprovalDecision) => void>();
  readonly #options: FixtureOptions;
  #stopped = false;

  constructor(
    options: FixtureOptions,
    emit: (event: LifecycleEvent) => void,
    entry: (entry: FixtureEntry) => void,
    detail: (approvalId: string, detail: ApprovalDetail) => void,
    cancelled: Promise<never>,
  ) {
    this.#options = options;
    this.clock = options.clock ?? realClock;
    this.#emit = emit;
    this.#entry = entry;
    this.#detail = detail;
    this.#cancelled = cancelled;
  }

  /** The user's message is admitted and the run starts. */
  begin(text: string): void {
    this.#entry({ id: "user-1", kind: "user", status: "completed", content: text });
    this.#emit({
      kind: "submission.accepted",
      submissionId: "submission-1",
      clientId: CLIENT_ID,
      disposition: "started",
      execution: EXECUTION,
    });
    this.#emit({ kind: "runtime.quiescence", state: "active" });
  }

  async sleep(ms: number): Promise<void> {
    await Promise.race([this.clock.sleep(ms), this.#cancelled]);
    if (this.#stopped) throw new Cancelled();
  }

  /** Stream `text` word by word into one entry. */
  async say(id: string, kind: "assistant" | "reasoning", text: string, wordMs = 15): Promise<void> {
    this.#put({ id, kind, status: "running", content: "" });
    let content = "";
    for (const word of text.split(/(?<=\s)/u)) {
      await this.sleep(wordMs);
      content += word;
      this.#put({ id, kind, status: "running", content });
    }
    this.#put({ id, kind, status: "completed", content });
  }

  /** A tool call: starts running, streams `output` in chunks, then ends as `outcome`. */
  async tool(
    id: string,
    tool: string,
    title: string,
    output: readonly string[],
    outcome: { readonly status: "completed" | "failed"; readonly error?: string } = {
      status: "completed",
    },
    chunkMs = 25,
  ): Promise<void> {
    this.#put({ id, kind: "tool", status: "running", title, tool, content: "" });
    const startedAt = this.clock.now();
    this.#toolStarts.set(id, startedAt);
    this.#emit({
      kind: "tool.started",
      ...this.#call(id),
      tool,
      startedAt,
      timeoutMs: null,
    });
    let content = "";
    for (const chunk of output) {
      await this.sleep(chunkMs);
      content += chunk;
      this.#put({ id, kind: "tool", status: "running", title, tool, content });
      // One heartbeat: the client replays at most 128 events, and a long tool must not eat them.
      if (content === output[0]) {
        this.#emit({
          kind: "tool.elapsed",
          ...this.#call(id),
          elapsedMs: this.clock.now() - startedAt,
        });
      }
    }
    this.#toolStarts.delete(id);
    this.#emit({
      kind: "tool.finished",
      ...this.#call(id),
      elapsedMs: this.clock.now() - startedAt,
      outcome: outcome.status,
    });
    this.#put({
      id,
      kind: "tool",
      status: outcome.status,
      title,
      tool,
      content,
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
    });
  }

  /** The stated intent of the tool call `callId`. */
  intent(callId: string, text: string): void {
    this.#emit({ kind: "run.intent", ...this.#call(callId), text, source: "model" });
  }

  /** Replace the todo list. */
  todos(phases: readonly TodoPhase[]): void {
    this.#emit({ kind: "todo.updated", phases });
  }

  /** Ask for approval and wait for the decision (a person, `resolveApproval`, or `autoApprove`). */
  async approve(approvalId: string, detail?: ApprovalDetail): Promise<ApprovalDecision> {
    if (detail !== undefined) this.#detail(approvalId, detail);
    this.#emit({
      kind: "approval.waiting",
      approvalId,
      submissionId: "submission-1",
      clientId: CLIENT_ID,
      execution: EXECUTION,
    });
    const auto = this.#options.autoApprove;
    const decision = await Promise.race([
      new Promise<ApprovalDecision>((resolve) => this.#waiting.set(approvalId, resolve)),
      this.#cancelled,
      ...(auto === undefined ? [] : [this.clock.sleep(auto.afterMs).then(() => auto.decision)]),
    ]);
    this.#waiting.delete(approvalId);
    this.#emit({
      kind: "approval.resolved",
      approvalId,
      submissionId: "submission-1",
      clientId: CLIENT_ID,
      execution: EXECUTION,
      decision,
    });
    return decision;
  }

  /** Asks the person a question and waits for their answer (`null`: skipped); the run's stop cancels it. */
  async ask(
    askId: string,
    question: {
      readonly mode: "single" | "multiple" | "text";
      readonly question: string;
      readonly options?: readonly { readonly label: string; readonly description: string | null }[];
      readonly recommended?: readonly string[];
      readonly timeoutMs?: number;
    },
  ): Promise<AskAnswerInput | null | "timed-out" | "cancelled"> {
    const ids = { ...this.#call(`call-${askId}`), askId };
    const deadline =
      question.timeoutMs === undefined ? null : this.clock.now() + question.timeoutMs;
    this.#emit({
      kind: "ask.requested",
      ...ids,
      mode: question.mode,
      question: question.question,
      options: question.options ?? [],
      recommended: question.recommended ?? [],
      deadline,
    });
    let outcome: AskAnswerInput | null | "timed-out" | "cancelled" = "cancelled";
    try {
      outcome = await Promise.race([
        new Promise<AskAnswerInput | null>((resolve) => this.#asking.set(askId, resolve)),
        this.#cancelled,
        ...(question.timeoutMs === undefined
          ? []
          : [this.clock.sleep(question.timeoutMs).then(() => "timed-out" as const)]),
      ]);
      return outcome;
    } finally {
      this.#asking.delete(askId);
      this.#emit({
        kind: "ask.resolved",
        ...ids,
        outcome: typeof outcome === "string" ? outcome : outcome === null ? "skipped" : "answered",
      });
    }
  }
  /** Answers `askId` only; false when it is not waiting. */
  resolveAsk(askId: string, answer: AskAnswerInput | null): boolean {
    const waiting = this.#asking.get(askId);
    waiting?.(answer);
    return waiting !== undefined;
  }
  /** Same as the person pressing stop. */
  stop(): never {
    throw new Cancelled();
  }

  /** Answers `approvalId` only; false when it is not waiting (already answered or never asked). */
  resolveApproval(decision: ApprovalDecision, approvalId: string): boolean {
    const waiting = this.#waiting.get(approvalId);
    waiting?.(decision);
    return waiting !== undefined;
  }

  #call(callId: string): { clientId: string; submissionId: string; callId: string } {
    return { clientId: CLIENT_ID, submissionId: "submission-1", callId };
  }

  finish(outcome: SubmissionTerminal): void {
    if (this.#stopped) return;
    this.#stopped = true;
    for (const entry of this.#open.values()) {
      if (entry.status === "running") this.#entry({ ...entry, status: "cancelled" });
    }
    for (const [id, startedAt] of this.#toolStarts) {
      this.#emit({
        kind: "tool.finished",
        ...this.#call(id),
        elapsedMs: this.clock.now() - startedAt,
        outcome: "stopped",
      });
    }
    this.#toolStarts.clear();
    if (outcome !== "cancelled") this.#emit({ kind: "stream.completed", execution: EXECUTION });
    this.#emit({
      kind: "submission.terminal",
      submissionId: "submission-1",
      clientId: CLIENT_ID,
      outcome,
    });
    this.#emit({ kind: "runtime.quiescence", state: "quiescent" });
  }

  #put(entry: FixtureEntry): void {
    if (this.#stopped) throw new Cancelled();
    this.#open.set(entry.id, entry);
    this.#entry(entry);
  }
}

export interface FixtureRuntime {
  /** What a client sees on attach: the projection snapshot frame and the existing transcript. */
  initial(): { readonly snapshotFrame: Uint8Array; readonly transcript: readonly FixtureEntry[] };
  subscribe(listener: (output: FixtureOutput) => void): () => void;
  /** Run the script to its end; resolves once the turn finished. */
  run(): Promise<void>;
  resolveApproval(decision: ApprovalDecision, approvalId: string): boolean;
  resolveAsk(askId: string, answer: AskAnswerInput | null): boolean;
  cancel(): void;
}

export function createFixtureRuntime(options: FixtureOptions): FixtureRuntime {
  const listeners = new Set<(output: FixtureOutput) => void>();
  let cursor = 0n;
  let cancel!: (reason: Cancelled) => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = reject;
  });
  // Cancellation is observed by the turn; this keeps an unobserved cancel from being unhandled.
  cancelled.catch(() => undefined);

  const publish = (output: FixtureOutput) => {
    for (const listener of listeners) listener(output);
  };
  const turn = new FixtureTurn(
    options,
    (event) => {
      cursor += 1n;
      const envelope: EventEnvelope = {
        kind: "event",
        version: VERSION,
        identity: FIXTURE_IDENTITY,
        cursor: cursor.toString(),
        event,
      };
      publish({ kind: "event", frame: encoder.encode(`${JSON.stringify(envelope)}\n`), event });
    },
    (entry) => publish({ kind: "entry", entry }),
    (approvalId, detail) => publish({ kind: "approval", approvalId, detail }),
    cancelled,
  );

  return {
    initial() {
      const snapshot: EventProjectionSnapshot = {
        kind: "snapshot",
        version: VERSION,
        identity: FIXTURE_IDENTITY,
        cursor: "0",
        state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" },
        recent: [],
      };
      return {
        snapshotFrame: encoder.encode(`${JSON.stringify(snapshot)}\n`),
        transcript: options.script.history?.() ?? [],
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async run() {
      try {
        await options.script.run(turn);
        turn.finish("completed");
      } catch (error) {
        if (!(error instanceof Cancelled)) {
          turn.finish("failed");
          throw error;
        }
        turn.finish("cancelled");
      }
    },
    resolveApproval: (decision, approvalId) => turn.resolveApproval(decision, approvalId),
    resolveAsk: (askId, answer) => turn.resolveAsk(askId, answer),
    cancel: () => cancel(new Cancelled()),
  };
}
