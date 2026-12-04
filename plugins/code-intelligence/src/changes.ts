import { watch, type FSWatcher } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { SKIPPED_DIRECTORIES } from "./ast-search.ts";

// Files kept; the oldest are forgotten first. A busy build tree must not grow this without bound.
const MAX_FILES = 2000;

/**
 * Which files changed in the workspace and when, from a recursive `fs.watch`. The watcher runs only
 * between `start` and `stop`; the host never tells a plugin which path a tool wrote, so this is how a
 * change by the agent's own file tools is found without a hook that sees every call.
 */
export class Changes {
  private readonly at = new Map<string, number>();
  private watcher: FSWatcher | undefined;

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  get running(): boolean {
    return this.watcher !== undefined;
  }

  /** Watch while `wanted`, stop (and forget) otherwise. */
  sync(wanted: boolean): void {
    if (!wanted) return this.stop();
    if (this.watcher) return;
    try {
      this.watcher = watch(this.root, { recursive: true }, (_event, name) => {
        if (name) this.record(resolve(this.root, name), this.now());
      });
      // A watcher the platform dropped (the folder went away) is started again on the next request.
      this.watcher.on("error", () => this.stop());
    } catch {
      // No recursive watching here: nothing is noted and the agent's own check still works.
    }
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = undefined;
    this.at.clear();
  }

  record(file: string, at: number): void {
    const parts = relative(this.root, file).split(sep);
    if (parts[0] === ".." || parts.some((part) => SKIPPED_DIRECTORIES.has(part))) return;
    this.at.delete(file);
    this.at.set(file, at);
    if (this.at.size > MAX_FILES) this.at.delete(this.at.keys().next().value as string);
  }

  /** Files whose last change fell in `[from, to]`, oldest first. */
  within(from: number, to: number): string[] {
    return [...this.at].filter(([, at]) => at >= from && at <= to).map(([file]) => file);
  }
}
