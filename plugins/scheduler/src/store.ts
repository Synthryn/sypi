import { randomUUID } from "node:crypto";
import {
  constants,
  copyFileSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Spend } from "@synthryn/sypi/sdk/host";
import type { Rule } from "./rules.ts";

/** What the last run left: the host job it was, whether it worked, and the text it produced. */
interface Last {
  readonly at: number;
  readonly ok: boolean;
  /** The host Jobs tray id of a run; empty for a reminder. */
  readonly jobId: string;
  /** The answer, or why it failed; at most `RESULT_CHARS`. */
  readonly result: string;
}

export interface Job {
  readonly id: number;
  /** `run` sends the text to the agent (read-only); `remind` shows it as a notification. */
  readonly kind: "run" | "remind";
  readonly text: string;
  /** The schedule as it was typed, for display. */
  readonly spec: string;
  readonly rule: Rule;
  /** When it fires next; `null` once a one-time schedule has fired. */
  next: number | null;
  paused: boolean;
  readonly created: number;
  runs: number;
  last?: Last;
  /** When a repeating schedule stops: `null` never, absent `LIFE_MS` after it was added. */
  expires?: number | null;
  /** Failed runs in a row. */
  failures?: number;
  /** What its runs have used since it was added or last resumed. */
  spend?: Spend;
}

export const LIFE_MS = 30 * 24 * 60 * 60_000;
export const MAX_FAILURES = 5;

/** When a repeating schedule expires; `undefined` for a one-time or permanent one. */
export function expiry(job: Job): number | undefined {
  if (job.rule.kind === "once" || job.rule.kind === "reset" || job.expires === null)
    return undefined;
  return job.expires ?? job.created + LIFE_MS;
}

export interface Data {
  seq: number;
  jobs: Job[];
}

export const MAX_JOBS = 12;
export const TEXT_CHARS = 1500;
export const RESULT_CHARS = 4000;

const isRule = (value: unknown): value is Rule => {
  const rule = value as Record<string, unknown> | null;
  if (rule === null || typeof rule !== "object") return false;
  return (
    ((rule["kind"] === "once" || rule["kind"] === "reset") && Number.isFinite(rule["at"])) ||
    (rule["kind"] === "every" && Number.isFinite(rule["ms"])) ||
    (rule["kind"] === "cron" && typeof rule["expr"] === "string")
  );
};

const isJob = (value: unknown): value is Job => {
  const job = value as Record<string, unknown> | null;
  return (
    job !== null &&
    typeof job === "object" &&
    Number.isSafeInteger(job["id"]) &&
    (job["kind"] === "run" || job["kind"] === "remind") &&
    typeof job["text"] === "string" &&
    typeof job["spec"] === "string" &&
    isRule(job["rule"]) &&
    (job["next"] === null || Number.isFinite(job["next"])) &&
    typeof job["paused"] === "boolean" &&
    Number.isFinite(job["created"]) &&
    Number.isSafeInteger(job["runs"])
  );
};

/**
 * The schedules, kept in one JSON file in the package's data folder. Every change reads the file,
 * applies the change and writes it back through a temporary file, so a crash never leaves half a
 * file; a file that does not parse is set aside as `schedules.json.bad-<time>` rather than lost.
 */
export class Store {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly dir: string) {}

  private get file() {
    return join(this.dir, "schedules.json");
  }

  read(): Data {
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { seq: 0, jobs: [] };
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const field = (key: string): unknown =>
        typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, key) : undefined;
      const listed = field("jobs");
      const stored = field("seq");
      const jobs = Array.isArray(listed) ? listed.filter(isJob) : [];
      const seq = typeof stored === "number" && Number.isSafeInteger(stored) ? stored : 0;
      return { seq: Math.max(seq, ...jobs.map((job) => job.id)), jobs };
    } catch {
      setAside(this.file);
      return { seq: 0, jobs: [] };
    }
  }

  /** Runs `change` on the current data and saves the result; changes run one at a time. */
  update<T>(change: (data: Data) => T): Promise<T> {
    const run = this.queue.then(() => {
      const data = this.read();
      const result = change(data);
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(data)}\n`, { mode: 0o600 });
      renameSync(temporary, this.file);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** Takes `held` to a fresh `<file>.bad-<time>` name: a link, which never replaces an earlier copy, or a copy where the filesystem has no hard links. */
function finishSetAside(file: string, held: string): string {
  for (let n = 0; ; n++) {
    const aside = `${file}.bad-${Date.now()}${n === 0 ? "" : `-${n}`}`;
    try {
      try {
        linkSync(held, aside);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
        copyFileSync(held, aside, constants.COPYFILE_EXCL);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    unlinkSync(held);
    return aside;
  }
}

/**
 * Moves a damaged file to `<file>.bad-<time>` and returns that path. The file is first taken by an
 * atomic rename to a unique name, so a good file another process writes to the same path afterwards
 * is never removed. A `<file>.held-*` left by a crash between that rename and the final name is
 * finished first.
 */
function setAside(file: string): string {
  const prefix = `${basename(file)}.held-`;
  for (const name of readdirSync(dirname(file)))
    if (name.startsWith(prefix)) finishSetAside(file, join(dirname(file), name));
  const held = `${file}.held-${randomUUID()}`;
  renameSync(file, held);
  return finishSetAside(file, held);
}
