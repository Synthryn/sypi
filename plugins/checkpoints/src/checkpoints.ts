import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Configuration } from "./config.ts";
import { inside, snapshot } from "./files.ts";
import { Store, type FileChange, type Turn } from "./store.ts";

const DAY = 86_400_000;

/**
 * Records, per session and turn, the bytes of every file the agent is about to edit or write.
 * `record` runs in the request hook, before the change; `settle` runs once the change is done and
 * reads what the file holds then (the state a later restore expects to find).
 */
export class Checkpoints {
  readonly store: Store;
  constructor(
    readonly workspace: string,
    dataDirectory: string,
  ) {
    this.store = new Store(
      join(dataDirectory, createHash("sha1").update(workspace).digest("hex").slice(0, 16)),
    );
  }

  /** The agent is about to change `path`: keep its bytes unless this turn already did. */
  record(
    sessionId: string,
    turn: { readonly id: string; readonly label: string },
    path: string,
    batchId: string,
    config: Configuration,
    now = Date.now(),
  ) {
    const absolute = inside(this.workspace, path);
    if (absolute === undefined) return;
    const index = this.store.load(sessionId);
    let current = index.turns.find((candidate) => candidate.id === turn.id);
    if (!current) {
      current = { id: turn.id, n: ++index.counter, at: now, label: turn.label, files: [] };
      index.turns.push(current);
    }
    const known = current.files.find((file) => file.path === path);
    if (known) {
      known.pending = batchId;
      delete known.undone;
    } else {
      const seen = snapshot(absolute, config.maxFileBytes);
      const file: FileChange = { path, before: undefined, after: undefined, pending: batchId };
      if (seen.kind === "absent") file.before = null;
      else if (seen.kind === "other") file.skipped = "unreadable";
      else if (seen.bytes === undefined) file.skipped = "too-large";
      else {
        file.before = this.store.put(seen.bytes);
        file.mode = seen.mode;
      }
      current.files.push(file);
    }
    this.store.save(sessionId);
  }

  /** Reads the result of every change recorded before `exceptBatch`; a change that left the file as it was is dropped. */
  settle(sessionId: string, config: Configuration, exceptBatch?: string) {
    const index = this.store.load(sessionId);
    let changed = false;
    for (const turn of index.turns)
      for (const file of turn.files) {
        if (file.pending === undefined || file.pending === exceptBatch) continue;
        delete file.pending;
        changed = true;
        const absolute = inside(this.workspace, file.path);
        const seen =
          absolute === undefined
            ? ({ kind: "other" } as const)
            : snapshot(absolute, config.maxFileBytes);
        if (seen.kind === "other") file.skipped ??= "unreadable";
        else if (seen.kind === "absent") file.after = null;
        else {
          file.after = seen.hash;
          if (seen.bytes !== undefined) this.store.put(seen.bytes);
        }
      }
    if (!changed) return;
    for (const turn of index.turns)
      turn.files = turn.files.filter(
        (file) => file.before === undefined || file.before !== file.after,
      );
    index.turns = index.turns.filter((turn) => turn.files.length > 0);
    this.prune(sessionId, config);
  }

  /** Applies the retention settings: age, turn count, then total snapshot bytes, oldest first. */
  prune(sessionId: string, config: Configuration, now = Date.now()) {
    const index = this.store.load(sessionId);
    const before = index.turns.length;
    index.turns = index.turns.filter((turn) => now - turn.at <= config.maxAgeDays * DAY);
    while (index.turns.length > config.maxTurns) index.turns.shift();
    this.store.save(sessionId);
    while (index.turns.length > 1 && this.store.bytes(sessionId) > config.maxTotalBytes) {
      index.turns.shift();
      this.store.save(sessionId);
    }
    if (index.turns.length !== before) this.store.sweep(config.maxAgeDays * DAY, now);
  }

  turns(sessionId: string): readonly Turn[] {
    return this.store.load(sessionId).turns;
  }
}
