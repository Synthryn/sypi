import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export interface Entry {
  readonly status: number;
  readonly body: string;
  readonly truncated: boolean;
}
export interface Caps {
  readonly maxBytes: number;
  readonly maxEntries: number;
}

const isStored = (value: unknown): value is { key: string } & Entry =>
  typeof value === "object" &&
  value !== null &&
  "key" in value &&
  typeof value.key === "string" &&
  "status" in value &&
  Number.isFinite(value.status) &&
  "body" in value &&
  typeof value.body === "string" &&
  "truncated" in value &&
  typeof value.truncated === "boolean";

/** Registry answers kept in the data folder: a file each, the least recently used dropped past the caps. */
export class Cache {
  constructor(
    private readonly dir: string,
    private readonly clock: () => number = Date.now,
  ) {}

  private file(key: string) {
    return join(this.dir, `${createHash("sha256").update(key).digest("hex").slice(0, 40)}.json`);
  }

  get(key: string, ttlMs: number): Entry | undefined {
    const file = this.file(key);
    try {
      const age = this.clock() - statSync(file).mtimeMs;
      if (age > ttlMs) return undefined;
      const stored: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!isStored(stored) || stored.key !== key) return undefined;
      const now = new Date(this.clock());
      // Reading refreshes recency for eviction, not freshness: the age is from the fetch.
      utimesSync(file, now, statSync(file).mtime);
      return { status: stored.status, body: stored.body, truncated: stored.truncated };
    } catch {
      return undefined;
    }
  }

  put(key: string, entry: Entry, caps: Caps) {
    mkdirSync(this.dir, { recursive: true });
    const file = this.file(key);
    const text = JSON.stringify({ key, ...entry });
    if (Buffer.byteLength(text) > caps.maxBytes) return;
    writeFileSync(`${file}.tmp`, text);
    renameSync(`${file}.tmp`, file);
    utimesSync(file, new Date(this.clock()), new Date(this.clock()));
    this.evict(caps);
  }

  /** Files by recency, newest first, with sizes. */
  private files() {
    try {
      return readdirSync(this.dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => {
          const stats = statSync(join(this.dir, name));
          return { path: join(this.dir, name), size: stats.size, used: stats.atimeMs };
        })
        .toSorted((a, b) => b.used - a.used);
    } catch {
      return [];
    }
  }

  private evict(caps: Caps) {
    let bytes = 0;
    let count = 0;
    for (const file of this.files()) {
      bytes += file.size;
      count++;
      if (bytes > caps.maxBytes || count > caps.maxEntries) rmSync(file.path, { force: true });
    }
  }

  stats() {
    const files = this.files();
    return { entries: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0) };
  }

  clear() {
    for (const file of this.files()) rmSync(file.path, { force: true });
  }
}
