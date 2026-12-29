import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Configuration } from "./config.ts";
import { inside, snapshot } from "./files.ts";
import { treeBlobs, treeDiff, workTree } from "./tree.ts";
import { Store, type FileChange, type Turn } from "./store.ts";

const DAY = 86_400_000;

/**
 * Records, per session and turn, the bytes of every file the agent is about to edit or write.
 * `record` runs in the request hook, before the change; `settle` runs once the change is done and
 * reads what the file holds then (the state a later restore expects to find).
 */
export class Checkpoints {
  readonly store: Store;
  /** Files the user reverted or redid that the model has not been told about yet, per session. */
  readonly restored = new Map<string, { paths: Set<string>; runId?: string }>();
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
    turn: { readonly id: string; readonly label: string; readonly prompt?: string },
    path: string,
    batchId: string,
    config: Configuration,
    callId = batchId,
    now = Date.now(),
  ) {
    const absolute = inside(this.workspace, path);
    if (absolute === undefined) return;
    const index = this.store.load(sessionId);
    let current = index.turns.find((candidate) => candidate.id === turn.id);
    if (!current) {
      current = {
        id: turn.id,
        n: ++index.counter,
        at: now,
        label: turn.label,
        ...(turn.prompt ? { prompt: turn.prompt } : {}),
        files: [],
      };
      index.turns.push(current);
    }
    const known = current.files.find((file) => file.path === path);
    if (known) {
      if (known.undone) delete known.mixed;
      // Settled, yet the disk holds something else: a user's (or a command's) edit sits in between.
      const expected = known.undone ? known.before : known.after;
      if (known.pending === undefined && expected !== undefined) {
        const seen = snapshot(absolute, 0);
        const holds = seen.kind === "file" ? seen.hash : seen.kind === "absent" ? null : undefined;
        if (holds !== expected) known.mixed = true;
      }
      known.pending = batchId;
      known.call = callId;
      delete known.undone;
    } else {
      const seen = snapshot(absolute, config.maxFileBytes);
      const file: FileChange = {
        path,
        before: undefined,
        after: undefined,
        pending: batchId,
        call: callId,
      };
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

  /** A command is about to run: remember the working tree so `settle` can find what it changed (git repositories only). */
  beforeCommand(
    sessionId: string,
    turn: { readonly id: string; readonly label: string; readonly prompt?: string },
    batchId: string,
    maxBytes: number,
    now = Date.now(),
  ) {
    const index = this.store.load(sessionId);
    if (index.capture?.batch === batchId) return;
    const tree = workTree(this.workspace, this.objects(sessionId), maxBytes);
    if (tree === undefined) return;
    index.capture = {
      turnId: turn.id,
      label: turn.label,
      ...(turn.prompt ? { prompt: turn.prompt } : {}),
      batch: batchId,
      tree,
      at: now,
    };
    this.store.save(sessionId);
  }

  /** Where command snapshots put their objects, so none lands in the user's repository. */
  private objects(sessionId: string) {
    return join(this.store.directory, `objects-${sessionId.replace(/[^A-Za-z0-9-]/gu, "_")}`);
  }

  /** Files that differ between the tree kept before the last command and the tree now join that turn. */
  private settleCommands(sessionId: string, config: Configuration, exceptBatch?: string): boolean {
    const index = this.store.load(sessionId);
    const { capture } = index;
    if (!capture || capture.batch === exceptBatch) return false;
    delete index.capture;
    const objects = this.objects(sessionId);
    const now = workTree(this.workspace, objects, config.maxTotalBytes);
    const paths =
      now === undefined ? undefined : treeDiff(this.workspace, capture.tree, now, objects);
    if (paths === undefined || paths.length === 0) {
      this.store.save(sessionId);
      rmSync(objects, { recursive: true, force: true });
      return false;
    }
    let turn = index.turns.find((candidate) => candidate.id === capture.turnId);
    const kept = paths.slice(0, 256);
    const before = treeBlobs(
      this.workspace,
      capture.tree,
      kept.filter((path) => !turn?.files.some((file) => file.path === path)),
      config.maxFileBytes,
      objects,
    );
    for (const path of kept) {
      const absolute = inside(this.workspace, path);
      if (absolute === undefined) continue;
      const seen = snapshot(absolute, config.maxFileBytes);
      const known = turn?.files.find((file) => file.path === path);
      if (known) {
        // An edit already holds this file's first bytes; only its last ones move on.
        if (seen.kind === "absent") known.after = null;
        else if (seen.kind === "file") {
          known.after = seen.hash;
          if (seen.bytes !== undefined) this.store.put(seen.bytes);
        }
        continue;
      }
      const file: FileChange = { path, before: undefined, after: undefined };
      const was = before.get(path);
      if (was === null) file.before = null;
      else if (was === undefined) file.skipped = "unreadable";
      else if (was === "too-large") file.skipped = "too-large";
      else file.before = this.store.put(was);
      if (seen.kind === "absent") file.after = null;
      else if (seen.kind === "other") file.skipped ??= "unreadable";
      else {
        file.after = seen.hash;
        file.mode = seen.mode;
        if (seen.bytes !== undefined) this.store.put(seen.bytes);
      }
      if (!turn) {
        turn = {
          id: capture.turnId,
          n: ++index.counter,
          at: capture.at,
          label: capture.label,
          ...(capture.prompt ? { prompt: capture.prompt } : {}),
          files: [],
        };
        index.turns.push(turn);
      }
      turn.files.push(file);
    }
    if (turn && paths.length > 256) turn.unkept = (turn.unkept ?? 0) + paths.length - 256;
    rmSync(objects, { recursive: true, force: true });
    return true;
  }

  /** Reads the result of every change recorded before `exceptBatch`; a change that left the file as it was is dropped. */
  settle(sessionId: string, config: Configuration, exceptBatch?: string) {
    const commands = this.settleCommands(sessionId, config, exceptBatch);
    const read = this.read(
      sessionId,
      config,
      (file) => file.pending !== undefined && file.pending !== exceptBatch,
    );
    if (commands || read) this.tidy(sessionId, config);
  }

  /** True while a change of this tool call is still unread. */
  awaits(sessionId: string, callId: string): boolean {
    return this.store
      .load(sessionId)
      .turns.some((turn) => turn.files.some((file) => file.pending && file.call === callId));
  }

  /** A tool call ended: what its file holds right now is what the agent wrote, not a later edit. */
  finished(sessionId: string, callId: string, config: Configuration) {
    if (this.read(sessionId, config, (file) => file.pending !== undefined && file.call === callId))
      this.tidy(sessionId, config);
  }

  private read(sessionId: string, config: Configuration, due: (file: FileChange) => boolean) {
    let changed = false;
    for (const turn of this.store.load(sessionId).turns)
      for (const file of turn.files) {
        if (!due(file)) continue;
        delete file.pending;
        delete file.call;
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
    return changed;
  }

  private tidy(sessionId: string, config: Configuration) {
    const index = this.store.load(sessionId);
    for (const turn of index.turns)
      turn.files = turn.files.filter(
        (file) =>
          file.pending !== undefined || file.before === undefined || file.before !== file.after,
      );
    index.turns = index.turns.filter((turn) => turn.files.length > 0);
    this.prune(sessionId, config);
  }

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
