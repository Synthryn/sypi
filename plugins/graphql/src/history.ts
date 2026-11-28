import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clip } from "./nodes.ts";
import type { OperationKind } from "./run.ts";

/** A query that was sent, with how it went. */
export interface Entry {
  readonly at: number;
  readonly query: string;
  readonly variables: string;
  readonly operation: string;
  readonly kind: OperationKind;
  readonly status: number;
  readonly ms: number;
  /** The number of errors in the answer. */
  readonly errors: number;
}

/** The queries run so far, newest last, in one small file of the package's data folder. */
export class History {
  private readonly file: string;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "history.json");
  }

  list(): Entry[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as Entry[]) : [];
    } catch {
      return [];
    }
  }

  private save(entries: readonly Entry[]) {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(entries));
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** Adds a run; the same query with the same variables moves to the end instead of repeating. */
  record(entry: Entry, kept: number) {
    const clipped = {
      ...entry,
      query: clip(entry.query, 4000),
      variables: clip(entry.variables, 1000),
    };
    const rest = this.list().filter(
      (old) => old.query !== clipped.query || old.variables !== clipped.variables,
    );
    this.save([...rest, clipped].slice(-kept));
  }

  clear() {
    this.save([]);
  }
}
