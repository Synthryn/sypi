import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** One file the agent changed in a turn. Blob ids are SHA-256 of the bytes; `null` means "no such file". */
export interface FileChange {
  readonly path: string;
  /** The bytes before the agent's first change; undefined when they were not kept (see `skipped`). */
  before: string | null | undefined;
  /** The bytes after its last change; undefined until the change has settled. */
  after: string | null | undefined;
  /** Set from the hook that saw the change until `after` is read. */
  pending?: string;
  /** The tool call of the latest pending change; its end is when `after` is read. */
  call?: string;
  /** Someone else changed the file between two of the agent's changes, so `before` does not hold it. */
  mixed?: true;
  skipped?: "too-large" | "unreadable";
  /** Permission bits of the file before the change, put back when it is restored. */
  mode?: number;
  /** Set once the change was reverted: what the file held then (kept so it can be redone). */
  undone?: { from: string | null | undefined; seq: number };
}
export interface Turn {
  readonly id: string;
  readonly n: number;
  readonly at: number;
  readonly label: string;
  /** The whole prompt that started the turn (capped), so a rewind can put it back in the message box. */
  readonly prompt?: string;
  files: FileChange[];
  /** Files a command changed beyond the first 256, whose bytes were not kept. */
  unkept?: number;
}
export interface Index {
  seq: number;
  counter: number;
  turns: Turn[];
  /**
   * Files the user reverted or redid that the model has not been told about yet, kept on disk
   * because the plugin process may stop before the next run; `runId` is the run being told.
   */
  untold?: { paths: string[]; runId?: string };
  /** The working tree as it was just before a command ran, until that command has settled (captureCommands). */
  capture?: {
    turnId: string;
    label: string;
    prompt?: string;
    batch: string;
    tree: string;
    at: number;
  };
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const SAFE = /[^A-Za-z0-9._-]/gu;
const isIndex = (value: unknown): value is Index =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray((value as Index).turns) &&
  typeof (value as Index).seq === "number" &&
  typeof (value as Index).counter === "number";

const fileStem = (sessionId: string) => sessionId.replace(SAFE, "_").slice(0, 120);

/** Erases everything kept for a session in every workspace folder of the package's data folder. */
function forgetSession(data: string, sessionId: string) {
  if (!existsSync(data)) return;
  const stem = fileStem(sessionId);
  for (const folder of readdirSync(data, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const directory = join(data, folder.name);
    rmSync(join(directory, `objects-${sessionId.replace(/[^A-Za-z0-9-]/gu, "_")}`), {
      recursive: true,
      force: true,
    });
    // The model's context checkpoint: there with or without an index of file copies.
    for (const name of [`${stem}.context.json`, `${stem}.context.json.tmp`])
      rmSync(join(directory, name), { force: true });
    if (!existsSync(join(directory, `${stem}.json`))) continue;
    rmSync(join(directory, `${stem}.json`), { force: true });
    new Store(directory).sweep(Infinity);
  }
}

/** Per-workspace files in the package's private data folder: one index per session and shared blobs by hash. */
export class Store {
  private readonly cache = new Map<string, Index>();
  constructor(readonly directory: string) {
    mkdirSync(join(directory, "blobs"), { recursive: true, mode: 0o700 });
  }

  private file(sessionId: string) {
    return join(this.directory, `${fileStem(sessionId)}.json`);
  }

  load(sessionId: string): Index {
    let index = this.cache.get(sessionId);
    if (!index) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(this.file(sessionId), "utf8"));
        index = isIndex(parsed) ? parsed : { seq: 0, counter: 0, turns: [] };
      } catch {
        index = { seq: 0, counter: 0, turns: [] };
      }
      this.cache.set(sessionId, index);
    }
    return index;
  }

  save(sessionId: string) {
    const index = this.load(sessionId);
    const file = this.file(sessionId);
    writeFileSync(`${file}.tmp`, JSON.stringify(index), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  put(bytes: Uint8Array): string {
    const id = sha(bytes);
    const file = join(this.directory, "blobs", id);
    if (!existsSync(file)) {
      writeFileSync(`${file}.tmp`, bytes, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    }
    return id;
  }

  /** The bytes of a blob, undefined when it was never kept or is gone. */
  get(id: string): Buffer | undefined {
    try {
      return readFileSync(join(this.directory, "blobs", id));
    } catch {
      return undefined;
    }
  }

  private static ids(index: Index): Set<string> {
    const ids = new Set<string>();
    for (const turn of index.turns)
      for (const file of turn.files)
        for (const id of [file.before, file.after, file.undone?.from])
          if (typeof id === "string") ids.add(id);
    return ids;
  }

  /** Bytes of the distinct snapshots one session still holds. */
  bytes(sessionId: string): number {
    let total = 0;
    for (const id of Store.ids(this.load(sessionId)))
      try {
        total += statSync(join(this.directory, "blobs", id)).size;
      } catch {
        // A blob that is gone holds nothing.
      }
    return total;
  }

  /** Erases a deleted session from every workspace folder beside this one. */
  forget(sessionId: string) {
    forgetSession(dirname(this.directory), sessionId);
    this.cache.delete(sessionId);
  }

  /** Drops idle sessions older than `maxAgeMs`, then every blob no remaining session names. */
  sweep(maxAgeMs: number, now = Date.now()) {
    const keep = new Set<string>();
    for (const name of readdirSync(this.directory)) {
      if (!name.endsWith(".json")) continue;
      const file = join(this.directory, name);
      if (now - statSync(file).mtimeMs > maxAgeMs) {
        rmSync(file, { force: true });
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        continue;
      }
      if (isIndex(parsed)) for (const id of Store.ids(parsed)) keep.add(id);
    }
    for (const id of readdirSync(join(this.directory, "blobs")))
      if (!keep.has(id)) rmSync(join(this.directory, "blobs", id), { force: true });
    this.cache.clear();
  }
}
