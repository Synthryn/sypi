import type { ToolKind } from "../../config/domains/tools.ts";
import type { CommandOutput } from "../tool-cards/structured-model.ts";

type Record_ = Readonly<Record<string, unknown>>;

const record = (value: unknown): Record_ | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record_)
    : undefined;

/** What the runtime keeps of one tool call: the request it ran and what came back. */
export interface Stored {
  readonly operation: Record_;
  readonly result: unknown;
}

/** The stored bytes as the pair they hold; `undefined` for text that is not one (a partial window, a plain output). */
export function storedOf(text: string): Stored | undefined {
  try {
    const value = record(JSON.parse(text));
    const operation = record(value?.["operation"]);
    return value !== undefined && operation !== undefined && "result" in value
      ? { operation, result: value["result"] }
      : undefined;
  } catch {
    return undefined;
  }
}

/** A stored string field, or empty when the record holds something else there. */
export const textOf = (field: unknown): string => (typeof field === "string" ? field : "");
const countOf = (field: unknown): number => (typeof field === "number" ? field : 0);

const KINDS: readonly [RegExp, ToolKind][] = [
  [/edit/u, "edit"],
  [/command|bash|shell/u, "bash"],
  [/search/u, "search"],
  [/read/u, "read"],
  [/write/u, "write"],
];

/** The card kind the call belongs to, from what the runtime says it did. */
export function kindOfStored({ operation, result }: Stored): ToolKind {
  const said = `${textOf(operation["kind"])} ${textOf(record(result)?.["operation"])}`;
  return KINDS.find(([pattern]) => pattern.test(said))?.[1] ?? "other";
}

export function fileOf({ operation, result }: Stored): string {
  const files = record(result)?.["files"];
  const named = Array.isArray(files) ? files[0] : undefined;
  const path = operation["path"];
  return typeof path === "string" ? path : typeof named === "string" ? named : "";
}

export function statusOf({ result }: Stored): string {
  const status = record(result)?.["status"];
  return typeof status === "string" ? status : "";
}

/** `expectedRevision` as `Expected revision`. */
export function humanize(key: string): string {
  const words = key
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replaceAll(/[-_.]+/gu, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Keys that name runtime bookkeeping, not what the call did: they sit behind Details. */
const BOOKKEEPING =
  /(^|[a-z])(Id|Ids)$|^id$|digest|generation|revision|root$|^resource|^kind$|^execution$|environment|profile/iu;

export interface OperationRow {
  readonly label: string;
  readonly value: string;
  readonly detail: boolean;
}

const shown = (value: unknown, limit: number): string => {
  const text =
    typeof value === "string"
      ? value
      : Array.isArray(value) && value.every((item) => typeof item === "string")
        ? value.join(" ")
        : JSON.stringify(value);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

/** The request as label/value rows, nested objects one level deep as `Parent · child`. */
export function operationRows(operation: Record_, limit: number): OperationRow[] {
  const rows: OperationRow[] = [];
  for (const [key, value] of Object.entries(operation)) {
    if (value === null || value === undefined) continue;
    const detail = BOOKKEEPING.test(key);
    const nested = record(value);
    if (nested === undefined || detail) {
      rows.push({ label: humanize(key), value: shown(value, limit), detail });
      continue;
    }
    for (const [inner, innerValue] of Object.entries(nested)) {
      if (innerValue === null || innerValue === undefined) continue;
      rows.push({
        label: `${humanize(key)} · ${humanize(inner).toLowerCase()}`,
        value: shown(innerValue, limit),
        detail: BOOKKEEPING.test(inner),
      });
    }
  }
  return rows.toSorted((a, b) => Number(a.detail) - Number(b.detail));
}

/** A command's stored result as the command card draws one; `undefined` for any other result. */
export function commandOf({ operation, result }: Stored): CommandOutput | undefined {
  const value = record(result);
  if (value?.["operation"] !== "command") return undefined;
  const action = record(operation["action"]);
  const argv = Array.isArray(action?.["argv"]) ? (action["argv"] as unknown[]) : [];
  const code = value["exitCode"];
  return {
    command: [action?.["executable"], ...argv].filter((part) => typeof part === "string").join(" "),
    host: "",
    exitCode: typeof code === "number" ? code : null,
    durationMs: undefined,
    stdout: textOf(value["stdout"]),
    stderr: textOf(value["stderr"]),
    signal: textOf(value["signal"]),
    timedOut: value["reason"] === "timed_out" || value["reason"] === "timeout",
    truncated: value["stdoutTruncated"] === true || value["stderrTruncated"] === true,
    refused: false,
  };
}

/** The diff an edit's stored result carries, with how many lines it added and removed. */
export function diffOf(
  result: unknown,
): { diff: string; added: number; removed: number } | undefined {
  const value = record(result);
  const diff = value?.["diff"];
  if (typeof diff !== "string") return undefined;
  return { diff, added: countOf(value?.["added"]), removed: countOf(value?.["removed"]) };
}
