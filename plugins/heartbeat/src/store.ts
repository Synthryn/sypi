import { NO_SPEND, type Spend } from "@synthryn/sypi/sdk/host";
import { createHash, randomUUID } from "node:crypto";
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

type Outcome = "quiet" | "alert" | "failed" | "skipped";

export interface Entry {
  readonly at: number;
  readonly outcome: Outcome;
  /** The reply that needs attention, the reason it failed or was skipped; empty when quiet. */
  readonly text: string;
  /** Started by the person (`/heartbeat now`) rather than by the schedule. */
  readonly manual: boolean;
}

export interface Data {
  /** False until the person first starts it: nothing runs before that. */
  started: boolean;
  paused: boolean;
  /** When the next check-in is due; `null` while paused. */
  next: number | null;
  /** The checklist file the person chose in the panel; empty means the setting. */
  path: string;
  /** Newest first, at most `KEPT`. */
  history: Entry[];
  /** When check-ins stop unless renewed; `null` never. */
  expires: number | null;
  /** Failed check-ins in a row. */
  failures: number;
  /** What check-ins have used since the last start or resume. */
  spend: Spend;
  /** Hash of the workspace checklist the person approved, and of the one they were last told about. */
  approved: string;
  offered: string;
}

export const LIFE_MS = 30 * 24 * 60 * 60_000;
export const MAX_FAILURES = 5;

export const KEPT = 50;
export const TEXT_CHARS = 1500;
const OUTCOMES = ["quiet", "alert", "failed", "skipped"];

const isEntry = (value: unknown): value is Entry => {
  const entry = value as Record<string, unknown> | null;
  return (
    entry !== null &&
    typeof entry === "object" &&
    Number.isFinite(entry["at"]) &&
    OUTCOMES.includes(entry["outcome"] as string) &&
    typeof entry["text"] === "string" &&
    typeof entry["manual"] === "boolean"
  );
};

const fresh = (): Data => ({
  started: false,
  paused: true,
  next: null,
  path: "",
  history: [],
  expires: null,
  failures: 0,
  spend: NO_SPEND,
  approved: "",
  offered: "",
});

const count = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);
function spendOf(value: unknown): Spend {
  const spend = (value ?? {}) as Record<string, unknown>;
  return {
    tokens: count(spend["tokens"]),
    costUsd: count(spend["costUsd"]),
    unpriced: spend["unpriced"] === true,
  };
}

/**
 * The state of one workspace, kept in a JSON file in the package's data folder. Every change reads the file, applies
 * the change and writes it back through a temporary file; a file that does not parse is set aside as
 * `heartbeat.json.bad-<time>` rather than lost.
 */
export class Store {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly file: string;
  constructor(
    readonly dir: string,
    workspace: string,
  ) {
    const key = createHash("sha256").update(workspace).digest("hex").slice(0, 16);
    this.file = join(dir, `heartbeat-${key}.json`);
  }

  read(): Data {
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return fresh();
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const field = (key: string): unknown =>
        typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, key) : undefined;
      const next = field("next");
      const path = field("path");
      const history = field("history");
      const approved = field("approved");
      const offered = field("offered");
      return {
        started: field("started") === true,
        paused: field("paused") !== false,
        next: typeof next === "number" && Number.isFinite(next) ? next : null,
        path: typeof path === "string" ? path : "",
        history: Array.isArray(history) ? history.filter(isEntry).slice(0, KEPT) : [],
        expires: typeof field("expires") === "number" ? (field("expires") as number) : null,
        failures: count(field("failures")),
        spend: spendOf(field("spend")),
        approved: typeof approved === "string" ? approved : "",
        offered: typeof offered === "string" ? offered : "",
      };
    } catch {
      setAside(this.file);
      return fresh();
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
