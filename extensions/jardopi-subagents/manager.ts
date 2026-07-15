/**
 * jardopi-subagents/manager — the agent registry + lifecycle (F1).
 *
 * Tracks background subagents, each isolated in its own git worktree so parallel
 * edits never collide, and renders the footer pill (` N` running, `` when one
 * needs approval). Every side effect — creating the worktree, launching the
 * child, forking a rolling summary, the clock, the id — is an injected seam, so
 * the whole lifecycle is deterministic under test without real processes.
 */
import type { AgentDef } from "./agentdefs.ts";
import {
  type ChildControl,
  type ChildMessage,
  messageReply,
  PERM_REQUEST,
  type PermDecision,
  permReply,
  type PermQuery,
} from "./channel.ts";

export type AgentStatus = "running" | "needs-approval" | "done" | "failed";

/** Recent activity lines kept per agent (the drill-in's live tail). */
const TAIL_MAX = 40;

export interface AgentRecord {
  id: string;
  name: string;
  task: string;
  worktree: string;
  status: AgentStatus;
  /** Rolling 3-5 word present-tense action ("Reading manager.ts"). */
  summary: string;
  startedAt: number;
  /** Rolling readable activity (recent tool calls / text) fed by the launcher. */
  tail?: string[];
}

/** A launched child; `wait` resolves when it exits. */
export interface AgentHandle {
  wait: Promise<{ ok: boolean }>;
  cancel: () => void;
  /** Write a JSON-line message down the child's kept-open stdin (T-105). Absent
   *  on fakes / low-level launches with no reply pipe. */
  reply?: (message: unknown) => void;
}

export interface ManagerDeps {
  /** The git repo the worktrees branch from (git commands run here). */
  repoRoot: string;
  /** Root the worktrees are created under. */
  worktreeRoot: string;
  /** Run a git command in `cwd` (worktree add/remove). */
  git: (args: readonly string[], cwd: string) => Promise<void>;
  /** Launch the subagent child; `onTail` receives readable activity lines and
   *  `onControl` the typed child→parent control envelopes (T-105). */
  launch: (
    record: AgentRecord,
    def: AgentDef,
    onTail: (lines: readonly string[]) => void,
    onControl: (message: ChildControl) => void,
  ) => AgentHandle;
  /** Fork the subagent's context for a short progress summary. */
  summarize: (record: AgentRecord) => Promise<string>;
  now: () => number;
  /** Deterministic id from the spawn ordinal (test seam). */
  idFor: (ordinal: number) => string;
  /** Called whenever the record set changes (drives the pill). */
  onChange: (records: readonly AgentRecord[]) => void;
  /** Escalate a child's permission ask to the owner UI; resolves to the
   *  decision. Absent = fail closed (deny) — the owner never saw it (T-105). */
  onPermissionRequest?: (record: AgentRecord, query: PermQuery) => Promise<PermDecision>;
  /** Deliver a general child→parent message. Blocking kinds (question/confirm)
   *  return the answer sent back down the child's stdin; progress returns void. */
  onMessage?: (
    record: AgentRecord,
    message: ChildMessage,
  ) => Promise<string | void> | string | void;
}

/** Footer-pill text, or undefined when no agents are active. */
export function renderPill(records: readonly AgentRecord[]): string | undefined {
  const active = records.filter((r) => r.status === "running" || r.status === "needs-approval");
  if (active.length === 0) return undefined;
  const glyph = active.some((r) => r.status === "needs-approval") ? "" : "";
  return `${glyph} ${active.length} agent${active.length === 1 ? "" : "s"}`;
}

export class AgentManager {
  private readonly records = new Map<string, AgentRecord>();
  private readonly handles = new Map<string, AgentHandle>();
  private ordinal = 0;

  constructor(private readonly deps: ManagerDeps) {}

  private emit(): void {
    this.deps.onChange([...this.records.values()]);
  }

  /** Spawn a subagent: isolate a worktree, launch it, track it. */
  async spawn(def: AgentDef, task: string): Promise<AgentRecord> {
    const id = this.deps.idFor(this.ordinal++);
    const worktree = `${this.deps.worktreeRoot}/${id}`;
    await this.deps.git(["worktree", "add", "--detach", worktree], this.deps.repoRoot);
    const record: AgentRecord = {
      id,
      name: def.name,
      task,
      worktree,
      status: "running",
      summary: "starting",
      startedAt: this.deps.now(),
      tail: [],
    };
    this.records.set(id, record);
    this.emit();
    const handle = this.deps.launch(
      record,
      def,
      (lines) => this.appendTail(id, lines),
      (message) => {
        void this.handleControl(id, message);
      },
    );
    this.handles.set(id, handle);
    handle.wait
      .then((result) => this.finish(id, result.ok ? "done" : "failed"))
      .catch(() => this.finish(id, "failed"));
    return record;
  }

  private finish(id: string, status: AgentStatus): void {
    const record = this.records.get(id);
    if (record === undefined) return;
    record.status = status;
    this.handles.delete(id);
    this.emit();
  }

  /** Flip an agent's status WITHOUT touching its handle — the child is still
   *  running (the approval round-trip needs the reply pipe alive). */
  private setStatus(id: string, status: AgentStatus): void {
    const record = this.records.get(id);
    if (record === undefined) return;
    record.status = status;
    this.emit();
  }

  private send(id: string, message: unknown): void {
    this.handles.get(id)?.reply?.(message);
  }

  /**
   * Route a typed child→parent control message (T-105). A permission-request
   * flips the pill via `markNeedsApproval`, escalates to the owner, replies the
   * decision down the child's stdin, then resumes the agent to `running`. A
   * general message goes to the message seam; `progress` also feeds the tail.
   * Every unrouted path fails closed (deny / empty answer).
   */
  private async handleControl(id: string, message: ChildControl): Promise<void> {
    const record = this.records.get(id);
    if (record === undefined) return;
    if (message.type === PERM_REQUEST) {
      this.markNeedsApproval(id);
      const decision: PermDecision =
        this.deps.onPermissionRequest === undefined
          ? "deny"
          : await this.deps.onPermissionRequest(record, message.query);
      this.send(id, permReply(message.id, decision));
      this.setStatus(id, "running");
      return;
    }
    if (message.kind === "progress") {
      this.appendTail(id, [message.text]);
      await this.deps.onMessage?.(record, message);
      return;
    }
    const answer =
      this.deps.onMessage === undefined ? "" : await this.deps.onMessage(record, message);
    this.send(id, messageReply(message.id, typeof answer === "string" ? answer : ""));
  }

  /** Abort an agent: kill its child (it then settles as `failed`). */
  cancel(id: string): void {
    this.handles.get(id)?.cancel();
  }

  /**
   * Append readable activity lines to an agent's rolling tail (the drill-in's
   * live view), capped at TAIL_MAX. Does NOT emit — the drill-in overlay polls,
   * so this never churns the pill/widget on every tool call.
   */
  appendTail(id: string, lines: readonly string[]): void {
    if (lines.length === 0) return;
    const record = this.records.get(id);
    if (record === undefined) return;
    record.tail ??= [];
    record.tail.push(...lines);
    if (record.tail.length > TAIL_MAX) {
      record.tail.splice(0, record.tail.length - TAIL_MAX);
    }
  }

  /** Mark an agent as awaiting approval (flips the pill glyph to ). */
  markNeedsApproval(id: string): void {
    // Status-only (T-105): the child keeps running behind the ask, so its
    // handle — the reply pipe used to answer the ask — must survive; `finish`
    // would delete it and strand the round-trip.
    this.setStatus(id, "needs-approval");
  }

  /** Refresh one agent's rolling summary via the fork seam. */
  async refreshSummary(id: string): Promise<void> {
    const record = this.records.get(id);
    if (record === undefined || record.status !== "running") return;
    record.summary = await this.deps.summarize(record);
    this.emit();
  }

  list(): AgentRecord[] {
    return [...this.records.values()].toSorted((a, b) => a.startedAt - b.startedAt);
  }

  status(id: string): AgentRecord | undefined {
    return this.records.get(id);
  }

  pill(): string | undefined {
    return renderPill([...this.records.values()]);
  }
}
