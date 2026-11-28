import { KubeError, type Configuration } from "./config.ts";
import type { Table } from "./tables.ts";

export interface Meta {
  readonly key: string;
  readonly value: string;
}
/** A result as the table card draws it: a summary, columns and rows of text, facts and notes. */
export interface Card {
  readonly type: string;
  readonly summary: string;
  readonly count: number;
  readonly truncated: boolean;
  readonly columns: string[];
  readonly rows: string[][];
  readonly meta: Meta[];
  readonly text: string;
}

export const MAX_ROWS = 200;

export const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A table result: at most `limit` rows, every cell one clipped line. */
export function tableCard(
  type: string,
  noun: string,
  grid: Table,
  config: Configuration,
  limit: number,
  meta: Meta[],
): Card {
  const shown = grid.rows.slice(0, limit);
  return {
    type,
    summary: plural(grid.rows.length, noun),
    count: grid.rows.length,
    truncated: grid.rows.length > shown.length,
    columns: grid.columns,
    rows: shown.map((row) =>
      row.map((cell) => clip(cell.replaceAll(/[\r\n\t]+/gu, " "), config.cellChars)),
    ),
    meta,
    text:
      grid.rows.length > shown.length
        ? `Showing ${shown.length} of ${grid.rows.length}: narrow with a namespace or selector, or raise limit.`
        : "",
  };
}

/** A text result (describe, logs, diff, a kubectl message); `tail` keeps the end instead of the start. */
export function textCard(
  type: string,
  summary: string,
  body: string,
  config: Configuration,
  meta: Meta[],
  tail = false,
): Card {
  const over = body.length > config.outputChars;
  const kept = over
    ? tail
      ? body.slice(-config.outputChars)
      : body.slice(0, config.outputChars)
    : body;
  return {
    type,
    summary: clip(summary, 500),
    count: body === "" ? 0 : body.split("\n").length,
    truncated: over,
    columns: [],
    rows: [],
    meta,
    text: over ? (tail ? `… (earlier output cut)\n${kept}` : `${kept}\n… (cut)`) : kept,
  };
}

export type Args = Record<string, unknown>;

/** The arguments of a call: an object with only the named keys. */
export function argumentsOf(input: unknown, allowed: readonly string[]): Args {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new KubeError("Invalid input");
  for (const key of Object.keys(input))
    if (!allowed.includes(key)) throw new KubeError(`Unknown argument ${key}`);
  return input as Args;
}
export function text(args: Args, key: string, pattern: RegExp, hint: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !pattern.test(value))
    throw new KubeError(`${key} must be ${hint}`);
  return value;
}
export function required(args: Args, key: string, pattern: RegExp, hint: string): string {
  const value = text(args, key, pattern, hint);
  if (value === undefined) throw new KubeError(`${key} is required`);
  return value;
}
export function whole(args: Args, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new KubeError(`${key} must be a whole number from ${min} to ${max}`);
  return value;
}
export function flag(args: Args, key: string): boolean {
  const value = args[key];
  if (value !== undefined && typeof value !== "boolean")
    throw new KubeError(`${key} must be true or false`);
  return value === true;
}

/** A Kubernetes object name (no leading dash, so it cannot pose as a flag). */
export const NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/u;
export const NAME_HINT = "a Kubernetes object name";
