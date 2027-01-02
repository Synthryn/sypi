import { randomUUID } from "node:crypto";
import {
  constants,
  copyFileSync,
  linkSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { isRecord } from "@synthryn/sypi/sdk/host";
import { locked, replace, versionOf } from "./lock.ts";

/** Model requests of one model in one day and project. */
export interface Req {
  /** The API family that answered. */
  p: string;
  n: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  usd: number;
  /** Requests whose cost was unknown: no reported cost and no price for the model. */
  unpriced: number;
  /** Request-to-answer time: total, requests measured and the slowest, in ms. */
  ms: number;
  timed: number;
  slowest: number;
  failed: number;
  cancelled: number;
}
export interface Tool {
  n: number;
  ok: number;
  failed: number;
  refused: number;
  ms: number;
  slowest: number;
}
export interface Approvals {
  asked: number;
  allowed: number;
  denied: number;
  /** Time people took to answer: total, answers measured and the longest, in ms. */
  waitMs: number;
  waited: number;
  longest: number;
}
/** Everything one project did in one day. */
export interface Bucket {
  req: Record<string, Req>;
  tool: Record<string, Tool>;
  approvals: Approvals;
  compactions: number;
  children: number;
  childrenFailed: number;
  blocked: number;
  /** Turns (runs) settled, and how long they took in ms. */
  runs: number;
  runMs: number;
  files: number;
  lines: number;
  /** Model requests by hour of the day. */
  hours: number[];
}
export interface Session {
  first: number;
  last: number;
  project: string;
  n: number;
}
interface Data {
  v: 1;
  days: Record<string, Record<string, Bucket>>;
  sessions: Record<string, Session>;
  /** Event ids already counted, newest last, so a redelivered event is not counted twice. */
  seen: string[];
}

const SEEN = 256;
const SESSIONS = 200;
const PROJECTS = 24;
const MODELS = 32;
const TOOLS = 32;
/** The file never grows past this: the oldest days go first. */
export const MAX_BYTES = 1_500_000;
const OTHER = "other";

export const emptyReq = (provider: string): Req => ({
  p: provider,
  n: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  usd: 0,
  unpriced: 0,
  ms: 0,
  timed: 0,
  slowest: 0,
  failed: 0,
  cancelled: 0,
});
export const emptyTool = (): Tool => ({ n: 0, ok: 0, failed: 0, refused: 0, ms: 0, slowest: 0 });
export const emptyApprovals = (): Approvals => ({
  asked: 0,
  allowed: 0,
  denied: 0,
  waitMs: 0,
  waited: 0,
  longest: 0,
});
export const emptyBucket = (): Bucket => ({
  req: {},
  tool: {},
  approvals: emptyApprovals(),
  compactions: 0,
  children: 0,
  childrenFailed: 0,
  blocked: 0,
  runs: 0,
  runMs: 0,
  files: 0,
  lines: 0,
  hours: Array.from({ length: 24 }, () => 0),
});

/** Whether `value` has every field of `template` with the same kind of value (numbers finite). */
const fits = (value: unknown, template: unknown): boolean => {
  if (typeof template === "number") return Number.isFinite(value);
  if (typeof template === "string") return typeof value === "string";
  if (Array.isArray(template))
    return (
      Array.isArray(value) &&
      value.length === template.length &&
      value.every((item) => Number.isFinite(item))
    );
  return (
    isRecord(template) &&
    isRecord(value) &&
    Object.entries(template).every(([key, kind]) => fits(value[key], kind))
  );
};
const everyValue = (value: unknown, check: (item: unknown) => boolean) =>
  isRecord(value) && Object.values(value).every(check);
const isBucket = (value: unknown): boolean =>
  isRecord(value) &&
  fits(value, { ...emptyBucket(), req: {}, tool: {} }) &&
  everyValue(value["req"], (req) => fits(req, emptyReq(""))) &&
  everyValue(value["tool"], (tool) => fits(tool, emptyTool()));
const isData = (value: unknown): value is Data =>
  isRecord(value) &&
  value["v"] === 1 &&
  everyValue(value["days"], (projects) => everyValue(projects, isBucket)) &&
  everyValue(value["sessions"], (session) =>
    fits(session, { first: 0, last: 0, project: "", n: 0 }),
  ) &&
  Array.isArray(value["seen"]) &&
  value["seen"].every((id) => typeof id === "string");

const part = (value: number) => String(value).padStart(2, "0");
/** Local (or UTC) calendar day of an instant: `YYYY-MM-DD`. */
export function dayKey(at: number, utc: boolean): string {
  const date = new Date(at);
  return utc
    ? `${date.getUTCFullYear()}-${part(date.getUTCMonth() + 1)}-${part(date.getUTCDate())}`
    : `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}
export const hourOf = (at: number, utc: boolean): number =>
  utc ? new Date(at).getUTCHours() : new Date(at).getHours();

const blank = (): Data => ({ v: 1, days: {}, sessions: {}, seen: [] });

/**
 * The usage ledger: per day, project, model and tool aggregates in one bounded file. Each folder in use
 * has its own process on that file.
 */
export class Store {
  private data: Data = blank();
  /** The version of the file that `data` was read from. */
  private version = "";
  private readonly file: string;

  constructor(directory: string) {
    this.file = join(directory, "insights.json");
    this.refresh();
  }

  /** Takes in what other processes wrote since. */
  refresh(holding = false): void {
    const version = versionOf(this.file);
    if (version === this.version) return;
    this.data = this.load(holding);
    this.version = version;
  }

  /** The stored ledger, empty when there is no file. A file that is not a ledger is set aside as `.bad-<time>` so the next save cannot erase the history. */
  private load(holding: boolean): Data {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return blank();
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (isData(parsed)) return parsed;
    // Another process may have replaced it by now: only the holder of the lock may move it.
    if (!holding) return locked(this.file, () => this.load(true));
    setAside(this.file);
    return blank();
  }

  get days(): Readonly<Record<string, Readonly<Record<string, Bucket>>>> {
    return this.data.days;
  }
  get sessions(): Readonly<Record<string, Session>> {
    return this.data.sessions;
  }

  /** True the first time an event id is seen. */
  fresh(eventId: string): boolean {
    if (this.data.seen.includes(eventId)) return false;
    this.data.seen.push(eventId);
    if (this.data.seen.length > SEEN) this.data.seen.splice(0, this.data.seen.length - SEEN);
    return true;
  }

  /** The bucket of a day and project; a project past the limit counts as `other`. */
  bucket(day: string, project: string): Bucket {
    const projects = (this.data.days[day] ??= {});
    const name = project in projects || Object.keys(projects).length < PROJECTS ? project : OTHER;
    return (projects[name] ??= emptyBucket());
  }

  req(bucket: Bucket, model: string, provider: string): Req {
    const name = model in bucket.req || Object.keys(bucket.req).length < MODELS ? model : OTHER;
    return (bucket.req[name] ??= emptyReq(provider));
  }

  tool(bucket: Bucket, name: string): Tool {
    const key = name in bucket.tool || Object.keys(bucket.tool).length < TOOLS ? name : OTHER;
    return (bucket.tool[key] ??= emptyTool());
  }

  /** Notes that a session was active at `at` in `project`. */
  touch(id: string, project: string, at: number, requests = 0): void {
    const known = (this.data.sessions[id] ??= { first: at, last: at, project, n: 0 });
    known.first = Math.min(known.first, at);
    known.last = Math.max(known.last, at);
    known.n += requests;
  }

  private keepNewest(days: number): void {
    this.data.days = Object.fromEntries(
      Object.entries(this.data.days)
        .toSorted((a, b) => a[0].localeCompare(b[0]))
        .slice(-days),
    );
  }

  /**
   * Runs `change` on the newest ledger and writes the result when it returns true, while no other process
   * does the same. Throws, with nothing counted, when its turn does not come in time.
   */
  update(retainDays: number, change: () => boolean): boolean {
    return locked(this.file, () => {
      this.refresh(true);
      if (!change()) return false;
      this.save(retainDays);
      return true;
    });
  }

  /** Drops what is past retention, then writes the file; the oldest days go first while it is too big. */
  private save(retainDays: number): void {
    this.keepNewest(retainDays);
    const live = Object.entries(this.data.sessions).toSorted((a, b) => b[1].last - a[1].last);
    if (live.length > SESSIONS) this.data.sessions = Object.fromEntries(live.slice(0, SESSIONS));
    let text = JSON.stringify(this.data);
    while (text.length > MAX_BYTES && Object.keys(this.data.days).length > 1) {
      this.keepNewest(Object.keys(this.data.days).length - 1);
      text = JSON.stringify(this.data);
    }
    replace(this.file, text);
    this.version = versionOf(this.file);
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
