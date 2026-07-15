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
}

export interface ManagerDeps {
  /** The git repo the worktrees branch from (git commands run here). */
  repoRoot: string;
  /** Root the worktrees are created under. */
  worktreeRoot: string;
  /** Run a git command in `cwd` (worktree add/remove). */
  git: (args: readonly string[], cwd: string) => Promise<void>;
  /** Launch the subagent child; `onTail` receives readable activity lines. */
  launch: (
    record: AgentRecord,
    def: AgentDef,
    onTail: (lines: readonly string[]) => void,
  ) => AgentHandle;
  /** Fork the subagent's context for a short progress summary. */
  summarize: (record: AgentRecord) => Promise<string>;
  now: () => number;
  /** Deterministic id from the spawn ordinal (test seam). */
  idFor: (ordinal: number) => string;
  /** Called whenever the record set changes (drives the pill). */
  onChange: (records: readonly AgentRecord[]) => void;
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
    const handle = this.deps.launch(record, def, (lines) => this.appendTail(id, lines));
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
    this.finish(id, "needs-approval");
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
