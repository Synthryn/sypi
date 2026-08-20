import type { ReadonlyHandoffArtifact, ReadonlyHandoffV1 } from "./subagent-handoff.ts";
import type { SubagentStatus } from "./subagent-facade.ts";

/** Recursively immutable view used at public event boundaries. */
export type SubagentDeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer Item)[]
    ? readonly SubagentDeepReadonly<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: SubagentDeepReadonly<T[Key]> }
      : T;

/** Status values a subagent may report while a run is active or settling. */
export type SubagentRunStatus = SubagentStatus;

/** A stable artifact published before or with a subagent handoff. */
export interface SubagentEventArtifact {
  readonly id: string;
  readonly artifact: ReadonlyHandoffArtifact;
}

/** A parent/owner request that temporarily pauses a child run. */
export interface SubagentInputRequest {
  readonly id: string;
  readonly kind: "permission" | "confirm" | "question";
  readonly prompt: string;
  readonly detail?: string;
}

/** SyPi-native lifecycle events for one subagent run. */
export type SubagentEvent =
  | Readonly<{
      readonly type: "started";
      readonly name: string;
      readonly task: string;
    }>
  | Readonly<{
      readonly type: "progress";
      readonly summary: string;
      readonly text?: string;
    }>
  | Readonly<{
      readonly type: "status-changed";
      readonly status: SubagentRunStatus;
      readonly previous?: SubagentRunStatus;
    }>
  | Readonly<{
      readonly type: "input-required";
      readonly request: SubagentInputRequest;
    }>
  | Readonly<{
      readonly type: "artifact";
      readonly artifact: SubagentEventArtifact;
    }>
  | Readonly<{
      readonly type: "finished";
      readonly status: "done" | "failed" | "canceled";
      readonly result?: string;
      readonly handoff?: ReadonlyHandoffV1;
    }>;

export type SubagentEventCursor = number;

/** An immutable, sequenced event envelope delivered to subscribers. */
export interface SubagentEventEnvelope<TEvent extends object = SubagentEvent> {
  readonly runId: string;
  readonly sequence: SubagentEventCursor;
  readonly event: SubagentDeepReadonly<TEvent>;
}

export interface SubagentEventBufferOptions<TEvent extends object = SubagentEvent> {
  /** Stable id of the run represented by this buffer. */
  readonly runId: string;
  /** Maximum number of events retained for replay. Defaults to 256. */
  readonly replayCapacity?: number;
  /** Reports a subscriber failure without interrupting event delivery. */
  readonly onDeliveryError?: (failure: SubagentEventDeliveryError<TEvent>) => void;
}

/** A subscriber failure observed while delivering one sequenced event. */
export interface SubagentEventDeliveryError<TEvent extends object = SubagentEvent> {
  readonly runId: string;
  readonly sequence: SubagentEventCursor;
  readonly event: SubagentDeepReadonly<TEvent>;
  readonly phase: "replay" | "live";
  readonly error: unknown;
}

export interface SubagentEventSubscribeOptions {
  /** Replay events strictly after this sequence before receiving live events. */
  readonly after?: SubagentEventCursor;
}

export type SubagentEventReplay<TEvent extends object = SubagentEvent> =
  | Readonly<{
      readonly status: "synced";
      readonly cursor: SubagentEventCursor;
      readonly availableAfter: SubagentEventCursor;
      readonly events: readonly SubagentEventEnvelope<TEvent>[];
    }>
  | Readonly<{
      readonly status: "replay-unavailable";
      readonly cursor: SubagentEventCursor;
      readonly requestedAfter: SubagentEventCursor;
      readonly availableAfter: SubagentEventCursor;
      readonly events: readonly [];
    }>;

export interface SubagentEventSubscription<TEvent extends object = SubagentEvent> {
  /** Replay status captured when this subscription was created. */
  readonly replay: SubagentEventReplay<TEvent>;
  unsubscribe(): void;
}

/** Read-only view of a subagent's sequenced lifecycle event stream. */
export interface SubagentEventStream<TEvent extends object = SubagentEvent> {
  readonly runId: string;
  /** Sequence of the most recently published event, or zero before publishing. */
  readonly cursor: SubagentEventCursor;
  /** Returns a frozen copy of the events currently retained by the buffer. */
  snapshot(): readonly SubagentEventEnvelope<TEvent>[];
  /** Returns retained events after a cursor, reporting when the cursor fell out of bounds. */
  replay(after?: SubagentEventCursor): SubagentEventReplay<TEvent>;
  subscribe(
    handler: (event: SubagentEventEnvelope<TEvent>) => void,
    options?: SubagentEventSubscribeOptions,
  ): SubagentEventSubscription<TEvent>;
}

/** Writable event buffer used by a manager or direct buffer caller. */
export interface SubagentEventBuffer<
  TEvent extends object = SubagentEvent,
> extends SubagentEventStream<TEvent> {
  publish(event: TEvent): SubagentEventEnvelope<TEvent>;
}

const DEFAULT_REPLAY_CAPACITY = 256;

function validateReplayCapacity(capacity: number): void {
  if (!Number.isSafeInteger(capacity) || capacity < 0) {
    throw new RangeError("subagent event replay capacity must be a non-negative safe integer");
  }
}

function validateCursor(cursor: number, current: number): void {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > current) {
    throw new RangeError(`subagent event cursor must be a safe integer between 0 and ${current}`);
  }
}

function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) deepFreeze(Reflect.get(value, key), seen);
  return Object.freeze(value);
}

function cloneAndFreeze<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

/** Create a bounded, in-memory event log for one subagent run. */
export function createSubagentEventBuffer<TEvent extends object = SubagentEvent>(
  options: SubagentEventBufferOptions<TEvent>,
): SubagentEventBuffer<TEvent> {
  if (options.runId.trim() === "") throw new Error("subagent event run id is required");
  const replayCapacity = options.replayCapacity ?? DEFAULT_REPLAY_CAPACITY;
  validateReplayCapacity(replayCapacity);

  const history: SubagentEventEnvelope<TEvent>[] = [];
  interface PendingDelivery {
    readonly envelope: SubagentEventEnvelope<TEvent>;
    readonly phase: "replay" | "live";
  }
  interface Subscriber {
    readonly handler: (event: SubagentEventEnvelope<TEvent>) => void;
    active: boolean;
    delivering: boolean;
    readonly pending: PendingDelivery[];
  }
  const subscribers = new Set<Subscriber>();
  let cursor: SubagentEventCursor = 0;

  const reportDeliveryError = (delivery: PendingDelivery, error: unknown): void => {
    const callback = options.onDeliveryError;
    if (callback === undefined) return;
    try {
      callback({
        runId: delivery.envelope.runId,
        sequence: delivery.envelope.sequence,
        event: delivery.envelope.event,
        phase: delivery.phase,
        error,
      });
    } catch {
      // A failure reporter is observational and must not become another
      // delivery failure that interrupts the lifecycle publisher.
    }
  };

  const deliver = (subscriber: Subscriber): void => {
    if (!subscriber.active || subscriber.delivering) return;
    subscriber.delivering = true;
    try {
      while (subscriber.active) {
        const delivery = subscriber.pending.shift();
        if (delivery === undefined) return;
        try {
          subscriber.handler(delivery.envelope);
        } catch (error: unknown) {
          reportDeliveryError(delivery, error);
        }
      }
    } finally {
      subscriber.delivering = false;
    }
  };

  const dispatch = (envelope: SubagentEventEnvelope<TEvent>, phase: "replay" | "live"): void => {
    const recipients = Array.from(subscribers);
    for (const subscriber of recipients) {
      if (subscriber.active) subscriber.pending.push({ envelope, phase });
    }
    for (const subscriber of recipients) deliver(subscriber);
  };

  const availableAfter = (): SubagentEventCursor => {
    const first = history[0];
    return first === undefined ? cursor : first.sequence - 1;
  };

  const replay = (after?: SubagentEventCursor): SubagentEventReplay<TEvent> => {
    if (after !== undefined) validateCursor(after, cursor);
    const watermark = cursor;
    const retainedAfter = availableAfter();
    if (after !== undefined && after < retainedAfter) {
      return Object.freeze({
        status: "replay-unavailable",
        cursor: watermark,
        requestedAfter: after,
        availableAfter: retainedAfter,
        events: Object.freeze([]) as readonly [],
      });
    }
    const events = history.filter(
      (entry) => after === undefined || (entry.sequence > after && entry.sequence <= watermark),
    );
    return Object.freeze({
      status: "synced",
      cursor: watermark,
      availableAfter: retainedAfter,
      events: Object.freeze([...events]),
    });
  };

  return {
    runId: options.runId,
    get cursor() {
      return cursor;
    },
    publish: (event) => {
      const next = cursor + 1;
      if (!Number.isSafeInteger(next)) {
        throw new RangeError("subagent event cursor exhausted the safe integer range");
      }
      cursor = next;
      const envelope = cloneAndFreeze({
        runId: options.runId,
        sequence: cursor,
        event,
      }) as SubagentEventEnvelope<TEvent>;
      if (replayCapacity > 0) {
        history.push(envelope);
        if (history.length > replayCapacity) history.shift();
      }
      dispatch(envelope, "live");
      return envelope;
    },
    snapshot: () => Object.freeze([...history]),
    replay,
    subscribe: (handler, subscribeOptions = {}) => {
      const replayResult =
        subscribeOptions.after === undefined
          ? Object.freeze({
              status: "synced" as const,
              cursor,
              availableAfter: availableAfter(),
              events: Object.freeze([]) as readonly SubagentEventEnvelope<TEvent>[],
            })
          : replay(subscribeOptions.after);
      const subscriber: Subscriber = {
        handler,
        active: true,
        delivering: false,
        pending: [],
      };
      subscribers.add(subscriber);
      if (replayResult.status === "synced" && subscribeOptions.after !== undefined) {
        // Register before replay so synchronous publications from a replay
        // callback cannot be missed. The pending queue keeps those live events
        // behind the captured replay in sequence order.
        subscriber.pending.push(
          ...replayResult.events.map((envelope) => ({ envelope, phase: "replay" as const })),
        );
        deliver(subscriber);
      }
      let active = true;
      return {
        replay: replayResult,
        unsubscribe: () => {
          if (!active) return;
          active = false;
          subscriber.active = false;
          subscriber.pending.length = 0;
          subscribers.delete(subscriber);
        },
      };
    },
  };
}
