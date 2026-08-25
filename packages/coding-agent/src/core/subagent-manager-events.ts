import type { SubagentAgentRecord, SubagentStatus } from "./subagent-facade.ts";
import type { HandoffV1 } from "./subagent-handoff.ts";
import { isActiveAgent } from "./subagent-manager-types.ts";
import { TAIL_BULLET } from "./subagent-stream.ts";
import {
  createSubagentEventBuffer,
  type SubagentEvent,
  type SubagentEventBuffer,
  type SubagentEventDeliveryError,
  type SubagentEventEnvelope,
  type SubagentEventStream,
  type SubagentEventSubscribeOptions,
  type SubagentEventSubscription,
} from "./subagent-events.ts";

export type {
  SubagentEvent,
  SubagentEventBuffer,
  SubagentEventDeliveryError,
  SubagentEventEnvelope,
  SubagentEventStream,
  SubagentEventSubscribeOptions,
  SubagentEventSubscription,
} from "./subagent-events.ts";

const SUMMARY_MAX = 48;

export function summaryLine(text: string): string {
  const flat = (text.split("\n", 1)[0] ?? "").replace(/\s+/g, " ").trim();
  return flat.length > SUMMARY_MAX ? `${flat.slice(0, SUMMARY_MAX - 1)}…` : flat;
}

/** Owns the bounded event stream for each subagent run. */
export class SubagentManagerEvents {
  private readonly buffers = new Map<string, SubagentEventBuffer>();
  private readonly streams = new Map<string, SubagentEventStream>();
  private readonly onDeliveryError: ((failure: SubagentEventDeliveryError) => void) | undefined;

  constructor(onDeliveryError?: (failure: SubagentEventDeliveryError) => void) {
    this.onDeliveryError = onDeliveryError;
  }

  private streamFor(buffer: SubagentEventBuffer): SubagentEventStream {
    return {
      runId: buffer.runId,
      get cursor() {
        return buffer.cursor;
      },
      snapshot: () => buffer.snapshot(),
      replay: (after) => buffer.replay(after),
      subscribe: (handler, options) => buffer.subscribe(handler, options),
    };
  }

  protected startEvents(
    record: Pick<SubagentAgentRecord, "id" | "name" | "task" | "status">,
  ): void {
    const buffer = createSubagentEventBuffer({
      runId: record.id,
      ...(this.onDeliveryError === undefined ? {} : { onDeliveryError: this.onDeliveryError }),
    });
    this.buffers.set(record.id, buffer);
    this.streams.set(record.id, this.streamFor(buffer));
    this.publish(record.id, { type: "started", name: record.name, task: record.task });
    this.publish(record.id, { type: "status-changed", status: record.status });
  }

  protected statusChanged(id: string, status: SubagentStatus, previous?: SubagentStatus): void {
    this.publish(id, {
      type: "status-changed",
      status,
      ...(previous === undefined ? {} : { previous }),
    });
  }

  protected inputRequired(
    id: string,
    request: { id: string; kind: "permission" | "confirm" | "question"; prompt: string },
  ): void {
    this.publish(id, { type: "input-required", request });
  }

  protected progressEvent(id: string, summary: string, text?: string): void {
    this.publish(id, { type: "progress", summary, ...(text === undefined ? {} : { text }) });
  }

  protected transitionStatus(
    record: SubagentAgentRecord | undefined,
    status: SubagentStatus,
    onChange: () => void,
  ): void {
    if (record === undefined || !isActiveAgent(record) || record.status === status) return;
    const previous = record.status;
    record.status = status;
    this.statusChanged(record.id, status, previous);
    onChange();
  }

  protected appendActivity(
    record: SubagentAgentRecord | undefined,
    lines: readonly string[],
    tailMax: number,
    summarizeLine: (text: string) => string,
    now: () => number,
  ): void {
    if (record === undefined || !isActiveAgent(record)) return;
    record.lastBeatAt = now();
    const calls = lines.filter((line) => line.startsWith(TAIL_BULLET)).length;
    if (calls > 0) record.toolCalls = (record.toolCalls ?? 0) + calls;
    record.tail ??= [];
    for (const line of lines) {
      record.tail.push(line);
      if (record.tail.length > tailMax) record.tail.splice(0, record.tail.length - tailMax);
      const next = summarizeLine(line);
      if (next !== "") {
        record.summary = next;
        this.progressEvent(record.id, next, next);
      }
    }
  }

  protected finishEvents(
    id: string,
    status: "done" | "failed" | "canceled",
    previous: SubagentStatus,
    result?: string,
    handoff?: HandoffV1,
  ): void {
    this.statusChanged(id, status, previous);
    if (handoff !== undefined) {
      for (const [index, artifact] of handoff.artifacts.entries()) {
        this.publish(id, {
          type: "artifact",
          artifact: { id: `${id}-artifact-${index + 1}`, artifact },
        });
      }
    }
    this.publish(id, {
      type: "finished",
      status,
      ...(result === undefined ? {} : { result }),
      ...(handoff === undefined ? {} : { handoff }),
    });
  }

  events(id: string): SubagentEventStream | undefined {
    return this.streams.get(id);
  }

  subscribe(
    id: string,
    handler: (event: SubagentEventEnvelope) => void,
    options?: SubagentEventSubscribeOptions,
  ): SubagentEventSubscription | undefined {
    return this.buffers.get(id)?.subscribe(handler, options);
  }

  private publish(id: string, event: SubagentEvent): void {
    this.buffers.get(id)?.publish(event);
  }
}
