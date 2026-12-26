import type { Spend } from "@synthryn/sypi/sdk/host";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** One benchmark run of an experiment; iteration 0 is the baseline. */
export interface Result {
  readonly iteration: number;
  /** The commit kept, or the best commit so far for a discarded run. */
  readonly commit: string;
  /** Null when the run produced no number. */
  readonly metric: number | null;
  readonly kept: boolean;
  readonly durationMs: number;
  /** Why a run was discarded, or a short note. */
  readonly note: string;
}
export interface Meta {
  /** What its model turns have used. */
  readonly spend?: Spend;
  readonly name: string;
  readonly goal: string;
  readonly branch: string;
  readonly worktree: string;
  readonly base: string;
  readonly direction: "min" | "max";
  readonly benchmark: string;
  readonly metric: string;
  readonly startedAt: number;
  /** Why the experiment ended; absent while it runs. */
  readonly ended?: string;
  readonly best?: { readonly commit: string; readonly metric: number };
}

/** Experiments on disk: `<dir>/<name>/meta.json` and one JSON line per result in `results.jsonl`. */
export class Store {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }
  path(name: string, file = ""): string {
    return join(this.dir, name, file);
  }
  meta(name: string): Meta | undefined {
    try {
      return JSON.parse(readFileSync(this.path(name, "meta.json"), "utf8")) as Meta;
    } catch {
      return undefined;
    }
  }
  setMeta(meta: Meta): void {
    mkdirSync(this.path(meta.name), { recursive: true });
    const file = this.path(meta.name, "meta.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(meta));
    renameSync(`${file}.tmp`, file);
  }
  add(name: string, result: Result): void {
    appendFileSync(this.path(name, "results.jsonl"), `${JSON.stringify(result)}\n`);
  }
  results(name: string): Result[] {
    try {
      return readFileSync(this.path(name, "results.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Result);
    } catch {
      return [];
    }
  }
  /** The most recently started experiment. */
  latest(): Meta | undefined {
    return readdirSync(this.dir)
      .map((name) => this.meta(name))
      .filter((meta): meta is Meta => meta !== undefined)
      .toSorted((a, b) => b.startedAt - a.startedAt)[0];
  }
}
