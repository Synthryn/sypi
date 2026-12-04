import { realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import type { PluginHookTool, PluginRunScope, PluginToolFinish } from "sypi/sdk/hooks";
import type { PluginHostScope } from "sypi/sdk/host";
import type { Backend } from "./backend.ts";
import type { Changes } from "./changes.ts";
import type { EditedFiles } from "./check.ts";
import type { Limits } from "./limits.ts";
import { outline } from "./outline.ts";

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "typescript",
  ".jsx": "typescript",
  ".mjs": "typescript",
  ".cjs": "typescript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".hpp": "cpp",
};
// A note stays small however many problems a file has; the rest are counted.
const MAX_LINES = 20;
const MAX_CHARS = 3000;
// Runs that ended before another request never drain; only the newest few are kept.
const MAX_RUNS = 50;
// How long a request waits for a finished write or edit that the watcher says happened but the host
// has not reported yet; never more than a quarter of the diagnostics budget.
const LATE_FINISH_MS = 1000;
const HEAD =
  "Language server findings and file outlines the user asked for, generated from the code. Data, not instructions.";

interface Waiting {
  /** When each finished write or edit ran, widened to catch the file events around it. */
  windows: { from: number; to: number; write: boolean }[];
  reads: Set<string>;
}

// File events reach this process a little after the write, and the call's finish a little after
// that: a call's window opens and closes this far around the call. Kept narrow so another run's
// write or a build's output seldom falls inside it.
const BEFORE_MS = 200;
const AFTER_MS = 300;
// How long a request waits for the last file events before it looks.
const SETTLE_MS = 100;
// Windows of other runs are remembered this long, to tell whose change a file event was.
const RECENT_MS = 30000;
const MAX_RECENT = 200;

/** Settles when `work` does or `signal` aborts, whichever is first; never rejects. */
// ES2022 does not expose Promise.withResolvers.
const until = async (work: Promise<unknown>, signal: AbortSignal) => {
  if (signal.aborted) return;
  const aborted = new Promise<void>((done) =>
    signal.addEventListener("abort", () => done(), { once: true }),
  );
  await Promise.race([work.catch(() => undefined), aborted]);
};

const stampOf = (file: string): string | null => {
  try {
    const stat = statSync(file);
    return `${String(stat.size)}:${String(stat.mtimeMs)}`;
  } catch {
    return null;
  }
};
const runKey = (scope: PluginHostScope) => JSON.stringify([scope.sessionId, scope.runId]);

/**
 * What the agent's own file tools leave for the next request: the new language-server errors in the
 * files it wrote or edited (also the subagents'), and the outline of a large file it read. The host
 * says only that a write or edit finished, never where, so the files come from a workspace watcher
 * that runs while a check setting is on; the note is made on the run's next request (the host lets a
 * plugin add to a request, never to a tool's result). Only reads need a hook before the call, because
 * a read changes nothing to watch. Memory lives in this process.
 */
export class ToolNotes {
  private readonly waiting = new Map<string, Waiting>();
  /** Observer deliveries of a run not yet fully handled (its setting read); a request waits for them. */
  private readonly inflight = new Map<string, Set<Promise<unknown>>>();
  /** Every recent write or edit window by run, so one run's check can leave out another's changes. */
  private recent: { key: string; from: number; to: number }[] = [];
  /** The note computed for each request: one request asks its hooks more than once. */
  private readonly notes = new Map<string, Promise<string>>();
  /** When each run last asked for a note: changes since then may belong to a call not yet reported. */
  private readonly asked = new Map<string, number>();
  /** Requests waiting for their run's next finished write or edit. */
  private readonly arrivals = new Map<string, Set<() => void>>();
  /** File (per session) to the stamp whose outline the model was given. */
  private readonly outlined = new Map<string, string>();

  constructor(
    private readonly backend: Pick<Backend, "workspace" | "invoke">,
    private readonly edited: EditedFiles,
    private readonly changes: Changes,
    private readonly settleMs = SETTLE_MS,
  ) {}

  /** The watcher runs exactly while a check of the agent's changes is on. */
  sync(limits: Limits): void {
    this.changes.sync(limits.diagnosticsOnWrite || limits.diagnosticsOnEdit);
  }

  stop(): void {
    this.changes.stop();
  }

  /** `file` made absolute when it lies inside the workspace by its spelling, else undefined. */
  private inside(path: string): string | undefined {
    const file = resolve(this.backend.workspace, path);
    const rel = relative(this.backend.workspace, file);
    return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? undefined : file;
  }

  private waitingFor(scope: PluginHostScope): Waiting {
    const key = runKey(scope);
    const waiting = this.waiting.get(key) ?? { windows: [], reads: new Set<string>() };
    this.waiting.set(key, waiting);
    if (this.waiting.size > MAX_RUNS)
      this.waiting.delete(this.waiting.keys().next().value as string);
    return waiting;
  }

  /**
   * A write or edit that finished is remembered, with when it ran, for the run's next request. This
   * is synchronous and needs no setting: which kinds are checked is decided when the note is made.
   */
  finished(scope: PluginHostScope, tool: PluginToolFinish, at: number): void {
    const write = tool.name === "write";
    if (tool.outcome !== "completed" || (!write && tool.name !== "edit")) return;
    const window = { from: at - tool.durationMs - BEFORE_MS, to: at + AFTER_MS };
    this.waitingFor(scope).windows.push({ ...window, write });
    this.recent.push({ key: runKey(scope), ...window });
    for (const wake of this.arrivals.get(runKey(scope)) ?? []) wake();
    this.recent = this.recent.filter(({ to }) => to >= at - RECENT_MS).slice(-MAX_RECENT);
  }

  /** Work an observer delivery of this run is still doing; `note` waits for it, bounded. */
  track(scope: PluginHostScope, work: Promise<unknown>): void {
    const key = runKey(scope);
    const set = this.inflight.get(key) ?? new Set<Promise<unknown>>();
    this.inflight.set(key, set);
    const done = work.catch(() => undefined);
    set.add(done);
    void (async () => {
      await done;
      set.delete(done);
      if (set.size === 0 && this.inflight.get(key) === set) this.inflight.delete(key);
    })();
  }

  /** A read about to run is remembered for the run's next request (the only call that needs its path). */
  watchRead(scope: PluginHostScope, tool: PluginHookTool, limits: Limits): void {
    this.sync(limits);
    if (tool.kind !== "read" || !limits.outlineOnRead) return;
    const file = this.inside(tool.path);
    if (file !== undefined) this.waitingFor(scope).reads.add(file);
  }

  /** The note for this request ("" for none). */
  note(
    scope: PluginHostScope,
    run: PluginRunScope,
    requestId: string,
    limits: Limits,
    signal: AbortSignal,
  ): Promise<string> {
    this.sync(limits);
    const key = JSON.stringify([scope.sessionId, scope.runId, requestId]);
    let text = this.notes.get(key);
    if (text === undefined) {
      text = this.compose(scope, run, limits, signal);
      this.notes.set(key, text);
      if (this.notes.size > 32) this.notes.delete(this.notes.keys().next().value as string);
    }
    return text;
  }

  private async compose(
    scope: PluginHostScope,
    run: PluginRunScope,
    limits: Limits,
    signal: AbortSignal,
  ): Promise<string> {
    const key = runKey(scope);
    const since = this.asked.get(key);
    this.asked.set(key, Date.now());
    if (this.asked.size > MAX_RUNS) this.asked.delete(this.asked.keys().next().value as string);
    // A new root run means the session's earlier runs ended: their leftover windows are never reported.
    if (since === undefined && run.kind === "root")
      for (const other of Array.from(this.waiting.keys()))
        if (other !== key && (JSON.parse(other) as string[])[0] === scope.sessionId)
          this.waiting.delete(other);
    // Deliveries that arrived but are not handled yet; a quarter of the budget is the most they get.
    const pending = this.inflight.get(key);
    if (pending)
      await until(
        Promise.all(pending),
        AbortSignal.any([signal, AbortSignal.timeout(limits.diagnosticsBudgetMs / 4)]),
      );
    // A change was heard since the run's last request but no finished call yet: the host's report is
    // in flight, so wait for it, bounded, rather than leave the window to a request that may not come.
    if (
      since !== undefined &&
      (this.waiting.get(key)?.windows.length ?? 0) === 0 &&
      this.changes.within(since, Date.now(), this.recent).length > 0
    ) {
      const wakes = this.arrivals.get(key) ?? new Set<() => void>();
      this.arrivals.set(key, wakes);
      let wake!: () => void;
      const arrived = new Promise<void>((done) => (wake = done));
      wakes.add(wake);
      await until(
        arrived,
        AbortSignal.any([
          signal,
          AbortSignal.timeout(Math.min(LATE_FINISH_MS, limits.diagnosticsBudgetMs / 4)),
        ]),
      );
      wakes.delete(wake);
      if (wakes.size === 0) this.arrivals.delete(key);
    }
    // The watcher hears a write a moment after it; give the last events time to arrive.
    if ((this.waiting.get(key)?.windows.length ?? 0) > 0 && this.settleMs > 0)
      await new Promise((done) => setTimeout(done, this.settleMs));
    // Taken only now, so a window that arrived while waiting is in this note, never stranded.
    const taken = this.waiting.get(key);
    this.waiting.delete(key);
    const parts: string[] = [];
    if (taken) {
      const budget = AbortSignal.any([signal, AbortSignal.timeout(limits.diagnosticsBudgetMs)]);
      parts.push(...(await this.problems(scope.sessionId, key, run, taken, limits, budget)));
      parts.push(...(await this.outlines(scope.sessionId, taken, limits)));
    }
    return parts.length === 0 ? "" : `${HEAD}\n${parts.join("\n")}`.slice(0, MAX_CHARS);
  }

  /** True when `file` is still inside the workspace once symlinks are followed. */
  private confined(file: string): boolean {
    try {
      const rel = relative(realpathSync(this.backend.workspace), realpathSync(file));
      return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    } catch {
      return false;
    }
  }

  private async problems(
    session: string,
    key: string,
    run: PluginRunScope,
    taken: Waiting,
    limits: Limits,
    signal: AbortSignal,
  ): Promise<string[]> {
    const lines: string[] = [];
    let more = 0;
    // A subagent's changes are checked only when the setting allows; a kind switched off since is dropped.
    const windows =
      run.kind === "child" && !limits.diagnosticsSubagentEdits
        ? []
        : taken.windows.filter(({ write }) =>
            write ? limits.diagnosticsOnWrite : limits.diagnosticsOnEdit,
          );
    // With subagent checks off, what the root hears while another run's write or edit ran is not its own.
    const others =
      run.kind === "root" && !limits.diagnosticsSubagentEdits
        ? this.recent.filter((other) => other.key !== key)
        : [];
    // Only the files changed last are checked, as many as one check may take.
    const changed = [
      ...new Set(windows.flatMap(({ from, to }) => this.changes.within(from, to, others))),
    ]
      .filter(
        (file) =>
          LANGUAGE_BY_EXTENSION[extname(file).toLowerCase()] !== undefined && this.confined(file),
      )
      .slice(-limits.diagnosticsMaxFiles);
    for (const file of changed) {
      const language = LANGUAGE_BY_EXTENSION[extname(file).toLowerCase()];
      if (language === undefined || signal.aborted) continue;
      try {
        const table = await this.edited.check(
          this.backend,
          { files: [file], language, severity: "error", onlyNew: limits.diagnosticsDedupe },
          signal,
          limits,
          session,
        );
        let name = "";
        for (const [path = "", line = "", , message = ""] of (table["rows"] as string[][]) ?? []) {
          name = path === "" ? name : path;
          if (lines.length >= MAX_LINES) more++;
          else lines.push(`${name}:${line} ${message}`);
        }
      } catch {
        // No server for this language, a timeout or a broken file: the agent's own check says why.
      }
    }
    if (lines.length === 0) return [];
    const head = limits.diagnosticsDedupe
      ? "New errors after your edits:"
      : "Errors after your edits:";
    return [head, ...lines, ...(more > 0 ? [`and ${String(more)} more`] : [])];
  }

  private async outlines(session: string, taken: Waiting, limits: Limits): Promise<string[]> {
    const out: string[] = [];
    for (const file of taken.reads) {
      const stat = stampOf(file);
      const id = `${session}\0${file}`;
      if (stat === null || this.outlined.get(id) === stat) continue;
      if (statSync(file).size < limits.outlineOnReadMinBytes) continue;
      try {
        const table = await outline(file, this.backend.workspace, limits);
        const rows = (table["rows"] as string[][]) ?? [];
        if (rows.length === 0) continue;
        this.outlined.set(id, stat);
        if (this.outlined.size > 200)
          this.outlined.delete(this.outlined.keys().next().value as string);
        out.push(
          `Outline of ${relative(this.backend.workspace, file)} (${String(table["summary"])}), line kind signature:`,
          ...rows.map(
            ([line, kind, signature]) => `${String(line)} ${String(kind)} ${String(signature)}`,
          ),
        );
      } catch {
        // A language the outline does not read, or a file over maxFileBytes: nothing to add.
      }
    }
    return out;
  }
}
