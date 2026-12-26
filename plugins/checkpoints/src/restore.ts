import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Checkpoints } from "./checkpoints.ts";
import type { Configuration } from "./config.ts";
import { contained, inside, snapshot } from "./files.ts";
import type { FileChange, Turn } from "./store.ts";

export interface Target {
  readonly turn: Turn;
  readonly file: FileChange;
}
export type Direction = "undo" | "redo";
export interface Outcome {
  /** Paths written back (or removed). */
  readonly done: readonly string[];
  /** Files that no longer hold what the agent left; nothing is written until the user agrees. */
  readonly conflicts: readonly { readonly path: string; readonly why: string }[];
  /** Files that cannot be put back at all, with the reason. */
  readonly unavailable: readonly { readonly path: string; readonly why: string }[];
}

export const revertible = (turn: Turn) => turn.files.filter((file) => file.undone === undefined);
export const redoable = (turn: Turn) => turn.files.filter((file) => file.undone !== undefined);

/** Targets for undoing `turns` (given oldest first): newest turn first, so each step meets the state the next expects. */
export const undoTargets = (turns: readonly Turn[]): Target[] =>
  turns.toReversed().flatMap((turn) => revertible(turn).map((file): Target => ({ turn, file })));

/** The turn whose revert came last, and its reverted files: what `/redo` brings back. */
export function lastUndone(turns: readonly Turn[]): Target[] {
  let best: Turn | undefined;
  let seq = -1;
  for (const turn of turns)
    for (const file of redoable(turn))
      if ((file.undone?.seq ?? -1) > seq) {
        seq = file.undone?.seq ?? -1;
        best = turn;
      }
  return best ? redoable(best).map((file): Target => ({ turn: best, file })) : [];
}

export const lastRevertible = (turns: readonly Turn[]): Turn | undefined =>
  turns.findLast((turn) => revertible(turn).some((file) => file.after !== undefined));

/** Replaces the file in one step, so a failure leaves the old bytes, never half of the new ones. */
function replace(path: string, bytes: Uint8Array, mode: number | undefined) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID().slice(0, 8)}.restore`;
  const current = statSync(path, { throwIfNoEntry: false })?.mode;
  try {
    writeFileSync(temporary, bytes, { flag: "wx" });
    const keep = mode ?? (current === undefined ? undefined : current & 0o7777);
    if (keep !== undefined) chmodSync(temporary, keep);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function missing(file: FileChange, direction: Direction): string | undefined {
  if (direction === "undo") {
    if (file.before === undefined)
      return file.skipped === "too-large"
        ? "too large to keep"
        : "could not be read before the change";
    if (file.after === undefined) return "the change is not finished";
    return undefined;
  }
  return file.undone?.from === undefined ? "its earlier content was too large to keep" : undefined;
}

/**
 * Puts files back (`undo`: what they held before the agent's change) or forward again (`redo`:
 * what they held when they were undone). A file whose current bytes are not what the step expects
 * -- someone changed it since -- is a conflict: if there is any, and `force` is not set, nothing is
 * written. The targets are walked in order, each step expecting what the previous one left.
 */
export function apply(
  cp: Checkpoints,
  sessionId: string,
  targets: readonly Target[],
  direction: Direction,
  config: Configuration,
  force: boolean,
): Outcome {
  const index = cp.store.load(sessionId);
  const expectedNow = new Map<string, string | null>();
  const steps: { target: Target; now: string | null; goal: string | null }[] = [];
  const conflicts: { path: string; why: string }[] = [];
  const unavailable: { path: string; why: string }[] = [];
  for (const target of targets) {
    const { file } = target;
    const why = missing(file, direction);
    const absolute = inside(cp.workspace, file.path);
    if (why !== undefined || absolute === undefined || !contained(cp.workspace, absolute)) {
      unavailable.push({ path: file.path, why: why ?? "outside the workspace" });
      continue;
    }
    const expected = direction === "undo" ? file.after : file.before;
    const goal = (direction === "undo" ? file.before : file.undone?.from) as string | null;
    let now = expectedNow.get(file.path);
    if (now === undefined) {
      const seen = snapshot(absolute, 0);
      now =
        seen.kind === "absent" ? null : seen.kind === "file" ? seen.hash : "(not a regular file)";
    }
    if (now !== expected)
      conflicts.push({
        path: file.path,
        why:
          now === null ? "was deleted since" : expected === null ? "exists again" : "changed since",
      });
    else if (direction === "undo" && file.mixed)
      conflicts.push({ path: file.path, why: "was changed between the agent's edits" });
    expectedNow.set(file.path, goal);
    steps.push({ target, now, goal });
  }
  if (conflicts.length > 0 && !force) return { done: [], conflicts, unavailable };
  const done: string[] = [];
  // A later step on a file that failed would expect what was never written.
  const failed = new Set<string>();
  for (const { target, now, goal } of steps) {
    const { file } = target;
    if (failed.has(file.path)) continue;
    const absolute = inside(cp.workspace, file.path) as string;
    // What the file holds now is kept, so the step can be undone again (a redo of an undo).
    let from: string | null | undefined = now === null ? null : undefined;
    if (direction === "undo" && now !== null) {
      const seen = snapshot(absolute, config.maxFileBytes);
      if (seen.kind === "file" && seen.bytes !== undefined) from = cp.store.put(seen.bytes);
    }
    const bytes = goal === null ? undefined : cp.store.get(goal);
    if (goal !== null && bytes === undefined) {
      failed.add(file.path);
      unavailable.push({ path: file.path, why: "its saved copy is gone" });
      continue;
    }
    try {
      if (bytes === undefined) rmSync(absolute, { force: true });
      else replace(absolute, bytes, direction === "undo" ? file.mode : undefined);
    } catch (error) {
      failed.add(file.path);
      const code = (error as NodeJS.ErrnoException).code ?? "error";
      unavailable.push({ path: file.path, why: `could not be written (${code})` });
      continue;
    }
    if (direction === "undo") file.undone = { from, seq: ++index.seq };
    else delete file.undone;
    cp.store.save(sessionId);
    done.push(file.path);
  }
  return { done, conflicts: force ? conflicts : [], unavailable };
}
