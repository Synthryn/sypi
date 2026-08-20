/**
 * sypi-core/subagents/manager — the agent registry + lifecycle.
 *
 * Tracks background subagents, each isolated in its own git worktree so parallel
 * edits never collide, and renders the footer pill (` N` running, `` when one
 * needs approval). Every side effect — creating the worktree, launching the
 * child, forking a rolling summary, the clock, the id — is an injected seam, so
 * the whole lifecycle is deterministic under test without real processes.
 */
import type {
  SubagentAgentDef,
  SubagentAgentRecord,
  SubagentMergeResult,
  SubagentStatus,
} from "./subagent-facade.ts";
import {
  type ChildControl,
  messageReply,
  NOTE_FILE_PREFIX,
  parentCancelMetadata,
  parentNote,
  PERM_REQUEST,
  type PermDecision,
  permReply,
} from "./subagent-channel.ts";
import { parseHandoff } from "./subagent-handoff.ts";
import {
  DEFAULT_SUBAGENT_SETTINGS,
  resolveNumber,
  resolveSubagentSetting,
} from "./subagent-settings.ts";
import {
  isActiveAgent,
  type AgentActivitySnapshot,
  type AgentHandle,
  type ManagerDeps,
} from "./subagent-manager-types.ts";
import { SubagentManagerEvents, summaryLine } from "./subagent-manager-events.ts";
import {
  activitySubagentRecords,
  historySubagentEntry,
  historySubagentRecords,
  listSubagentRecords,
  pillForSubagentRecords,
  renameSubagentRecord,
  reorderSubagentRecord,
  statusSubagentRecord,
} from "./subagent-manager-views.ts";
import {
  snapshotSubagentRecord,
  snapshotSubagentRecords,
  type SubagentAgentSnapshot,
} from "./subagent-snapshots.ts";

export type { AgentActivitySnapshot, AgentHandle, ManagerDeps } from "./subagent-manager-types.ts";
export type { SubagentAgentSnapshot } from "./subagent-snapshots.ts";
export { isActiveAgent, renderPill } from "./subagent-manager-types.ts";
export type {
  SubagentEvent,
  SubagentEventBuffer,
  SubagentEventBufferOptions,
  SubagentEventDeliveryError,
  SubagentEventEnvelope,
  SubagentEventStream,
  SubagentEventSubscribeOptions,
  SubagentEventSubscription,
} from "./subagent-events.ts";

/** Recent activity lines kept per agent (the drill-in's live tail). */
const TAIL_MAX = DEFAULT_SUBAGENT_SETTINGS.activityTailLines;

interface SettleWaiter {
  readonly resolve: (record: SubagentAgentRecord | undefined) => void;
  readonly cleanup: () => void;
}

export class AgentManager extends SubagentManagerEvents {
  private readonly deps: ManagerDeps;
  private readonly records = new Map<string, SubagentAgentRecord>();
  private readonly handles = new Map<string, AgentHandle>();
  private readonly cancelled = new Set<string>();
  private readonly preserveCancelledWorktrees = new Set<string>();
  private readonly ticketOwners = new Map<string, string>();
  private readonly finalizing = new Set<string>();
  /** Every run that settled this session, oldest-first. Entries are the same
   *  record objects held in `records`, so a merge/prune leaves the finished
   *  snapshot here, visible after it's cleared from `records`. */
  private readonly historyLog: SubagentAgentRecord[] = [];
  /** Callbacks awaiting each id's settle (op:wait); fired once by `finish`. */
  private readonly settleWaiters = new Map<string, SettleWaiter[]>();
  private ordinal = 0;
  private wtCounter = 0;
  /** Monotonic sequence for parent→child note ids (drives drain ordering). */
  private noteSeq = 0;
  private shuttingDown = false;

  constructor(deps: ManagerDeps) {
    super(deps.onDeliveryError);
    this.deps = deps;
  }

  private emit(): void {
    this.deps.onChange(snapshotSubagentRecords([...this.records.values()]));
  }

  /** A unique worktree-dir suffix — injected token, or a monotonic fallback. */
  private newToken(): string {
    return this.deps.token?.() ?? `wt${(this.wtCounter += 1)}`;
  }

  private ticketKey(ticket: string): string {
    return ticket.trim().toUpperCase();
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private reportCleanupFailure(record: SubagentAgentRecord, error: unknown): void {
    const reason = this.errorText(error);
    record.summary = summaryLine(`worktree cleanup failed: ${reason}`);
    record.result = [record.result, `worktree cleanup failed: ${reason}`]
      .filter((value): value is string => value !== undefined)
      .join("\n");
    this.emit();
  }

  private reportRecordIssue(record: SubagentAgentRecord, prefix: string, error: unknown): void {
    record.summary = summaryLine(`${prefix}: ${this.errorText(error)}`);
    this.emit();
  }

  private pruneAfterCancel(record: SubagentAgentRecord): void {
    if (!record.isolated || this.deps.pruneWorktree === undefined) return;
    void this.deps.pruneWorktree(record).catch((error: unknown) => {
      this.reportCleanupFailure(record, error);
    });
  }

  /** Spawn a subagent, track it, launch it. `opts.worktree` selects isolation:
   *  a dedicated `agent-N-<token>` git worktree, or the default in-place run
   *  in `repoRoot`. */
  async spawn(
    def: SubagentAgentDef,
    task: string,
    opts?: { worktree?: boolean; ticket?: string },
  ): Promise<SubagentAgentSnapshot> {
    if (this.shuttingDown) throw new Error("subagents: manager is shutting down");
    const maxConcurrent = resolveNumber(
      this.deps.maxConcurrent,
      DEFAULT_SUBAGENT_SETTINGS.maxConcurrent,
    );
    const activeCount = [...this.records.values()].filter(isActiveAgent).length;
    if (activeCount >= maxConcurrent) {
      throw new Error(
        `subagents: concurrency limit reached (${maxConcurrent} active); wait for a worker to finish`,
      );
    }
    const rawTicket = opts?.ticket?.trim();
    const ticket = rawTicket === undefined || rawTicket === "" ? undefined : rawTicket;
    const ticketKey = ticket === undefined ? undefined : this.ticketKey(ticket);
    if (ticketKey !== undefined) {
      const owner = this.ticketOwners.get(ticketKey);
      if (owner !== undefined) {
        throw new Error(
          `subagents: ticket ${ticket} is already owned by ${owner}; wait for it to finish`,
        );
      }
    }
    const id = this.deps.idFor(this.ordinal++);
    if (ticketKey !== undefined) this.ticketOwners.set(ticketKey, id);
    const isolated = opts?.worktree === true;
    let worktree = this.deps.repoRoot;
    if (isolated) {
      worktree = `${this.deps.worktreeRoot}/${id}-${this.newToken()}`;
      try {
        await this.deps.git(["worktree", "add", "--detach", worktree], this.deps.repoRoot);
      } catch (error: unknown) {
        if (ticketKey !== undefined) this.ticketOwners.delete(ticketKey);
        throw error;
      }
    }
    const startedAt = this.deps.now();
    const record: SubagentAgentRecord = {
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
      ...(ticket === undefined ? {} : { ticket }),
    };
    this.records.set(id, record);
    this.startEvents(record);
    this.emit();
    let handle: AgentHandle;
    try {
      handle = this.deps.launch(
        record,
        def,
        (lines) => this.appendTail(id, lines),
        (message) => {
          void this.handleControl(id, message);
        },
      );
    } catch (error: unknown) {
      this.finish(id, "failed", `launch failed: ${this.errorText(error)}`);
      if (isolated && this.deps.pruneWorktree !== undefined) {
        await this.deps.pruneWorktree(record).catch((cleanupError: unknown) => {
          this.reportCleanupFailure(record, cleanupError);
        });
      }
      throw error;
    }
    this.handles.set(id, handle);
    handle.wait
      .then((outcome) => this.finish(id, outcome.ok ? "done" : "failed", outcome.result))
      .catch((error: unknown) =>
        this.finish(id, "failed", `child wait failed: ${this.errorText(error)}`),
      );
    return snapshotSubagentRecord(record);
  }

  private finish(id: string, status: "done" | "failed" | "canceled", result?: string): void {
    const record = this.records.get(id);
    if (record === undefined || !isActiveAgent(record)) return;
    const previous = record.status;
    const cancelled = this.cancelled.delete(id);
    const preserveCancelledWorktree = this.preserveCancelledWorktrees.delete(id);
    const finalStatus: "done" | "failed" | "canceled" = cancelled ? "canceled" : status;
    record.status = finalStatus;
    record.finishedAt = this.deps.now();
    let handoff = record.handoff;
    if (result !== undefined) {
      record.result = result;
      // A valid handoff block gives a structured outcome; its summary becomes
      // the row line, else fall back to the first line of freeform text.
      handoff = parseHandoff(result);
      if (handoff !== undefined) record.handoff = handoff;
      const first = handoff !== undefined ? summaryLine(handoff.summary) : summaryLine(result);
      if (first !== "") record.summary = first;
    }
    // Guard against a double-settle logging it twice.
    if (!this.historyLog.includes(record)) this.historyLog.push(record);
    this.handles.delete(id);
    if (record.ticket !== undefined) this.ticketOwners.delete(this.ticketKey(record.ticket));
    this.finishEvents(id, finalStatus, previous, result, handoff);
    this.emit();
    const waiters = this.settleWaiters.get(id);
    if (waiters !== undefined) {
      this.settleWaiters.delete(id);
      for (const waiter of waiters) {
        waiter.cleanup();
        waiter.resolve(record);
      }
    }
    // Cancellation prunes isolated edits by default; the profile can preserve
    // them for review when a run needs forensic recovery.
    if (
      cancelled &&
      !preserveCancelledWorktree &&
      !resolveSubagentSetting(this.deps.preserveCancelledWorktrees)
    )
      this.pruneAfterCancel(record);
  }

  /** Flip an agent's status WITHOUT touching its handle — the child is still
   *  running (the approval round-trip needs the reply pipe alive). */
  private setStatus(id: string, status: SubagentStatus): void {
    this.transitionStatus(this.records.get(id), status, () => this.emit());
  }

  private send(id: string, message: unknown): void {
    const reply = this.handles.get(id)?.reply;
    if (reply === undefined) return;
    try {
      reply(message);
    } catch (error: unknown) {
      const record = this.records.get(id);
      if (record !== undefined) this.reportRecordIssue(record, "child reply failed", error);
    }
  }

  /** Route a typed child→parent control message: a permission-request flips
   *  the pill, escalates to the owner, replies the decision, then resumes to
   *  `running`. Every unrouted path fails closed (deny / empty answer). */
  private async handleControl(id: string, message: ChildControl): Promise<void> {
    const record = this.records.get(id);
    if (record === undefined || this.shuttingDown || !isActiveAgent(record)) return;
    this.beat(record);
    if (message.type === PERM_REQUEST) {
      this.markNeedsApproval(id);
      this.inputRequired(id, { id: message.id, kind: "permission", prompt: message.query.tool });
      let decision: PermDecision = "deny";
      try {
        if (this.deps.onPermissionRequest !== undefined)
          decision = await this.deps.onPermissionRequest(record, message.query);
      } catch (error: unknown) {
        record.summary = summaryLine(`permission request failed: ${this.errorText(error)}`);
        this.emit();
      }
      if (!isActiveAgent(record)) return;
      this.send(id, permReply(message.id, decision));
      // The child can settle (killed, or finished on its own) while the owner's
      // dialog was open; only resume a record still parked in `needs-approval` —
      // resurrecting an already-terminal one would strand it "running" forever.
      if (record.status === "needs-approval") this.setStatus(id, "running");
      return;
    }
    if (message.kind === "progress") {
      this.appendTail(id, [message.text]);
      try {
        await this.deps.onMessage?.(record, message);
      } catch (error: unknown) {
        record.summary = summaryLine(`parent message hook failed: ${this.errorText(error)}`);
        this.emit();
      }
      return;
    }
    this.inputRequired(id, { id: message.id, kind: message.kind, prompt: message.text });
    let answer: string | void = "";
    try {
      if (this.deps.onMessage !== undefined) answer = await this.deps.onMessage(record, message);
    } catch (error: unknown) {
      record.summary = summaryLine(`parent message hook failed: ${this.errorText(error)}`);
      this.emit();
    }
    if (!isActiveAgent(record)) return;
    this.send(id, messageReply(message.id, typeof answer === "string" ? answer : ""));
  }

  /** Abort an agent; the eventual exit settles as a distinct `canceled` result. */
  cancel(id: string): void {
    this.cancelAgent(id, false);
  }

  private cancelAgent(id: string, preserveWorktree: boolean): void {
    const record = this.records.get(id);
    if (record === undefined || !isActiveAgent(record)) return;
    if (this.cancelled.has(id)) return;
    this.cancelled.add(id);
    if (preserveWorktree) this.preserveCancelledWorktrees.add(id);
    this.progressEvent(id, "cancellation requested");
    try {
      const handle = this.handles.get(id);
      const metadata = parentCancelMetadata(`cancel-${(this.noteSeq += 1)}`);
      if (handle?.cancelWithMetadata !== undefined) {
        handle.cancelWithMetadata(metadata);
      } else if (handle?.requestCancel !== undefined) {
        // Compatibility path; metadata is written and signaling is immediate.
        handle.requestCancel(metadata);
      } else {
        // Compatibility path for injected/remote handles without metadata;
        // those handles still own their immediate cancellation.
        handle?.cancel();
      }
    } catch (error: unknown) {
      // Retry after a custom handle fails before signaling the child.
      this.cancelled.delete(id);
      if (preserveWorktree) this.preserveCancelledWorktrees.delete(id);
      this.reportRecordIssue(record, "child cancel failed", error);
    }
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
    try {
      reply(parentNote(`${NOTE_FILE_PREFIX}${(this.noteSeq += 1)}`, text));
      return true;
    } catch (error: unknown) {
      this.reportRecordIssue(record, "child reply failed", error);
      return false;
    }
  }

  /** Merge a finished isolated agent's edits, then prune its worktree on
   *  success and drop the record. On conflict the worktree is kept so
   *  nothing is lost. */
  async merge(id: string): Promise<SubagentMergeResult> {
    const record = this.records.get(id);
    if (record === undefined) return { ok: false, reason: "no such agent" };
    if (!record.isolated) return { ok: false, reason: "agent ran in place — nothing to merge" };
    if (record.status === "running" || record.status === "needs-approval") {
      return { ok: false, reason: "agent still running — cancel or wait for it first" };
    }
    if (this.deps.mergeWorktree === undefined) return { ok: false, reason: "merge unavailable" };
    if (this.finalizing.has(id))
      return { ok: false, reason: "agent finalization already in progress" };
    this.finalizing.add(id);
    try {
      let result: SubagentMergeResult;
      try {
        result = await this.deps.mergeWorktree(record);
      } catch (error: unknown) {
        return { ok: false, reason: `merge failed: ${this.errorText(error)}` };
      }
      if (!result.ok) return result;
      try {
        await this.deps.pruneWorktree?.(record);
      } catch (error: unknown) {
        return {
          ok: false,
          reason: `merge succeeded but cleanup failed: ${this.errorText(error)}`,
        };
      }
      this.records.delete(id);
      this.emit();
      return result;
    } finally {
      this.finalizing.delete(id);
    }
  }

  /** Discard a finished isolated agent's worktree without merging. */
  async prune(id: string): Promise<SubagentMergeResult> {
    const record = this.records.get(id);
    if (record === undefined) return { ok: false, reason: "no such agent" };
    if (record.status === "running" || record.status === "needs-approval") {
      return { ok: false, reason: "agent still running — cancel it first" };
    }
    if (this.finalizing.has(id))
      return { ok: false, reason: "agent finalization already in progress" };
    this.finalizing.add(id);
    try {
      if (record.isolated) {
        try {
          await this.deps.pruneWorktree?.(record);
        } catch (error: unknown) {
          return { ok: false, reason: `prune failed: ${this.errorText(error)}` };
        }
      }
      this.records.delete(id);
      this.emit();
      return { ok: true };
    } finally {
      this.finalizing.delete(id);
    }
  }

  /** On session end: cancel every running child and wait briefly for exits.
   *  Isolated worktrees stay available for explicit merge or prune after a
   *  restart; shutdown must never erase unreviewed edits. */
  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    const waits = [...this.handles.values()].map((handle) => handle.wait);
    for (const id of this.handles.keys()) this.cancelAgent(id, true);
    if (waits.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(waits).then(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(
            resolve,
            resolveNumber(this.deps.shutdownWaitMs, DEFAULT_SUBAGENT_SETTINGS.shutdownWaitMs, 0),
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Refresh an agent's activity freshness stamp. Display-only; a hung
   *  child simply stops advancing it. */
  private beat(record: SubagentAgentRecord): void {
    record.lastBeatAt = this.deps.now();
  }

  /** Append readable activity lines to an agent's rolling tail and publish
   *  progress snapshots for event subscribers. */
  appendTail(id: string, lines: readonly string[]): void {
    if (lines.length === 0) return;
    this.appendActivity(
      this.records.get(id),
      lines,
      resolveNumber(this.deps.activityTailLines, TAIL_MAX),
      summaryLine,
      this.deps.now,
    );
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

  list(): readonly SubagentAgentSnapshot[] {
    return listSubagentRecords(this.records);
  }

  /** Rename one live run for the shared workspace. The roster role and child
   *  prompt remain unchanged, so this only changes the operator-facing label. */
  rename(id: string, name: string): SubagentMergeResult {
    return renameSubagentRecord(this.records, id, name, () => this.emit());
  }

  /** Move one live run by a single slot in the shared workspace order. */
  reorder(id: string, direction: -1 | 1): SubagentMergeResult {
    return reorderSubagentRecord(this.records, id, direction, () => this.emit());
  }

  status(id: string): SubagentAgentSnapshot | undefined {
    return statusSubagentRecord(this.records, id);
  }

  /** Every settled run this session (oldest-first) — the recent-history list.
   *  Survives merge/prune, which drop only the live record, so the monitor can
   *  still show what ran and reach its final result. */
  history(): readonly SubagentAgentSnapshot[] {
    return historySubagentRecords(this.historyLog);
  }

  /** A settled run by id from the history log — the fallback lookup for a record
   *  the monitor still lists after a merge/prune cleared it from `records`. */
  historyEntry(id: string): SubagentAgentSnapshot | undefined {
    return historySubagentEntry(this.historyLog, id);
  }

  /** Canonical activity view for every UI surface. Live records win over their
   * history snapshots, and ordering is stable by start time. */
  activity(): AgentActivitySnapshot {
    return activitySubagentRecords(this.records, this.historyLog);
  }

  /**
   * Resolve once the agent settles (done/failed/canceled), carrying the finished record —
   * the block behind op:wait. Already-settled agents resolve immediately;
   * an unknown id resolves `undefined`. Never rejects; the tool layers a timeout
   * so a hung child can't wait forever.
   */
  waitFor(id: string, signal?: AbortSignal): Promise<SubagentAgentSnapshot | undefined> {
    const record = this.records.get(id);
    if (record === undefined) return Promise.resolve(undefined);
    if (record.status === "done" || record.status === "failed" || record.status === "canceled")
      return Promise.resolve(snapshotSubagentRecord(record));
    return new Promise((resolve) => {
      if (signal?.aborted === true) {
        resolve(undefined);
        return;
      }
      let pending = true;
      const remove = (): void => {
        const waiters = this.settleWaiters.get(id);
        if (waiters === undefined) return;
        const index = waiters.indexOf(waiter);
        if (index !== -1) waiters.splice(index, 1);
        if (waiters.length === 0) this.settleWaiters.delete(id);
      };
      const onAbort = (): void => {
        if (!pending) return;
        pending = false;
        remove();
        signal?.removeEventListener("abort", onAbort);
        resolve(undefined);
      };
      const waiter: SettleWaiter = {
        cleanup: () => signal?.removeEventListener("abort", onAbort),
        resolve: (settled) => {
          if (!pending) return;
          pending = false;
          waiter.cleanup();
          resolve(settled === undefined ? undefined : snapshotSubagentRecord(settled));
        },
      };
      const waiters = this.settleWaiters.get(id) ?? [];
      waiters.push(waiter);
      this.settleWaiters.set(id, waiters);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  pill(): string | undefined {
    return pillForSubagentRecords(this.records);
  }
}
