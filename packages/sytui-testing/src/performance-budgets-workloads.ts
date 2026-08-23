import {
  InputParser,
  SerializedWriter,
  type InputParserFeedResult,
  type WriterSink,
} from "@sytui/host-node";
import { createRetainedHost } from "@sytui/core";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

import { type NamedPerformanceExecution, type PerformanceClock } from "./performance-budgets.ts";

const PARSER_FLOOD_BYTES = 16_384;
const PARSER_FEED_BYTES = 1_024;
const WRITER_BYTES = 1_024;
const IDLE_TICKS_PER_INTERVAL = 8;
const PARTIAL_WRITE_BYTES = 17;
const SECOND_WRITER_TRANSACTION_BYTES = 128;

const IDLE_SCENE: SceneSnapshot = Object.freeze({
  baseRevision: null,
  nodes: Object.freeze([
    Object.freeze({
      bindings: Object.freeze([]),
      children: Object.freeze([]),
      id: "1",
      kind: "Text",
      portalTarget: null,
      props: Object.freeze({ kind: "text", selectable: false, text: "idle probe" }),
      semantics: null,
      style: Object.freeze({
        interaction: Object.freeze({ disabled: false, focusable: false, pointerEvents: "auto" }),
        layout: Object.freeze({
          direction: "column",
          gap: 0,
          height: Object.freeze({ kind: "auto" }),
          overflow: "visible",
          padding: 0,
          width: Object.freeze({ kind: "auto" }),
        }),
        paint: Object.freeze({
          background: "default",
          emphasis: Object.freeze([]),
          foreground: "default",
        }),
      }),
    }),
  ]),
  revision: "1",
  roots: Object.freeze([{ nodeId: "1", surfaceId: "1" }]),
  sessionGeneration: "1",
  spec: Object.freeze({ contractId: "sytui.core", revision: SYTUI_CORE_REVISION }),
  surfaces: Object.freeze([
    Object.freeze({
      columns: 20,
      id: "1",
      kind: "fullscreen",
      ownership: "entire-viewport",
      rows: 4,
    }),
  ]),
});

export function runIdle(nowMicros: PerformanceClock): NamedPerformanceExecution {
  const scheduler = createRetainedHost(1n, { viewport: { columns: 20, rows: 4 } });
  const opened = scheduler.open();
  if (!opened.ok) throw new Error(`idle scheduler open returned ${opened.error.code}`);
  const admission = scheduler.admitScene(IDLE_SCENE);
  if (!admission.ok) throw new Error(`idle scheduler admission returned ${admission.error.code}`);
  const committed = scheduler.reduceNext();
  if (!committed.ok) throw new Error(`idle scheduler commit returned ${committed.error.code}`);
  const build = scheduler.beginFrameBuild();
  if (!build.ok) throw new Error(`idle scheduler build returned ${build.error.code}`);
  const completed = scheduler.completeFrameBuild(build.value.build.buildId);
  if (!completed.ok) throw new Error(`idle scheduler completion returned ${completed.error.code}`);
  if (completed.value.scheduler.lastCompletedBuildId === null) {
    throw new Error("idle scheduler baseline frame did not complete");
  }
  const idleEpoch = scheduler.state.invalidationEpoch;
  const idleBuildId = scheduler.state.scheduler.lastCompletedBuildId;
  const started = nowMicros();
  let idleTicks = 0;
  let idleFrames = 0;
  while (idleTicks < IDLE_TICKS_PER_INTERVAL) {
    const before = scheduler.state.scheduler;
    const settled = scheduler.reduceNext();
    if (!settled.ok) throw new Error(`idle scheduler reduce returned ${settled.error.code}`);
    const after = settled.value.state.scheduler;
    if (
      before.lastCompletedBuildId !== after.lastCompletedBuildId &&
      after.lastCompletedBuildId !== null
    ) {
      idleFrames += 1;
    }
    idleTicks += 1;
  }
  const disposed = scheduler.dispose();
  if (!disposed.ok) throw new Error(`idle scheduler dispose returned ${disposed.error.code}`);
  const finished = nowMicros();
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) {
    throw new Error("idle scheduler returned a non-monotonic measurement interval");
  }
  const sceneBytes = new TextEncoder().encode(admission.value.scene.canonicalJson).byteLength;
  const finalEpoch = scheduler.state.invalidationEpoch;
  const finalBuildId = scheduler.state.scheduler.lastCompletedBuildId;
  return {
    correctness: {
      buildId: idleBuildId,
      baselineFrame: true,
      idleFrames,
      invalidation: idleEpoch !== finalEpoch,
      invalidationEpoch: finalEpoch,
      finalBuildId,
    },
    metrics: { bytes: sceneBytes, idleFrames, operations: idleTicks },
    variant: "retained-scheduler-idle-window",
  };
}

export function runParserFlood(): NamedPerformanceExecution {
  const parser = new InputParser({
    limits: {
      maxCsiBytes: 64,
      maxEventsPerFeed: 64,
      maxInputBytes: PARSER_FEED_BYTES,
      maxSequenceBytes: 128,
    },
  });
  const source = Uint8Array.from({ length: PARSER_FLOOD_BYTES }, (_, index) =>
    index % 7 === 0 ? 0xff : index % 11 === 0 ? 0x1b : 0x61,
  );
  const pending: PendingParserChunk[] = [{ bytes: source, continuation: null }];
  let acceptedBytes = 0;
  let eventCount = 0;
  let errorCount = 0;
  let parserChunks = 0;
  let queuePeak = pending.length;
  let timestamp = 0;
  while (pending.length > 0) {
    const pendingChunk = pending.shift();
    if (pendingChunk === undefined) continue;
    if (pendingChunk.bytes.byteLength === 0) {
      if (pendingChunk.continuation !== null) {
        const next = pendingChunk.continuation.next();
        pending.unshift({ bytes: next.bytes, continuation: next.continuation });
      }
      continue;
    }
    timestamp += 1;
    const result = parser.feed(pendingChunk.bytes, { atMs: timestamp });
    parserChunks += 1;
    acceptedBytes += result.acceptedByteOffset;
    eventCount += result.length;
    errorCount += result.filter((event) => event.type === "error").length;
    if (pendingChunk.continuation !== null) {
      const next = pendingChunk.continuation.next();
      pending.unshift({ bytes: next.bytes, continuation: next.continuation });
    }
    if (result.remainder.byteLength > 0 || result.remainderContinuation !== null) {
      pending.unshift({
        bytes: result.remainder,
        continuation: result.remainderContinuation,
      });
    }
    queuePeak = Math.max(queuePeak, pending.length);
    if (parserChunks > PARSER_FLOOD_BYTES) {
      throw new Error("parser flood did not drain its bounded remainder");
    }
  }
  const snapshot = parser.snapshot;
  return {
    correctness: {
      acceptedBytes,
      eventCount,
      errorCount,
      parserState: snapshot.state,
      quarantinedBytes: snapshot.quarantinedBytes,
    },
    metrics: {
      acceptedBytes,
      bytes: source.byteLength,
      errors: errorCount,
      events: eventCount,
      operations: parserChunks,
      parserChunks,
      queuePeak,
      remainderBytes: 0,
    },
    variant: "bounded-input-parser-flood-replay",
  };
}

interface PendingParserChunk {
  readonly bytes: Uint8Array;
  readonly continuation: InputParserFeedResult["remainderContinuation"];
}

export async function runPartialWriter(): Promise<NamedPerformanceExecution> {
  const calls: number[] = [];
  let writes = 0;
  let firstWriteStarted: (() => void) | undefined;
  let releaseFirstWrite: (() => void) | undefined;
  const firstWriteEntered = new Promise<void>((resolve) => {
    firstWriteStarted = resolve;
  });
  const firstWriteRelease = new Promise<void>((resolve) => {
    releaseFirstWrite = resolve;
  });
  const sink: WriterSink = {
    write(bytes, offset) {
      calls.push(offset);
      writes += 1;
      const remaining = bytes.byteLength - offset;
      if (writes === 1) {
        firstWriteStarted?.();
        return firstWriteRelease.then(() => ({
          acceptedBytes: Math.min(PARTIAL_WRITE_BYTES, remaining),
          status: "accepted" as const,
        }));
      }
      return {
        acceptedBytes: remaining,
        status: "accepted",
      };
    },
  };
  const writer = new SerializedWriter(sink, {
    maxTransactionBytes: 2_048,
    maxQueuedBytes: 4_096,
    maxQueuedTransactions: 4,
  });
  const bytes = Uint8Array.from({ length: WRITER_BYTES }, (_, index) => index % 251);
  const transactions = [
    { bytes, transactionId: "partial-1" },
    { bytes: bytes.slice(0, SECOND_WRITER_TRANSACTION_BYTES), transactionId: "partial-2" },
  ] as const;
  const queueSnapshots: number[] = [];
  let queuePeak = 0;
  const sampleQueue = (): void => {
    const snapshot = writer.snapshot;
    queueSnapshots.push(snapshot.queuedTransactions);
    queuePeak = Math.max(queuePeak, snapshot.queuedTransactions);
  };
  sampleQueue();
  const first = writer.submit(transactions[0]);
  await firstWriteEntered;
  sampleQueue();
  const second = writer.submit(transactions[1]);
  sampleQueue();
  releaseFirstWrite?.();
  const receipts = await Promise.all([first, second]);
  sampleQueue();
  const snapshot = await writer.flush();
  sampleQueue();
  await writer.close();
  sampleQueue();
  if (receipts.some((receipt) => receipt.outcome !== "completed")) {
    throw new Error("partial writer did not complete both transactions");
  }
  const expectedBytes = transactions.reduce(
    (total, transaction) => total + transaction.bytes.length,
    0,
  );
  const acceptedBytes = receipts.reduce((total, receipt) => total + receipt.acceptedByteOffset, 0);
  if (acceptedBytes !== expectedBytes) {
    throw new Error("partial writer completed with an incomplete byte receipt");
  }
  return {
    correctness: {
      acceptedOffsets: receipts.map((receipt) => receipt.acceptedByteOffset),
      calls,
      finalState: snapshot.state,
      outcomes: receipts.map((receipt) => receipt.outcome),
      queueSnapshots,
    },
    metrics: {
      acceptedBytes,
      bytes: expectedBytes,
      operations: transactions.length,
      queuePeak,
      writerCalls: writes,
    },
    variant: "serialized-writer-short-write-queue",
  };
}
