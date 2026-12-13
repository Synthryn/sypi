import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ConversationRecord } from "../storage/conversation.ts";
import type { OpenJournal } from "../storage/journal.ts";
import { posix } from "node:path";
import { estimateRequestTokensFromBytes } from "./capacity.ts";

/**
 * Dropping old tool results from what the model is sent. The canonical record and the stored original
 * are never touched: a dropped result is replaced, in the request only, by a short stand-in that
 * names where the original is kept.
 */

/** One tool result a request carried, as much as a drop needs to be sized and chosen. */
export interface Observed {
  readonly effectId: string;
  readonly operation: string;
  /** Serialized size of the result as the model would receive it. */
  readonly bytes: number;
  /** User messages after this result; 0 is the current turn. */
  readonly age: number;
  readonly dropped: boolean;
  /** The record with its content emptied: enough to look its stored original up. */
  readonly record: ConversationRecord;
}

export type PruneRequest =
  | { readonly mode: "keep-last"; readonly count: number }
  | { readonly mode: "older-than"; readonly turns: number }
  | { readonly mode: "ids"; readonly effectIds: readonly string[] };

export type SkipReason = "unknown" | "already-dropped" | "too-small" | "original-unavailable";

export interface PruneReport {
  readonly mode: PruneRequest["mode"];
  /** True when nothing was dropped; the report says what would be. */
  readonly dryRun: boolean;
  readonly dropped: readonly {
    readonly effectId: string;
    readonly operation: string;
    readonly originalBytes: number;
    readonly age: number;
  }[];
  readonly skipped: readonly { readonly effectId: string; readonly reason: SkipReason }[];
  readonly bytesBefore: number;
  readonly bytesAfter: number;
  /** Local estimate (bytes / 3), not a provider count. */
  readonly tokensSaved: number;
  /** False until the session has made a model request, so there was nothing to choose from. */
  readonly observed: boolean;
}

export interface PruneHost {
  /** Tool results the user dropped from this session's context. */
  dropped(sessionId: string): ReadonlySet<string>;
  /** Told what each request carried, so a drop can be sized without reading the journal. */
  observe(sessionId: string, results: readonly Observed[]): void;
  /** Of these records, the effect ids whose stored original is still readable. */
  restorable(records: readonly ConversationRecord[]): Promise<ReadonlySet<string>>;
  /** Drops these results from the session's requests (`shake`), or sends them again with `restore`. */
  drop(sessionId: string, effectIds: readonly string[], restore?: boolean): void;
}
const hosts = new WeakMap<OpenJournal, PruneHost>();
export function bindPruneHost(journal: OpenJournal, host: PruneHost): void {
  hosts.set(journal, host);
}

const isObject = (value: unknown): value is ControlObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const bytesOf = (value: ControlValue): number => Buffer.byteLength(JSON.stringify(value));
const isStandIn = (content: ControlValue): boolean =>
  isObject(content) && isObject(content["projection"]) && content["projection"]["pruned"] === true;

/** The tool results of `records`, oldest first. */
export function observe(
  records: readonly ConversationRecord[],
  dropped: ReadonlySet<string> = new Set(),
): Observed[] {
  const results: Observed[] = [];
  let users = records.filter((record) => record.kind === "user-message").length;
  for (const record of records) {
    if (record.kind === "user-message") users -= 1;
    if (record.kind !== "tool-result" || record.effectId === undefined) continue;
    const { content } = record;
    results.push({
      effectId: record.effectId,
      operation:
        isObject(content) && typeof content["operation"] === "string"
          ? content["operation"]
          : "tool",
      bytes: bytesOf(content),
      age: users,
      dropped: dropped.has(record.effectId) || isStandIn(content),
      record: Object.freeze({ ...record, content: Object.freeze({}) }),
    });
  }
  return results;
}

/** Why a result left a request: dropped by the person or auto-prune, read again later, or empty. */
export type StandInReason = "pruned" | "superseded" | "useless";

const STAND_IN_TEXT: Readonly<Record<StandInReason, string>> = {
  pruned:
    "[Tool result removed from this conversation to save context. The original is kept in storage and can be read back with original-read when that tool is available.]",
  superseded:
    "[Older read removed: the same file was read again in full later in this conversation. The original is kept in storage.]",
  useless: "[Found nothing.]",
};

/** What replaces a dropped result in a request: its outcome fields and a pointer to the original. */
export function standIn(
  record: ConversationRecord,
  originalBytes: number,
  reason: StandInReason = "pruned",
): ConversationRecord {
  const content = isObject(record.content) ? record.content : {};
  // Nothing was found, so there is nothing to point back to: the smallest stand-in says so.
  if (reason === "useless")
    return Object.freeze({
      ...record,
      content: Object.freeze({
        status: content["status"] ?? "completed",
        operation: content["operation"] ?? "tool",
        projection: { pruned: true, text: STAND_IN_TEXT.useless },
      }),
    });
  const outcome: Record<string, ControlValue> = {};
  for (const key of ["status", "operation", "reason", "exitCode", "signal"])
    if (content[key] !== undefined) outcome[key] = content[key];
  return Object.freeze({
    ...record,
    content: Object.freeze({
      ...outcome,
      projection: {
        untrusted: true,
        pruned: true,
        text: STAND_IN_TEXT[reason],
        transform: reason === "pruned" ? "context-prune-v1" : `context-${reason}-v1`,
        fallback: false,
        unsupported: false,
        originalBytes,
        omittedBytes: originalBytes,
        omittedErrors: true,
        reference: { submissionId: record.submissionId, effectId: record.effectId ?? "" },
      },
    }),
  });
}

/** A result shorter than its stand-in would grow the request, so it is never dropped. */
const smaller = (result: Observed): boolean =>
  result.bytes > bytesOf(standIn(result.record, result.bytes).content);

/** Of the not yet dropped results, the ones the request names. Newest results are never chosen by count. */
export function choose(results: readonly Observed[], request: PruneRequest): Observed[] {
  const live = results.filter((result) => !result.dropped && smaller(result));
  if (request.mode === "keep-last") {
    const keep = new Set(results.slice(Math.max(0, results.length - request.count)));
    return live.filter((result) => !keep.has(result));
  }
  if (request.mode === "older-than") return live.filter((result) => result.age >= request.turns);
  const wanted = new Set(request.effectIds);
  return live.filter((result) => wanted.has(result.effectId));
}

/** Sizes a drop of the observed results; `readable` limits it to results whose original can be read back. */
export function plan(
  results: readonly Observed[],
  request: PruneRequest,
  readable: ReadonlySet<string>,
  observed: boolean,
): PruneReport {
  const chosen = choose(results, request).filter((result) => readable.has(result.effectId));
  const skipped: { effectId: string; reason: SkipReason }[] = [];
  if (request.mode === "ids") {
    const known = new Map(results.map((result) => [result.effectId, result]));
    const picked = new Set(chosen.map((result) => result.effectId));
    for (const effectId of new Set(request.effectIds)) {
      const result = known.get(effectId);
      if (picked.has(effectId)) continue;
      skipped.push({
        effectId,
        reason:
          result === undefined
            ? "unknown"
            : result.dropped
              ? "already-dropped"
              : smaller(result)
                ? "original-unavailable"
                : "too-small",
      });
    }
  }
  const bytesBefore = chosen.reduce((sum, result) => sum + result.bytes, 0);
  const bytesAfter = chosen.reduce(
    (sum, result) => sum + bytesOf(standIn(result.record, result.bytes).content),
    0,
  );
  return {
    mode: request.mode,
    dryRun: false,
    dropped: chosen.map(({ effectId, operation, bytes, age }) => ({
      effectId,
      operation,
      originalBytes: bytes,
      age,
    })),
    skipped,
    bytesBefore,
    bytesAfter,
    tokensSaved: estimateRequestTokensFromBytes(Math.max(0, bytesBefore - bytesAfter)).tokens,
    observed,
  };
}

/** The request projections that need no stored original: stale reads and empty results. */
export interface StaleProjections {
  readonly supersedeReads: boolean;
  readonly dropUseless: boolean;
}

/** The name and arguments of each tool call in the assistant records, by call id. */
function toolCalls(
  records: readonly ConversationRecord[],
  wanted: ReadonlySet<string>,
): Map<string, { readonly name: string; readonly args: ControlObject }> {
  const calls = new Map<string, { readonly name: string; readonly args: ControlObject }>();
  const visit = (value: ControlValue | undefined): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!isObject(value)) return;
    // Provider shapes differ: call_id (responses), id (messages, chat), toolUseId (converse).
    const id = value["call_id"] ?? value["toolUseId"] ?? value["id"];
    if (typeof id === "string" && wanted.has(id) && !calls.has(id)) {
      const call = isObject(value["function"]) ? value["function"] : value;
      const raw = call["arguments"] ?? call["input"] ?? call["args"];
      let args: unknown = raw;
      if (typeof raw === "string") {
        try {
          args = JSON.parse(raw);
        } catch {
          args = undefined;
        }
      }
      if (typeof call["name"] === "string" && isObject(args))
        calls.set(id, { name: call["name"], args });
    }
    for (const item of Object.values(value)) visit(item);
  };
  for (const record of records)
    if (record.kind === "assistant-message") visit(record.provider?.opaque);
  return calls;
}

const completed = (content: ControlValue): content is ControlObject =>
  isObject(content) && content["status"] === "completed";

/** A completed result that found nothing; errors, failures and truncated walks always carry signal. */
function foundNothing(content: ControlValue): boolean {
  if (!completed(content)) return false;
  const empty = (key: string): boolean =>
    Array.isArray(content[key]) && (content[key] as ControlValue[]).length === 0;
  switch (content["operation"]) {
    case "search":
      return (
        empty("matches") && content["truncated"] === false && content["diagnostic"] === undefined
      );
    case "workspace-search":
      return empty("matches") && empty("diagnostics") && content["truncated"] === false;
    case "glob":
      return empty("paths") && content["truncated"] === false && content["timedOut"] === false;
    case "command":
      return (
        content["exitCode"] === 0 &&
        content["stdout"] === "" &&
        content["stderr"] === "" &&
        content["stdoutTruncated"] !== true &&
        content["stderrTruncated"] !== true
      );
    default:
      return false;
  }
}

/**
 * The results a request can leave out without losing anything: a read of a file the model read again in
 * full later, and a result that found nothing once the model has answered after it. Both depend only on
 * later records, so a result once left out stays left out and the sent prefix stays stable.
 */
export function staleResults(
  records: readonly ConversationRecord[],
  projections: StaleProjections,
): Map<string, Exclude<StandInReason, "pruned">> {
  const stale = new Map<string, Exclude<StandInReason, "pruned">>();
  if (!projections.supersedeReads && !projections.dropUseless) return stale;
  const results = records.filter(
    (record): record is ConversationRecord & { readonly effectId: string } =>
      record.kind === "tool-result" && record.effectId !== undefined,
  );
  const calls = projections.supersedeReads
    ? toolCalls(records, new Set(results.map((record) => record.effectId)))
    : new Map();
  const readInFull = new Set<string>();
  let answered = false;
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index] as ConversationRecord;
    if (record.kind === "assistant-message") answered = true;
    if (record.kind !== "tool-result" || record.effectId === undefined) continue;
    const { content } = record;
    if (projections.dropUseless && answered && foundNothing(content)) {
      stale.set(record.effectId, "useless");
      continue;
    }
    const call = calls.get(record.effectId);
    const path = call?.args["path"];
    if (call?.name !== "read" || typeof path !== "string" || !completed(content)) continue;
    const file = posix.normalize(path);
    const operation = content["operation"];
    if (operation !== "read" && operation !== "read-range") continue;
    if (readInFull.has(file)) stale.set(record.effectId, "superseded");
    else if (operation === "read") readInFull.add(file);
  }
  return stale;
}

/**
 * The records a request sends: the dropped results replaced by stand-ins. With `auto`, results beyond
 * the newest `keep`, from before the current turn, are dropped too when their originals are readable.
 * `stale` also leaves out superseded reads and results that found nothing.
 */
export async function prunedRecords(
  journal: OpenJournal,
  sessionId: string,
  records: readonly ConversationRecord[],
  auto: { readonly on: boolean; readonly keep: number },
  stale: StaleProjections = { supersedeReads: false, dropUseless: false },
): Promise<{
  readonly records: readonly ConversationRecord[];
  readonly changed: ReadonlySet<string>;
}> {
  const host = hosts.get(journal);
  const ids = new Set<string>();
  if (host !== undefined) {
    const results = observe(records, host.dropped(sessionId));
    host.observe(sessionId, results);
    for (const result of results) if (result.dropped) ids.add(result.effectId);
    if (auto.on) {
      const older = choose(results, { mode: "keep-last", count: auto.keep }).filter(
        (result) => result.age >= 1,
      );
      const readable = await host.restorable(older.map((result) => result.record));
      for (const result of older) if (readable.has(result.effectId)) ids.add(result.effectId);
    }
  }
  const reasons = staleResults(records, stale);
  if (ids.size === 0 && reasons.size === 0) return { records, changed: new Set() };
  const changed = new Set<string>();
  const next = records.map((record) => {
    if (record.kind !== "tool-result" || record.effectId === undefined) return record;
    if (isStandIn(record.content)) return record;
    const bytes = bytesOf(record.content);
    if (ids.has(record.effectId)) {
      changed.add(record.sequence);
      return standIn(record, bytes);
    }
    const reason = reasons.get(record.effectId);
    if (reason === undefined) return record;
    const replaced = standIn(record, bytes, reason);
    // A result shorter than its stand-in stays: replacing it would grow the request.
    if (bytesOf(replaced.content) >= bytes) return record;
    changed.add(record.sequence);
    return replaced;
  });
  return changed.size === 0 ? { records, changed } : { records: next, changed };
}

/**
 * What `shake` would leave out: the oldest tool results from before the current turn whose originals
 * stay readable, until about `shedTokens` are saved (all of them when `shedTokens` is 0). The newest
 * user turn, and any tool call still unanswered inside it, are never touched. Local; no model call.
 */
export async function shakeSelection(
  journal: OpenJournal,
  sessionId: string,
  records: readonly ConversationRecord[],
  shedTokens: number,
): Promise<{ readonly effectIds: readonly string[]; readonly tokensSaved: number }> {
  const host = hosts.get(journal);
  if (host === undefined) return { effectIds: [], tokensSaved: 0 };
  const older = observe(records, host.dropped(sessionId)).filter(
    (result) => result.age >= 1 && !result.dropped,
  );
  const readable = await host.restorable(older.map((result) => result.record));
  const effectIds: string[] = [];
  let saved = 0;
  for (const result of older) {
    if (shedTokens > 0 && saved >= shedTokens) break;
    if (!readable.has(result.effectId)) continue;
    effectIds.push(result.effectId);
    saved += Math.ceil(result.bytes / 3);
  }
  return { effectIds, tokensSaved: saved };
}

/** Applies or undoes a `shake` selection. */
export function applyShake(
  journal: OpenJournal,
  sessionId: string,
  effectIds: readonly string[],
  restore = false,
): void {
  hosts.get(journal)?.drop(sessionId, effectIds, restore);
}
