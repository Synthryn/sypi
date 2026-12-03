import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ConversationRecord } from "../storage/conversation.ts";
import type { OpenJournal } from "../storage/journal.ts";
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

/** What replaces a dropped result in a request: its outcome fields and a pointer to the original. */
export function standIn(record: ConversationRecord, originalBytes: number): ConversationRecord {
  const content = isObject(record.content) ? record.content : {};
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
        text: "[Tool result removed from this conversation to save context. The original is kept in storage and can be read back with original-read when that tool is available.]",
        transform: "context-prune-v1",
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

/**
 * The records a request sends: the dropped results replaced by stand-ins. With `auto`, results beyond
 * the newest `keep`, from before the current turn, are dropped too when their originals are readable.
 */
export async function prunedRecords(
  journal: OpenJournal,
  sessionId: string,
  records: readonly ConversationRecord[],
  auto: { readonly on: boolean; readonly keep: number },
): Promise<{
  readonly records: readonly ConversationRecord[];
  readonly changed: ReadonlySet<string>;
}> {
  const host = hosts.get(journal);
  if (host === undefined) return { records, changed: new Set() };
  const results = observe(records, host.dropped(sessionId));
  host.observe(sessionId, results);
  const ids = new Set(results.filter((result) => result.dropped).map((result) => result.effectId));
  if (auto.on) {
    const older = choose(results, { mode: "keep-last", count: auto.keep }).filter(
      (result) => result.age >= 1,
    );
    const readable = await host.restorable(older.map((result) => result.record));
    for (const result of older) if (readable.has(result.effectId)) ids.add(result.effectId);
  }
  if (ids.size === 0) return { records, changed: new Set() };
  const changed = new Set<string>();
  const next = records.map((record) => {
    if (record.kind !== "tool-result" || record.effectId === undefined || !ids.has(record.effectId))
      return record;
    if (isStandIn(record.content)) return record;
    changed.add(record.sequence);
    return standIn(record, bytesOf(record.content));
  });
  return { records: next, changed };
}
