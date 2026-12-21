import type { ReceiptCall } from "../../runtime/saved-requests.ts";
import type { ModelPrice, StatsSession, StatsSource } from "../../runtime/stats-source.ts";
import type { CallRecord, RollupStore } from "../../features/ledger/rollups.ts";
import type { StatsBook } from "../../features/ledger/book.ts";
import { addRequest, dayKey, UNDATED, type RequestRow } from "../../features/ledger/ledger.ts";

const field = (call: ReceiptCall, ...names: readonly string[]): number | null => {
  for (const name of names) {
    const value = call.counts.find((count) => count.field === name)?.value;
    if (value !== undefined && value !== null) return value;
  }
  return null;
};

/** One provider call as the ledger counts it: input includes cached input whatever the API's convention. */
export function rowOf(call: ReceiptCall, model: string | null): RequestRow {
  const cacheRead = field(call, "cacheReadInputTokens");
  // Messages-style APIs report cache reads and writes apart from the input they bill at full price.
  const apart = call.counts.some((count) => count.field === "cacheReadInputTokens");
  const plain = field(call, "inputTokens", "promptTokens");
  const input =
    apart && plain !== null
      ? plain +
        (cacheRead ?? 0) +
        (field(call, "cacheCreationInputTokens", "cacheWriteInputTokens") ?? 0)
      : plain;
  return {
    provider: call.provider,
    model: call.reviewer === undefined ? model : call.reviewer.model,
    input,
    output: field(call, "outputTokens", "completionTokens", "candidateTokens"),
    cached:
      cacheRead ?? field(call, "cachedInputTokens", "cachedPromptTokens", "cachedContentTokens"),
    cost: call.costUsd,
  };
}

/** What the speed, cache, error and trace tabs are fed from: one profile's rows of one store. */
export interface RollupSink {
  readonly store: RollupStore;
  readonly profile: string;
  readonly traceLimit: number;
  /** Prices of `model`; `null` without one. */
  readonly price: (model: string | null) => ModelPrice | null;
  /** What a cache read costs as a share (0 to 1) of the input price, for a model with no published cache-read price. */
  readonly cacheReadShare: number;
}

/** One dated call as the rollups keep it; `undefined` for a receipt with no finish time. */
export function callRecord(
  call: ReceiptCall,
  model: string | null,
  sessionId: string,
  utc: boolean,
  sink: Pick<RollupSink, "price" | "cacheReadShare">,
): CallRecord | undefined {
  if (call.finishedAt === null) return undefined;
  const row = rowOf(call, model);
  const price = sink.price(row.model);
  const timed = call.startedAt !== null;
  const streamed = timed && call.firstTokenAt !== null;
  return {
    key: `${sessionId}:${call.effectId}`,
    day: dayKey(call.finishedAt, utc),
    finishedAt: call.finishedAt,
    model: row.model,
    provider: call.provider,
    outcome: call.outcome ?? "unknown",
    durationMs: timed ? Math.max(0, call.finishedAt - (call.startedAt ?? 0)) : null,
    ttftMs: streamed ? Math.max(0, (call.firstTokenAt ?? 0) - (call.startedAt ?? 0)) : null,
    genMs: streamed ? Math.max(0, call.finishedAt - (call.firstTokenAt ?? 0)) : null,
    input: row.input,
    output: row.output,
    cached: row.cached,
    cost: row.cost,
    saved:
      price === null || row.cached === null
        ? null
        : (row.cached * (price.input - (price.cacheRead ?? price.input * sink.cacheReadShare))) /
          1_000_000,
  };
}

export interface SyncOptions {
  /** Where to also record each dated call for the speed, cache, error and trace tabs. */
  readonly rollups?: RollupSink;
  readonly source: StatsSource;
  readonly book: StatsBook;
  /** Receipts to read for requests older than anything read before. */
  readonly budget: number;
  /** The model behind requests read now; `null` for history. */
  readonly model: string | null;
  readonly utc: boolean;
  readonly signal?: AbortSignal;
}

export interface SyncResult {
  /** Receipts read. */
  readonly read: number;
  /** Older requests remain unread. */
  readonly more: boolean;
  /** The first session that could not be read, with the reason. */
  readonly failure: string | undefined;
}

interface Pass {
  readonly options: SyncOptions;
  left: number;
  read: number;
  more: boolean;
}

/**
 * Reads the requests of one session that the ledger has not counted, newest first. Requests newer
 * than anything read are always read (they are few); older ones only while the budget lasts. The
 * session's mark spans one unbroken range, so nothing is counted twice.
 */
async function syncSession(pass: Pass, session: StatsSession): Promise<void> {
  const { source, book, model, utc, signal } = pass.options;
  const { ledger } = book;
  const before = ledger.sessions[session.id];
  // The range read before this pass, and the range read by the end of it.
  const oldHigh = before === undefined ? undefined : BigInt(before.high);
  const oldLow = before === undefined ? undefined : BigInt(before.low);
  let high = oldHigh;
  let low = oldLow;
  let cursor: string | undefined;
  do {
    if (signal?.aborted === true) return;
    const page = await source.requests(session, cursor);
    for (const request of page.requests) {
      const seq = BigInt(request.sequence);
      if (oldHigh !== undefined && oldLow !== undefined && seq <= oldHigh && seq >= oldLow) {
        // Inside what was read: an ended session has nothing older, an unfinished one resumes below.
        if (before?.end === true) return;
        continue;
      }
      // Only a finished request has receipts to count; a running one is read once it ends.
      if (request.state !== "completed" && request.state !== "terminal") continue;
      // Newer than the old range: few, always read. Anything else is history and costs budget.
      const history = oldHigh === undefined || (oldLow !== undefined && seq < oldLow);
      if (history && pass.left <= 0) {
        pass.more = true;
        return;
      }
      if (history) pass.left -= 1;
      const receipt = await source.receipt(session, request.submissionId);
      pass.read += 1;
      for (const call of receipt.calls) {
        // A receipt saved before the runtime recorded finish times has no date to give.
        const day = call.finishedAt === null ? UNDATED : dayKey(call.finishedAt, utc);
        addRequest(ledger, day, session.id, rowOf(call, model));
        const record = pass.options.rollups
          ? callRecord(call, model, session.id, utc, pass.options.rollups)
          : undefined;
        if (record !== undefined && pass.options.rollups !== undefined)
          pass.options.rollups.store.record(
            pass.options.rollups.profile,
            record,
            pass.options.rollups.traceLimit,
          );
      }
      high = high === undefined || seq > high ? seq : high;
      low = low === undefined || seq < low ? seq : low;
      ledger.sessions[session.id] = {
        high: String(high),
        low: String(low),
        end: before?.end ?? false,
      };
      book.commit();
    }
    cursor = page.cursor;
  } while (cursor !== undefined);
  const mark = ledger.sessions[session.id];
  if (mark !== undefined) {
    mark.end = true;
    book.commit();
  }
}

/** Reads the open session's requests that are new since the last read. */
export async function syncActive(options: SyncOptions): Promise<SyncResult> {
  const session = options.source.active();
  const pass: Pass = { options, left: options.budget, read: 0, more: false };
  if (session === undefined) return { read: 0, more: false, failure: undefined };
  let failure: string | undefined;
  try {
    await syncSession(pass, session);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  return { read: pass.read, more: pass.more, failure };
}

/** Reads history session by session, newest session first, until the budget is spent. */
export async function syncAll(options: SyncOptions): Promise<SyncResult> {
  const pass: Pass = { options, left: options.budget, read: 0, more: false };
  const { ledger } = options.book;
  let failure: string | undefined;
  let cursor: string | undefined;
  do {
    if (options.signal?.aborted === true) break;
    const page = await options.source.sessions(cursor);
    for (const session of page.sessions) {
      const mark = ledger.sessions[session.id];
      // A finished session whose latest request is already counted needs no read at all.
      if (mark?.end === true && BigInt(session.sequence) <= BigInt(mark.high)) continue;
      if (pass.left <= 0) {
        pass.more = true;
        break;
      }
      try {
        await syncSession(pass, session);
      } catch (error) {
        failure ??= error instanceof Error ? error.message : String(error);
      }
    }
    cursor = pass.more ? undefined : page.cursor;
  } while (cursor !== undefined);
  return { read: pass.read, more: pass.more, failure };
}
