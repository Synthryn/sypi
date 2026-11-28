import { readFileSync, realpathSync, statSync } from "node:fs";
import { sep } from "node:path";
import { isObj } from "../../openapi/src/spec.ts";

/** What the overrides file changes for one route (or, under `*`, for every route). */
export interface Override {
  readonly status?: number;
  /** Sent as the body; a string goes out as it is, anything else as JSON. */
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly delayMs?: number;
  readonly errorRate?: number;
}

const KEYS = ["status", "body", "headers", "delayMs", "errorRate"];
const KEY = /^(?:\*|[A-Z]{3,7} \/\S*)$/u;
const FILE_MAX = 1_000_000;
const NONE: Readonly<Record<string, Override>> = {};

const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

/** The overrides a file's text holds; a mistake is named so the person can fix the file. */
export function parseOverrides(source: string): Record<string, Override> {
  let document: unknown;
  try {
    document = JSON.parse(source);
  } catch (error) {
    throw new Error(`not valid JSON: ${String(error).slice(0, 120)}`, { cause: error });
  }
  if (!isObj(document)) throw new Error("expected an object of `METHOD /path` keys");
  const out: Record<string, Override> = {};
  for (const [key, value] of Object.entries(document)) {
    if (!KEY.test(key)) throw new Error(`"${key}" is not "METHOD /path" or "*"`);
    if (!isObj(value)) throw new Error(`${key}: expected an object`);
    for (const name of Object.keys(value))
      if (!KEYS.includes(name)) throw new Error(`${key}: unknown ${name} (${KEYS.join(", ")})`);
    if (value["status"] !== undefined && !whole(value["status"], 100, 599))
      throw new Error(`${key}: status is a whole number from 100 to 599`);
    if (value["delayMs"] !== undefined && !whole(value["delayMs"], 0, 60_000))
      throw new Error(`${key}: delayMs is a whole number from 0 to 60000`);
    if (value["errorRate"] !== undefined && !whole(value["errorRate"], 0, 100))
      throw new Error(`${key}: errorRate is a whole number from 0 to 100`);
    const headers = value["headers"];
    if (
      headers !== undefined &&
      (!isObj(headers) || Object.values(headers).some((item) => typeof item !== "string"))
    )
      throw new Error(`${key}: headers is an object of text values`);
    out[key] = value as Override;
  }
  return out;
}

/** The overrides file, read again whenever it changes; a broken edit keeps the last good one. */
export class OverrideFile {
  private stamp = "";
  private overrides = NONE;
  /** Why the file could not be used, or "". */
  error = "";

  constructor(
    readonly path: string,
    private readonly workspace: string,
  ) {}

  /** A file that is missing is no overrides at all. */
  current(): Readonly<Record<string, Override>> {
    let stamp = "missing";
    try {
      const info = statSync(this.path);
      stamp = `${info.mtimeMs}:${info.size}`;
    } catch {
      this.overrides = NONE;
      this.error = "";
      this.stamp = stamp;
      return this.overrides;
    }
    if (stamp === this.stamp) return this.overrides;
    this.stamp = stamp;
    try {
      const real = realpathSync(this.path);
      if (!real.startsWith(`${realpathSync(this.workspace)}${sep}`))
        throw new Error("is outside the workspace");
      if (statSync(real).size > FILE_MAX) throw new Error("larger than 1 MB");
      this.overrides = parseOverrides(readFileSync(real, "utf8"));
      this.error = "";
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
    return this.overrides;
  }
}
