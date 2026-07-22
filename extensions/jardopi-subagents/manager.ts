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
  NOTE_FILE_PREFIX,
  parentNote,
  PERM_REQUEST,
  type PermDecision,
  permReply,
  type PermQuery,
} from "./channel.ts";
import { TAIL_BULLET } from "./drilldown.ts";
import { type HandoffV1, parseHandoff } from "./handoff.ts";

export type AgentStatus = "running" | "needs-approval" | "done" | "failed";

/** Recent activity lines kept per agent (the drill-in's live tail). */
const TAIL_MAX = 40;

/** Longest rolling summary kept on a record (the list/widget one-liner). */
const SUMMARY_MAX = 48;

/** One summary-sized line from arbitrary text: first line, flattened, capped. */
function summaryLine(text: string): string {
  const flat = (text.split("\n", 1)[0] ?? "").replace(/\s+/g, " ").trim();
  return flat.length > SUMMARY_MAX ? `${flat.slice(0, SUMMARY_MAX - 1)}…` : flat;
}

export interface AgentRecord {
  id: string;
  name: string;
  task: string;
  /** The child's cwd: a dedicated git worktree when `isolated`, else `repoRoot`. */
  worktree: string;
  /** True when `worktree` is a dedicated git worktree to merge/prune later.
   *  Absent/false ⇒ the agent ran in place (worktree === repoRoot), so there is
   *  nothing to merge or prune — the safe default for a record that didn't opt in. */
  isolated?: boolean;
  /** The task-board ticket this agent is bound to. A clean `op:merge`
   *  auto-closes it; absent ⇒ nothing to close. Prefix-agnostic (T-/MEM-/J-…). */
  ticket?: string;
  status: AgentStatus;
  /** Rolling 3-5 word present-tense action ("Reading manager.ts"). */
  summary: string;
  startedAt: number;
  /** Wall-clock ms of the child's most recent activity, refreshed each time it
   *  emits a tail line or control message so a hung child stops looking fresh —
   *  the statusline/widget reads it to distinguish "working" from "stalled".
   *  Display-only freshness; never enters LLM context. Seeded at
   *  spawn from `startedAt`. */
  lastBeatAt?: number;
  /** Wall-clock ms when the child settled (done/failed); drives how long a
   *  finished row lingers in the belowEditor widget before it quiets. */
  finishedAt?: number;
  /** Rolling readable activity (recent tool calls / text) fed by the launcher. */
  tail?: string[];
  /** Running count of tool calls the child has made (bulleted tail lines) — the
   *  widget's live throughput signal next to elapsed. Display-only; counted
   *  before the tail is capped so it stays accurate across the TAIL_MAX window. */
  toolCalls?: number;
  /** The child's captured final assistant text (bounded), set on finish. */
  result?: string;
  /** The parsed structured handoff, set on finish when the child's final
   *  text carried a valid `HandoffV1` block; absent ⇒ freeform fallback. */
  handoff?: HandoffV1;
}

/** Outcome of a worktree merge/prune request (the orchestrator's tool result). */
export interface MergeResult {
  ok: boolean;
  reason?: string;
  /** True when a merge succeeded because there was nothing to merge. */
  noop?: boolean;
}

/** A launched child; `wait` resolves when it exits, carrying the captured
 *  final assistant answer when one was seen. */
export interface AgentHandle {
  wait: Promise<{ ok: boolean; result?: string }>;
  cancel: () => void;
  /** Write a JSON-line message down the child's kept-open stdin. Absent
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
   *  `onControl` the typed child→parent control envelopes. */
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
  /** Short random token appended to an isolated worktree's dir name, so `agent-N`
   *  never collides across sessions. Optional test seam — a monotonic
   *  fallback is used when absent. */
  token?: () => string;
  /** Merge an isolated agent's worktree edits into the working tree; the manager
   *  prunes on success. Optional — absent ⇒ merge reports unavailable. */
  mergeWorktree?: (record: AgentRecord) => Promise<MergeResult>;
  /** Remove an isolated agent's worktree (best-effort). Optional. */
  pruneWorktree?: (record: AgentRecord) => Promise<void>;
  /** Called whenever the record set changes (drives the pill). */
  onChange: (records: readonly AgentRecord[]) => void;
  /** Escalate a child's permission ask to the owner UI; resolves to the
   *  decision. Absent = fail closed (deny) — the owner never saw it. */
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
  private readonly cancelled = new Set<string>();
  /** Every run that settled this session, oldest-first — the recent-history log
   *  the monitor reads. Entries are the SAME record objects held in `records`, so
   *  a merge/prune that drops the live record leaves its finished snapshot here
   *  (result + status intact), keeping finished runs visible after they're cleared. */
  private readonly historyLog: AgentRecord[] = [];
  /** Callbacks awaiting each id's settle (op:wait); fired once by `finish`. */
  private readonly settleWaiters = new Map<string, Array<(record: AgentRecord) => void>>();
  private ordinal = 0;
  private wtCounter = 0;
  /** Monotonic sequence for parent→child note ids (drives drain ordering). */
  private noteSeq = 0;

  constructor(private readonly deps: ManagerDeps) {}

  private emit(): void {
    this.deps.onChange([...this.records.values()]);
  }

  /** A unique worktree-dir suffix — injected token, or a monotonic fallback. */
  private newToken(): string {
    return this.deps.token?.() ?? `wt${(this.wtCounter += 1)}`;
  }

  /**
   * Spawn a subagent, track it, launch it. `opts.worktree` selects
   * isolation: when true, the child runs in a dedicated `agent-N-<token>` git
   * worktree (parallel edits never collide, edits merge/prune later); the default
   * runs the child **in place** in `repoRoot` — most agents don't need a worktree,
   * so it's opt-in and the orchestrator decides.
   */
  async spawn(
    def: AgentDef,
    task: string,
    opts?: { worktree?: boolean; ticket?: string },
  ): Promise<AgentRecord> {
    const id = this.deps.idFor(this.ordinal++);
    const isolated = opts?.worktree === true;
    let worktree = this.deps.repoRoot;
    if (isolated) {
      worktree = `${this.deps.worktreeRoot}/${id}-${this.newToken()}`;
      await this.deps.git(["worktree", "add", "--detach", worktree], this.deps.repoRoot);
    }
    const startedAt = this.deps.now();
    const record: AgentRecord = {
      id,
      name: def.name,
      task,
      worktree,
      isolated,
      status: "running",
      summary: "starting",
      startedAt,
      lastBeatAt: startedAt,
      tail: [],
      // Spread (not assign undefined) so exactOptionalPropertyTypes stays happy.
      ...(opts?.ticket !== undefined && opts.ticket !== "" ? { ticket: opts.ticket } : {}),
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
      .then((outcome) => this.finish(id, outcome.ok ? "done" : "failed", outcome.result))
      .catch(() => this.finish(id, "failed"));
    return record;
  }

  private finish(id: string, status: AgentStatus, result?: string): void {
    const record = this.records.get(id);
    if (record === undefined) return;
    record.status = status;
    record.finishedAt = this.deps.now();
    if (result !== undefined) {
      // keep the child's final answer — op:status serves it verbatim,
      // and the summary becomes its first line so list/widget rows show the
      // outcome instead of a stale "starting".
      record.result = result;
      // a valid handoff block gives a structured outcome; its summary
      // becomes the row line, else fall back to the first line of freeform text.
      const handoff = parseHandoff(result);
      if (handoff !== undefined) record.handoff = handoff;
      const first = handoff !== undefined ? summaryLine(handoff.summary) : summaryLine(result);
      if (first !== "") record.summary = first;
    }
    // Log the settled run for the session's recent-history view — the same
    // object reference, so it outlives a later merge/prune that drops the live
    // record. Guard against a double-settle logging it twice.
    if (!this.historyLog.includes(record)) this.historyLog.push(record);
    this.handles.delete(id);
    this.emit();
    // settle any op:wait waiters with the finished record (result now set).
    const waiters = this.settleWaiters.get(id);
    if (waiters !== undefined) {
      this.settleWaiters.delete(id);
      for (const resolve of waiters) resolve(record);
    }
    // Cancel prunes immediately: a cancelled isolated agent's worktree is
    // discarded — its edits were abandoned, so there's nothing to merge.
    if (this.cancelled.has(id) && record.isolated) {
      void this.deps.pruneWorktree?.(record).catch(() => {
        // Best-effort — a busy/removed worktree just isn't reclaimed.
      });
    }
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
   * Route a typed child→parent control message. A permission-request
   * flips the pill via `markNeedsApproval`, escalates to the owner, replies the
   * decision down the child's stdin, then resumes the agent to `running`. A
   * general message goes to the message seam; `progress` also feeds the tail.
   * Every unrouted path fails closed (deny / empty answer).
   */
  private async handleControl(id: string, message: ChildControl): Promise<void> {
    const record = this.records.get(id);
    if (record === undefined) return;
    // Any control envelope is the child speaking, so it's demonstrably alive —
    // refresh its freshness stamp. progress also beats via appendTail
    // below; a second stamp at the same `now()` is harmless.
    this.beat(record);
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

  /** Abort an agent: kill its child (it then settles as `failed`, and a `finish`
   *  prunes its worktree — cancel discards). */
  cancel(id: string): void {
    this.cancelled.add(id);
    this.handles.get(id)?.cancel();
  }

  /**
   * Post an unsolicited parent→child note (op:send): dropped down the child's
   * reply-dir channel as a `note-<seq>.json` file its drain consumes at the
   * next turn boundary (or op:ask). Returns false — never throws — when the
   * agent is unknown, already settled, or its handle has no reply pipe
   * (fail closed: the caller reports non-delivery instead of pretending).
   */
  post(id: string, text: string): boolean {
    const record = this.records.get(id);
    if (record === undefined) return false;
    if (record.status !== "running" && record.status !== "needs-approval") return false;
    const reply = this.handles.get(id)?.reply;
    if (reply === undefined) return false;
    reply(parentNote(`${NOTE_FILE_PREFIX}${(this.noteSeq += 1)}`, text));
    return true;
  }

  /**
   * Merge a finished isolated agent's edits into the working tree, then prune its
   * worktree on success and drop the record. Running or in-place agents
   * cannot be merged. On a merge conflict the worktree is KEPT so nothing is lost
   * — the orchestrator resolves it (or `prune`s to discard).
   */
  async merge(id: string): Promise<MergeResult> {
    const record = this.records.get(id);
    if (record === undefined) return { ok: false, reason: "no such agent" };
    if (!record.isolated) return { ok: false, reason: "agent ran in place — nothing to merge" };
    if (record.status === "running" || record.status === "needs-approval") {
      return { ok: false, reason: "agent still running — cancel or wait for it first" };
    }
    if (this.deps.mergeWorktree === undefined) return { ok: false, reason: "merge unavailable" };
    const result = await this.deps.mergeWorktree(record);
    if (!result.ok) return result;
    await this.deps.pruneWorktree?.(record);
    this.records.delete(id);
    this.emit();
    // Propagate the merge outcome as-is so a no-op (empty patch) stays visible
    // to the orchestrator instead of masquerading as a real merge.
    return result;
  }

  /** Discard a finished isolated agent's worktree without merging. */
  async prune(id: string): Promise<MergeResult> {
    const record = this.records.get(id);
    if (record === undefined) return { ok: false, reason: "no such agent" };
    if (record.status === "running" || record.status === "needs-approval") {
      return { ok: false, reason: "agent still running — cancel it first" };
    }
    if (record.isolated) await this.deps.pruneWorktree?.(record);
    this.records.delete(id);
    this.emit();
    return { ok: true };
  }

  /**
   * On session end: kill every running child and prune every isolated
   * worktree, so a session exit never orphans a child process or leaks a
   * worktree. Best-effort — failures are swallowed.
   */
  async shutdown(): Promise<void> {
    for (const [id, handle] of this.handles) {
      this.cancelled.add(id);
      handle.cancel();
    }
    await Promise.all(
      [...this.records.values()]
        .filter((record) => record.isolated)
        .map((record) =>
          this.deps.pruneWorktree?.(record).catch(() => {
            // Best-effort cleanup on the way out.
          }),
        ),
    );
  }

  /** Refresh an agent's activity freshness: the child just emitted, so it
   *  is demonstrably alive right now. Display-only — the stamp never enters LLM
   *  context; a hung child simply stops advancing it. */
  private beat(record: AgentRecord): void {
    record.lastBeatAt = this.deps.now();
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
    this.beat(record);
    // A bulleted line IS one tool call (extractTailLines emits `<bullet> name …`
    // per call). Count here, before the cap below can drop older lines, so the
    // total survives the TAIL_MAX window.
    const calls = lines.filter((l) => l.startsWith(TAIL_BULLET)).length;
    if (calls > 0) record.toolCalls = (record.toolCalls ?? 0) + calls;
    record.tail ??= [];
    record.tail.push(...lines);
    if (record.tail.length > TAIL_MAX) {
      record.tail.splice(0, record.tail.length - TAIL_MAX);
    }
    // the rolling summary tracks real activity — the newest tail line
    // replaces the spawn-time "starting" (heuristicSummary stays the fork seam).
    const latest = record.tail[record.tail.length - 1];
    if (latest !== undefined) {
      const next = summaryLine(latest);
      if (next !== "") record.summary = next;
    }
  }

  /** Mark an agent as awaiting approval (flips the pill glyph to ). */
  markNeedsApproval(id: string): void {
    // Status-only: the child keeps running behind the ask, so its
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

  /** Every settled run this session (oldest-first) — the recent-history list.
   *  Survives merge/prune, which drop only the live record, so the monitor can
   *  still show what ran and reach its final result. */
  history(): AgentRecord[] {
    return [...this.historyLog];
  }

  /** A settled run by id from the history log — the fallback lookup for a record
   *  the monitor still lists after a merge/prune cleared it from `records`. */
  historyEntry(id: string): AgentRecord | undefined {
    return this.historyLog.find((record) => record.id === id);
  }

  /**
   * Resolve once the agent settles (done/failed), carrying the finished record —
   * the block behind op:wait. Already-settled agents resolve immediately;
   * an unknown id resolves `undefined`. Never rejects; the tool layers a timeout
   * so a hung child can't wait forever.
   */
  waitFor(id: string): Promise<AgentRecord | undefined> {
    const record = this.records.get(id);
    if (record === undefined) return Promise.resolve(undefined);
    if (record.status === "done" || record.status === "failed") return Promise.resolve(record);
    return new Promise((resolve) => {
      const waiters = this.settleWaiters.get(id) ?? [];
      waiters.push(resolve);
      this.settleWaiters.set(id, waiters);
    });
  }

  pill(): string | undefined {
    return renderPill([...this.records.values()]);
  }
}
