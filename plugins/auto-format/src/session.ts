import { isAbsolute, relative, resolve } from "node:path";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Report } from "./format.ts";

const MAX_TOUCHED = 500;
const MAX_HISTORY = 10;

export interface Run {
  readonly report: Report;
  readonly trigger: "automatic" | "command" | "tool";
}

/** `path` made workspace-relative when it lies inside `root` by its spelling alone, else undefined. */
export function lexicallyInside(root: string, path: string): string | undefined {
  const rel = relative(root, resolve(root, path));
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? undefined : rel;
}

/**
 * What the plugin remembers about the agent's file changes, in memory: it only has to last from an
 * edit to the next model request (`pending`), and across a session for `/format` (`touched`).
 */
export class Sessions {
  /** Per run: file path to its digest when the agent's change was about to be made (null: absent). */
  private readonly pending = new Map<string, Map<string, string | null>>();
  private readonly touched = new Map<string, Set<string>>();
  private readonly runs = new Map<string, Run[]>();

  private static run(scope: PluginHostScope) {
    return JSON.stringify([scope.sessionId, scope.runId]);
  }

  /** The agent is about to change `file`; remember it for the next request and for `/format`. */
  watch(scope: PluginHostScope, file: string, digest: string | null, automatic: boolean) {
    const files = this.touched.get(scope.sessionId) ?? new Set<string>();
    files.delete(file);
    files.add(file);
    if (files.size > MAX_TOUCHED) files.delete(files.values().next().value as string);
    this.touched.set(scope.sessionId, files);
    if (!automatic) return;
    const key = Sessions.run(scope);
    const waiting = this.pending.get(key) ?? new Map<string, string | null>();
    // The first digest wins: it is the file before any of this run's changes.
    if (!waiting.has(file)) waiting.set(file, digest);
    this.pending.set(key, waiting);
    // A run that ended before another request never drains; only the newest few are kept.
    if (this.pending.size > 50) this.pending.delete(this.pending.keys().next().value as string);
  }

  /** Everything this run is waiting to format, emptied. */
  take(scope: PluginHostScope): ReadonlyMap<string, string | null> {
    const key = Sessions.run(scope);
    const waiting = this.pending.get(key) ?? new Map<string, string | null>();
    this.pending.delete(key);
    return waiting;
  }

  touchedIn(sessionId: string): readonly string[] {
    return [...(this.touched.get(sessionId) ?? [])];
  }

  record(sessionId: string, run: Run) {
    const list = this.runs.get(sessionId) ?? [];
    list.unshift(run);
    this.runs.set(sessionId, list.slice(0, MAX_HISTORY));
  }

  history(sessionId: string): readonly Run[] {
    return this.runs.get(sessionId) ?? [];
  }
}
