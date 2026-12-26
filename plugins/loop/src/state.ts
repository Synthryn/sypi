import type { Spend } from "@synthryn/sypi/sdk/host";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A loop waiting for the person's `/loop continue`. */
export interface Paused {
  readonly prompt: string;
  readonly runs: number;
  /** Milliseconds the loop has spent running, so the time limit counts only active time. */
  readonly elapsed: number;
  readonly lastReply: string;
  /** What the runs so far have used; `/loop continue` adds to it. */
  readonly spend?: Spend;
  /** Seconds the timer waits between runs; absent for a loop without one. */
  readonly interval?: number;
  /** The wait the slowdown has reached, in seconds. */
  readonly delay?: number;
}

/** Paused loops by session, kept in one JSON file so a restart does not lose them. */
export class Store {
  private readonly file: string;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "paused.json");
  }
  private read(): Record<string, Paused> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      return parsed !== null && typeof parsed === "object"
        ? (parsed as Record<string, Paused>)
        : {};
    } catch {
      return {};
    }
  }
  get(session: string): Paused | undefined {
    return this.read()[session];
  }
  set(session: string, value: Paused | undefined): void {
    const all = new Map(Object.entries(this.read()));
    if (value === undefined) all.delete(session);
    else all.set(session, value);
    writeFileSync(`${this.file}.tmp`, JSON.stringify(Object.fromEntries(all)));
    renameSync(`${this.file}.tmp`, this.file);
  }
}
