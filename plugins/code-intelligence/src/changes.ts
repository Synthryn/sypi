import { watch, lstatSync, readdirSync, type FSWatcher } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { SKIPPED_DIRECTORIES } from "./ast-search.ts";

// Files kept; the oldest are forgotten first. A busy build tree must not grow this without bound.
const MAX_FILES = 2000;
// Change times kept per file, so a later change by someone else does not hide the agent's own.
const MAX_STAMPS = 8;
// A watcher that failed is tried again after this long, doubling up to the cap; an event resets it.
const RETRY_MS = 1000;
const RETRY_MAX_MS = 60000;

export interface Span {
  from: number;
  to: number;
}

/**
 * Which files changed in the workspace and when, from `fs.watch`. The watcher runs only between `sync(true)`
 * and `stop`; the host never tells a plugin which path a tool wrote, so this is how a change by the
 * agent's own file tools is found without a hook that sees every call.
 *
 * macOS and Windows watch the whole tree with one native recursive watcher. Linux has none: Node walks
 * the tree and watches every folder, so there each top-level folder except the skipped ones gets its own
 * recursive watcher (a `node_modules` or `.git` nested deeper is still watched, and only ignored when
 * heard), plus a plain watcher on the root for top-level files and new folders. Symlinks are never
 * followed to a watcher; a file reached through one is checked for staying inside the workspace later.
 */
export class Changes {
  private readonly at = new Map<string, number[]>();
  private readonly watchers = new Map<string, FSWatcher>();
  private retryAt = 0;
  private delay = RETRY_MS;

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
    private readonly nativeRecursive: boolean = process.platform !== "linux",
  ) {}

  get running(): boolean {
    return this.watchers.size > 0;
  }

  /** Watch while `wanted`, stop (and forget) otherwise. A failed watcher waits out its backoff first. */
  sync(wanted: boolean): void {
    if (!wanted) return this.stop();
    if (this.watchers.size > 0 || this.now() < this.retryAt) return;
    try {
      if (this.nativeRecursive) this.add(this.root, true);
      else {
        this.add(this.root, false);
        for (const entry of readdirSync(this.root, { withFileTypes: true }))
          if (entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name))
            this.add(join(this.root, entry.name), true);
      }
    } catch {
      // No such watching here, or the folder went away: back off; the agent's own check still works.
      this.fail();
    }
  }

  private add(dir: string, recursive: boolean): void {
    const watcher = watch(dir, { recursive }, (_event, name) => {
      this.delay = RETRY_MS;
      if (!name) return;
      this.record(resolve(dir, name), this.now());
      if (!this.nativeRecursive && dir === this.root) this.adopt(name);
    });
    watcher.on("error", () => this.fail());
    this.watchers.set(dir, watcher);
  }

  /** A top-level folder that appeared after the watcher started gets its own watcher. */
  private adopt(name: string): void {
    const dir = join(this.root, name);
    if (this.watchers.has(dir) || SKIPPED_DIRECTORIES.has(name)) return;
    try {
      if (lstatSync(dir).isDirectory()) this.add(dir, true);
    } catch {
      // Gone again, or not watchable: its files are not noted.
    }
  }

  private close(): void {
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }

  private fail(): void {
    this.close();
    this.retryAt = this.now() + this.delay;
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
  }

  stop(): void {
    this.close();
    this.at.clear();
    this.retryAt = 0;
    this.delay = RETRY_MS;
  }

  record(file: string, at: number): void {
    const parts = relative(this.root, file).split(sep);
    if (parts[0] === ".." || parts.some((part) => SKIPPED_DIRECTORIES.has(part))) return;
    const stamps = this.at.get(file) ?? [];
    stamps.push(at);
    if (stamps.length > MAX_STAMPS) stamps.shift();
    this.at.delete(file);
    this.at.set(file, stamps);
    if (this.at.size > MAX_FILES) this.at.delete(this.at.keys().next().value as string);
  }

  /**
   * Files with a change in `[from, to]` that does not fall in any `except` span, last changed last.
   * Every kept change counts, not only a file's latest.
   */
  within(from: number, to: number, except: readonly Span[] = []): string[] {
    return [...this.at]
      .filter(([, stamps]) =>
        stamps.some(
          (at) =>
            at >= from && at <= to && !except.some((span) => at >= span.from && at <= span.to),
        ),
      )
      .map(([file]) => file);
  }
}
