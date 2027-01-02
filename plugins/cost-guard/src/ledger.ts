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
import type { Configuration, Price } from "./config.ts";
import { isRecord } from "@synthryn/sypi/sdk/host";
import { locked, replace, versionOf } from "./lock.ts";

export interface Totals {
  n: number;
  input: number;
  output: number;
  cached: number;
  usd: number;
  /** Requests whose cost was unknown (no reported cost and no price for the model). */
  unpriced: number;
}
export interface Session extends Totals {
  at: number;
  /** Extra allowance the user granted this session over every limit, in USD and tokens. */
  raiseUsd: number;
  raiseTokens: number;
}
interface Data {
  v: 1;
  days: Record<string, Record<string, Totals>>;
  sessions: Record<string, Session>;
  /** Effect ids already counted, newest last, so a redelivered event is not counted twice. */
  seen: string[];
  /** Warnings already raised, so each threshold speaks once per period and limit. */
  alerts: string[];
  /** The last time the count started again from zero, for the processes that did not see it happen. */
  restart?: Restart;
}
interface Restart {
  readonly at: number;
  /** Where the damaged ledger was moved; empty when the ledger was gone. */
  readonly file: string;
  /** Whether a refusal told it to the person. */
  readonly told: boolean;
}
export interface Usage {
  readonly input: number | null;
  readonly output: number | null;
  readonly cached: number | null;
  readonly costUsd: number | null;
}

const blank = (): Data => ({ v: 1, days: {}, sessions: {}, seen: [], alerts: [] });
const SEEN = 256;
const ALERTS = 256;
const SESSIONS = 200;
const empty = (): Totals => ({ n: 0, input: 0, output: 0, cached: 0, usd: 0, unpriced: 0 });
const add = (into: Totals, from: Totals) => {
  into.n += from.n;
  into.input += from.input;
  into.output += from.output;
  into.cached += from.cached;
  into.usd += from.usd;
  into.unpriced += from.unpriced;
};

const hasNumbers = (value: unknown, keys: readonly string[]): value is Record<string, number> =>
  isRecord(value) && keys.every((key) => Number.isFinite(value[key]));
const TOTALS = Object.keys(empty());
const isTotals = (value: unknown): value is Totals => hasNumbers(value, TOTALS);
const isSession = (value: unknown): value is Session =>
  hasNumbers(value, [...TOTALS, "at", "raiseUsd", "raiseTokens"]);
const isRestart = (value: unknown): value is Restart =>
  hasNumbers(value, ["at"]) &&
  typeof value["file"] === "string" &&
  typeof value["told"] === "boolean";
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const isData = (value: unknown): value is Data =>
  isRecord(value) &&
  value["v"] === 1 &&
  isRecord(value["days"]) &&
  Object.values(value["days"]).every(
    (models) => isRecord(models) && Object.values(models).every(isTotals),
  ) &&
  isRecord(value["sessions"]) &&
  Object.values(value["sessions"]).every(isSession) &&
  isStrings(value["seen"]) &&
  isStrings(value["alerts"]) &&
  (value["restart"] === undefined || isRestart(value["restart"]));

const part = (value: number) => String(value).padStart(2, "0");
export function dayKey(at: number, utc: boolean): string {
  const date = new Date(at);
  return utc
    ? `${date.getUTCFullYear()}-${part(date.getUTCMonth() + 1)}-${part(date.getUTCDate())}`
    : `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}

function priceOf(prices: readonly Price[], model: string): Price | undefined {
  const exact = prices.find((price) => price.model === model);
  if (exact) return exact;
  return prices
    .filter((price) => price.model.endsWith("*") && model.startsWith(price.model.slice(0, -1)))
    .toSorted((a, b) => b.model.length - a.model.length)[0];
}

export function costOf(config: Configuration, model: string, usage: Usage): number | null {
  if (usage.costUsd !== null) return usage.costUsd;
  const price = priceOf(config.prices, model);
  if (!price) return null;
  const cached = Math.min(usage.cached ?? 0, usage.input ?? 0);
  const fresh = (usage.input ?? 0) - cached;
  return (
    (fresh * price.input +
      cached * (price.cachedInput ?? price.input) +
      (usage.output ?? 0) * price.output) /
    1_000_000
  );
}

function prune(data: Data, retainDays: number): void {
  const keep = new Set(Object.keys(data.days).toSorted().slice(-retainDays));
  data.days = Object.fromEntries(Object.entries(data.days).filter(([key]) => keep.has(key)));
  data.sessions = Object.fromEntries(
    Object.entries(data.sessions)
      .toSorted((a, b) => b[1].at - a[1].at)
      .slice(0, SESSIONS),
  );
}

/** The spending of every folder and session of the profile: each folder in use has its own process on the file. */
export class Ledger {
  private data: Data = blank();
  /** The version of the file that `data` was read from. */
  private version = "";
  /** Changes the file does not have yet, oldest first. `data` has them, so the limits hold here. */
  private unsaved: ((data: Data) => void)[] = [];
  /** Why they could not be written. */
  problem: string | undefined;
  /** The count started again from zero, until `told`. */
  restarted: Restart | undefined;
  readonly file: string;

  constructor(directory: string) {
    this.file = join(directory, "ledger.json");
    try {
      this.refresh();
    } catch {
      // The guard has to run to refuse a request: it refreshes before each one and says what is wrong.
    }
  }

  /** Takes in what other processes wrote since; throws when the file cannot be read. */
  refresh(): void {
    this.flush();
    this.reload();
    // A restart is written at once: the other processes learn of it from the file.
    if (this.problem === undefined) this.flush();
  }

  /** The person was told that the count started again. */
  told(): void {
    this.restarted = undefined;
    this.change((data) => {
      if (data.restart) data.restart = { ...data.restart, told: true };
    });
  }

  private restart(file: string): void {
    const known = this.data.restart?.at;
    const restart = { at: Date.now(), file, told: false };
    this.unsaved.push((data) => {
      // Another process may have noted the same one first.
      if (data.restart === undefined || data.restart.at === known) data.restart = restart;
    });
  }

  private reload(holding = false): void {
    const version = versionOf(this.file);
    if (version === this.version) return;
    const found = this.load(holding);
    const data = found ?? blank();
    for (const change of this.unsaved) change(data);
    const { restart } = data;
    // One that was told before this process had a ledger is an old one.
    if (restart && restart.at !== this.data.restart?.at && !(restart.told && this.version === ""))
      this.restarted = restart;
    this.data = data;
    this.version = found ? version : "";
  }

  /**
   * The ledger in the file; undefined when there is none. A damaged one is set aside so the next save
   * cannot reset the spend history.
   */
  private load(holding: boolean): Data | undefined {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (this.version !== "") this.restart("");
      return undefined;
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
    this.restart(setAside(this.file));
    return undefined;
  }

  /** Writes what is not in the file yet. What cannot be written is kept and tried again later. */
  flush(): void {
    if (this.unsaved.length === 0) return;
    try {
      locked(this.file, () => {
        this.reload(true);
        replace(this.file, JSON.stringify(this.data));
        this.unsaved = [];
        this.version = versionOf(this.file);
      });
      this.problem = undefined;
    } catch (error) {
      this.problem = String(error);
    }
  }

  /** `change` runs again on a newer file, so it has to look at the data it is given. */
  private change(change: (data: Data) => void): void {
    change(this.data);
    this.unsaved.push(change);
    // After a failure only `refresh` tries again: each call waits for the lock once at most.
    if (this.problem === undefined) this.flush();
  }

  /** Counts one finished call; false when its effect was already counted. */
  record(
    call: { sessionId: string; model: string; effectId: string; at: number; day: string },
    usage: Usage,
    usd: number | null,
    retainDays: number,
  ): boolean {
    const delta: Totals = {
      n: 1,
      input: usage.input ?? 0,
      output: usage.output ?? 0,
      cached: usage.cached ?? 0,
      usd: usd ?? 0,
      unpriced: usd === null ? 1 : 0,
    };
    let first = false;
    this.change((data) => {
      first = !data.seen.includes(call.effectId);
      if (!first) return;
      data.seen = [...data.seen, call.effectId].slice(-SEEN);
      const day = (data.days[call.day] ??= {});
      add((day[call.model] ??= empty()), delta);
      const session = (data.sessions[call.sessionId] ??= {
        ...empty(),
        at: call.at,
        raiseUsd: 0,
        raiseTokens: 0,
      });
      add(session, delta);
      session.at = Math.max(session.at, call.at);
      prune(data, retainDays);
    });
    return first;
  }

  session(sessionId: string): Session {
    return this.data.sessions[sessionId] ?? { ...empty(), at: 0, raiseUsd: 0, raiseTokens: 0 };
  }

  raise(sessionId: string, usd: number, tokens: number, at: number): void {
    this.change((data) => {
      const session = (data.sessions[sessionId] ??= {
        ...empty(),
        at,
        raiseUsd: 0,
        raiseTokens: 0,
      });
      session.raiseUsd += usd;
      session.raiseTokens += tokens;
    });
  }

  /** Per-model totals of the keys that start with `prefix` (`YYYY-MM-DD` or `YYYY-MM`). */
  models(prefix: string): ReadonlyMap<string, Totals> {
    const out = new Map<string, Totals>();
    for (const [key, models] of Object.entries(this.data.days))
      if (key.startsWith(prefix))
        for (const [model, totals] of Object.entries(models)) {
          const sum = out.get(model) ?? empty();
          add(sum, totals);
          out.set(model, sum);
        }
    return out;
  }

  total(prefix: string): Totals {
    const sum = empty();
    for (const totals of this.models(prefix).values()) add(sum, totals);
    return sum;
  }

  /** Marks a warning as raised; true the first time. */
  alert(key: string): boolean {
    if (this.data.alerts.includes(key)) return false;
    let first = false;
    this.change((data) => {
      first = !data.alerts.includes(key);
      if (first) data.alerts = [...data.alerts, key].slice(-ALERTS);
    });
    return first;
  }
}

/** A link never replaces an earlier `.bad-` copy; the copy is for filesystems without hard links. */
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
 * The file is first taken by an atomic rename to a unique name, so a good file another process
 * writes to the same path afterwards is never removed. A `<file>.held-*` left by a crash between
 * that rename and the final name is finished first.
 */
function setAside(file: string): string {
  const prefix = `${basename(file)}.held-`;
  for (const name of readdirSync(dirname(file)))
    if (name.startsWith(prefix)) finishSetAside(file, join(dirname(file), name));
  const held = `${file}.held-${randomUUID()}`;
  renameSync(file, held);
  return finishSetAside(file, held);
}
