/**
 * sypi-core/subagents/manager — the agent registry + lifecycle.
 *
 * Tracks background subagents, each isolated in its own git worktree so parallel
 * edits never collide, and renders the footer pill (` N` running, `` when one
 * needs approval). Every side effect — creating the worktree, launching the
 * child, forking a rolling summary, the clock, the id — is an injected seam, so
 * the whole lifecycle is deterministic under test without real processes.
 */
import type { SubagentAgentDef } from "./subagent-facade.ts";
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
} from "./subagent-channel.ts";
import { type HandoffV1, parseHandoff } from "./subagent-handoff.ts";
import { TAIL_BULLET } from "./subagent-stream.ts";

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
   *  Absent/false ⇒ the agent ran in place — nothing to merge or prune. */
  isolated?: boolean;
  /** The task-board ticket this agent is bound to. A clean `op:merge`
   *  auto-closes it; absent ⇒ nothing to close. */
  ticket?: string;
  status: AgentStatus;
  /** Rolling 3-5 word present-tense action ("Reading manager.ts"). */
  summary: string;
  startedAt: number;
  /** Wall-clock ms of the child's most recent activity, so the
   *  statusline/widget can distinguish "working" from "stalled". Display-only. */
  lastBeatAt?: number;
  /** Wall-clock ms when the child settled; drives how long a finished row
   *  lingers in the belowEditor widget before it quiets. */
  finishedAt?: number;
  /** Rolling readable activity (recent tool calls / text) fed by the launcher. */
  tail?: string[];
  /** Running count of tool calls the child has made — the widget's live
   *  throughput signal, counted before the tail is capped so it stays accurate. */
  toolCalls?: number;
  /** The child's captured final assistant text (bounded), set on finish. */
  result?: string;
  /** The parsed structured handoff, set on finish when the child's final
   *  text carried a valid `HandoffV1` block; absent ⇒ freeform fallback. */
  handoff?: HandoffV1;
  /** User-controlled live-board position. This is session-local display state,
   *  never an instruction sent to the child or a persisted roster change. */
  displayOrder?: number;
}

/** One read of manager-owned activity. `current` is every record still on the
 * live board, `active` is the running subset that feeds the persistent strip,
 * and `timeline` adds settled history without duplicating an id. */
export interface AgentActivitySnapshot {
  readonly current: readonly AgentRecord[];
  readonly active: readonly AgentRecord[];
  readonly timeline: readonly AgentRecord[];
}

/** Running states shared by the strip, details board, and lifecycle controls. */
export function isActiveAgent(record: AgentRecord): boolean {
  return record.status === "running" || record.status === "needs-approval";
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
    def: SubagentAgentDef,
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
  const active = records.filter(isActiveAgent);
  if (active.length === 0) return undefined;
  const glyph = active.some((r) => r.status === "needs-approval") ? "" : "";
  return `${glyph} ${active.length} agent${active.length === 1 ? "" : "s"}`;
}

export class AgentManager {
  private readonly deps: ManagerDeps;
  private readonly records = new Map<string, AgentRecord>();
  private readonly handles = new Map<string, AgentHandle>();
  private readonly cancelled = new Set<string>();
  /** Every run that settled this session, oldest-first. Entries are the same
   *  record objects held in `records`, so a merge/prune leaves the finished
   *  snapshot here, visible after it's cleared from `records`. */
  private readonly historyLog: AgentRecord[] = [];
  /** Callbacks awaiting each id's settle (op:wait); fired once by `finish`. */
  private readonly settleWaiters = new Map<string, Array<(record: AgentRecord) => void>>();
  private ordinal = 0;
  private wtCounter = 0;
  /** Monotonic sequence for parent→child note ids (drives drain ordering). */
  private noteSeq = 0;

  constructor(deps: ManagerDeps) {
    this.deps = deps;
  }

  private emit(): void {
    this.deps.onChange([...this.records.values()]);
  }

  /** A unique worktree-dir suffix — injected token, or a monotonic fallback. */
  private newToken(): string {
    return this.deps.token?.() ?? `wt${(this.wtCounter += 1)}`;
  }

  /** Spawn a subagent, track it, launch it. `opts.worktree` selects isolation:
   *  a dedicated `agent-N-<token>` git worktree, or the default in-place run
   *  in `repoRoot`. */
  async spawn(
    def: SubagentAgentDef,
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
      displayOrder: this.ordinal,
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
      record.result = result;
      // A valid handoff block gives a structured outcome; its summary becomes
      // the row line, else fall back to the first line of freeform text.
      const handoff = parseHandoff(result);
      if (handoff !== undefined) record.handoff = handoff;
      const first = handoff !== undefined ? summaryLine(handoff.summary) : summaryLine(result);
      if (first !== "") record.summary = first;
    }
    // Guard against a double-settle logging it twice.
    if (!this.historyLog.includes(record)) this.historyLog.push(record);
    this.handles.delete(id);
    this.emit();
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

  /** Route a typed child→parent control message: a permission-request flips
   *  the pill, escalates to the owner, replies the decision, then resumes to
   *  `running`. Every unrouted path fails closed (deny / empty answer). */
  private async handleControl(id: string, message: ChildControl): Promise<void> {
    const record = this.records.get(id);
    if (record === undefined) return;
    this.beat(record);
    if (message.type === PERM_REQUEST) {
      this.markNeedsApproval(id);
      const decision: PermDecision =
        this.deps.onPermissionRequest === undefined
          ? "deny"
          : await this.deps.onPermissionRequest(record, message.query);
      this.send(id, permReply(message.id, decision));
      // The child can settle (killed, or finished on its own) while the owner's
      // dialog was open; only resume a record still parked in `needs-approval` —
      // resurrecting an already-terminal one would strand it "running" forever.
      if (record.status === "needs-approval") this.setStatus(id, "running");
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

  /** Post an unsolicited parent→child note (op:send) as a `note-<seq>.json`
   *  file its drain consumes at the next turn boundary. Returns false when
   *  the agent is unknown, settled, or has no reply pipe (fail closed). */
  post(id: string, text: string): boolean {
    const record = this.records.get(id);
    if (record === undefined) return false;
    if (record.status !== "running" && record.status !== "needs-approval") return false;
    const reply = this.handles.get(id)?.reply;
    if (reply === undefined) return false;
    reply(parentNote(`${NOTE_FILE_PREFIX}${(this.noteSeq += 1)}`, text));
    return true;
  }

  /** Merge a finished isolated agent's edits, then prune its worktree on
   *  success and drop the record. On conflict the worktree is kept so
   *  nothing is lost. */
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

  /** On session end: kill every running child and prune every isolated
   *  worktree. Best-effort — failures are swallowed. */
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

  /** Refresh an agent's activity freshness stamp. Display-only; a hung
   *  child simply stops advancing it. */
  private beat(record: AgentRecord): void {
    record.lastBeatAt = this.deps.now();
  }

  /** Append readable activity lines to an agent's rolling tail, capped at
   *  TAIL_MAX. Does not emit — the drill-in overlay polls instead. */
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
    const latest = record.tail[record.tail.length - 1];
    if (latest !== undefined) {
      const next = summaryLine(latest);
      if (next !== "") record.summary = next;
    }
  }

  /** Mark an agent as awaiting approval. Status-only: the child keeps
   *  running behind the ask, so its handle (the reply pipe) must survive. */
  markNeedsApproval(id: string): void {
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
    return [...this.records.values()].toSorted(
      (a, b) =>
        (a.displayOrder ?? a.startedAt) - (b.displayOrder ?? b.startedAt) ||
        a.startedAt - b.startedAt ||
        a.id.localeCompare(b.id),
    );
  }

  /** Rename one live run for the shared workspace. The roster role and child
   *  prompt remain unchanged, so this only changes the operator-facing label. */
  rename(id: string, name: string): MergeResult {
    const record = this.records.get(id);
    if (record === undefined) return { ok: false, reason: "no such agent" };
    const next = name.replace(/\s+/g, " ").trim();
    if (next === "") return { ok: false, reason: "name is required" };
    record.name = next.slice(0, 48);
    this.emit();
    return { ok: true };
  }

  /** Move one live run by a single slot in the shared workspace order. */
  reorder(id: string, direction: -1 | 1): MergeResult {
    const records = this.list();
    const from = records.findIndex((record) => record.id === id);
    if (from === -1) return { ok: false, reason: "no such agent" };
    const to = from + direction;
    if (to < 0 || to >= records.length) return { ok: false, reason: "already at edge" };
    const source = records[from];
    const target = records[to];
    if (source === undefined || target === undefined) return { ok: false, reason: "no such agent" };
    const sourceOrder = source.displayOrder ?? source.startedAt;
    source.displayOrder = target.displayOrder ?? target.startedAt;
    target.displayOrder = sourceOrder;
    this.emit();
    return { ok: true };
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

  /** Canonical activity view for every UI surface. Live records win over their
   * history snapshots, and ordering is stable by start time. */
  activity(): AgentActivitySnapshot {
    const current = this.list();
    const currentIds = new Set(current.map((record) => record.id));
    return {
      current,
      active: current.filter(isActiveAgent),
      timeline: [...current, ...this.historyLog.filter((record) => !currentIds.has(record.id))],
    };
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
