import type { ControlObject } from "../../../../protocol/src/session-contract.ts";
import { parseHar, type Har } from "./parse.ts";
import {
  builtinRedact,
  DEFAULT_BODY_BYTES,
  DEFAULT_LIST_LIMIT,
  listEntries,
  readEntry,
  summariseTimings,
  type HarFilter,
  type HarPart,
  type HarRedact,
} from "./query.ts";

export const HAR_OPERATIONS = ["list", "entry", "timings"] as const;
export type HarOperation = (typeof HAR_OPERATIONS)[number];

export interface HarArguments {
  readonly op: HarOperation;
  readonly source?: string;
  readonly filter: HarFilter;
  readonly limit?: number;
  readonly index?: number;
  readonly part: HarPart;
  readonly maxBytes?: number;
}

export type HarToolResult =
  | { readonly status: "completed"; readonly operation: "har"; readonly value: ControlObject }
  | { readonly status: "failed"; readonly operation: "har"; readonly reason: string };

const failed = (reason: string): HarToolResult => ({ status: "failed", operation: "har", reason });

/** HAR captures attached to each session by their workspace path; they live as long as the runtime. */
export class HarSources {
  readonly #sessions = new Map<string, Map<string, Har>>();
  readonly #redact: HarRedact;

  constructor(redact: HarRedact = builtinRedact) {
    this.#redact = redact;
  }

  /** Parses and keeps a capture; the reason when the text is not a HAR. */
  attach(sessionId: string, path: string, source: string): { entries: number } | string {
    const har = parseHar(source);
    if (typeof har === "string") return har;
    const mine = this.#sessions.get(sessionId) ?? new Map<string, Har>();
    mine.set(path, har);
    this.#sessions.set(sessionId, mine);
    return { entries: har.entries.length };
  }

  paths(sessionId: string): string[] {
    return [...(this.#sessions.get(sessionId)?.keys() ?? [])];
  }

  execute(sessionId: string, args: HarArguments): HarToolResult {
    const mine = this.#sessions.get(sessionId);
    if (!mine || mine.size === 0) return failed("no HAR file is attached to this session");
    const path = args.source ?? (mine.size === 1 ? [...mine.keys()][0] : undefined);
    if (path === undefined)
      return failed(
        `several HAR files are attached; name one as source: ${[...mine.keys()].join(", ")}`,
      );
    const har = mine.get(path);
    if (!har)
      return failed(
        `${path} is not an attached HAR file; attached: ${[...mine.keys()].join(", ")}`,
      );
    const done = (value: Record<string, unknown>): HarToolResult => ({
      status: "completed",
      operation: "har",
      value: { source: path, ...value } as ControlObject,
    });
    if (args.op === "list") {
      return done(listEntries(har, args.filter, args.limit ?? DEFAULT_LIST_LIMIT, this.#redact));
    }
    if (args.op === "timings") return done(summariseTimings(har, args.filter, this.#redact));
    if (args.index === undefined) return failed("entry needs an index from a list result");
    const entry = readEntry(
      har,
      args.index,
      args.part,
      args.maxBytes ?? DEFAULT_BODY_BYTES,
      this.#redact,
    );
    return entry
      ? done(entry)
      : failed(`no entry ${args.index}; the capture has ${har.entries.length}`);
  }
}

const KEYS = [
  "op",
  "source",
  "url",
  "method",
  "status",
  "mime",
  "limit",
  "index",
  "part",
  "maxBytes",
] as const;
const optionalText = (value: unknown): string | undefined | null =>
  value === null || value === undefined
    ? undefined
    : typeof value === "string" && value !== "" && value.length <= 4096
      ? value
      : null;
const optionalCount = (value: unknown): number | undefined | null =>
  value === null || value === undefined
    ? undefined
    : Number.isSafeInteger(value) && (value as number) >= 0
      ? (value as number)
      : null;

/** Validates a model's `har` call; `undefined` when it is malformed. */
export function parseHarArguments(value: Record<string, unknown>): HarArguments | undefined {
  if (Object.keys(value).some((key) => !(KEYS as readonly string[]).includes(key)))
    return undefined;
  const op = value["op"];
  if (!(HAR_OPERATIONS as readonly unknown[]).includes(op)) return undefined;
  const part = value["part"] ?? "both";
  if (part !== "request" && part !== "response" && part !== "both") return undefined;
  const text = Object.fromEntries(
    (["source", "url", "method", "status", "mime"] as const).map((key) => [
      key,
      optionalText(value[key]),
    ]),
  );
  const counts = Object.fromEntries(
    (["limit", "index", "maxBytes"] as const).map((key) => [key, optionalCount(value[key])]),
  );
  if (Object.values(text).includes(null) || Object.values(counts).includes(null)) return undefined;
  const filter: Record<string, string> = {};
  for (const key of ["url", "method", "status", "mime"] as const) {
    if (typeof text[key] === "string") filter[key] = text[key];
  }
  return {
    op: op as HarOperation,
    ...(typeof text["source"] === "string" ? { source: text["source"] } : {}),
    filter,
    ...(typeof counts["limit"] === "number" ? { limit: counts["limit"] } : {}),
    ...(typeof counts["index"] === "number" ? { index: counts["index"] } : {}),
    part,
    ...(typeof counts["maxBytes"] === "number" ? { maxBytes: counts["maxBytes"] } : {}),
  };
}
