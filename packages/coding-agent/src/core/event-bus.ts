import { RuntimeLog } from "./runtime-log.ts";

export type EventCursor = number;

export interface EventBusEvent {
  readonly channel: string;
  readonly cursor: EventCursor;
  readonly data: unknown;
}

export interface EventBusSubscribeOptions {
  /** Replay events after this cursor before following live events. Omit for live-only delivery. */
  readonly after?: EventCursor;
}

export type EventBusSyncResult =
  | Readonly<{
      status: "synced";
      cursor: EventCursor;
    }>
  | Readonly<{
      status: "replay-unavailable";
      cursor: EventCursor;
      requestedAfter: EventCursor;
      availableAfter: EventCursor;
    }>;

export interface EventBusSubscription {
  /** Resolves after replay through the captured cursor has been delivered. */
  readonly synced: Promise<EventBusSyncResult>;
  unsubscribe(): void;
}

export interface EventBus {
  emit(channel: string, data: unknown): void;
  on(channel: string, handler: (data: unknown) => void | Promise<void>): () => void;
}

export interface CursorEventBus extends EventBus {
  readonly cursor: EventCursor;
  subscribe(
    channel: string,
    handler: (event: EventBusEvent) => void | Promise<void>,
    options?: EventBusSubscribeOptions,
  ): EventBusSubscription;
  /** Waits for handlers already scheduled through the returned cursor. */
  synchronize(): Promise<EventCursor>;
}

export interface EventBusController extends CursorEventBus {
  clear(): void;
}

export interface EventBusOptions {
  readonly replayCapacity?: number;
  readonly runtimeLog?: RuntimeLog;
}

interface LiveHandlerRegistration {
  readonly handler: (data: unknown) => void | Promise<void>;
}

interface CursorSubscriptionState {
  active: boolean;
  tail: Promise<void>;
  readonly channel: string;
  readonly handler: (event: EventBusEvent) => void | Promise<void>;
}

const DEFAULT_REPLAY_CAPACITY = 256;

function validateReplayCapacity(capacity: number): void {
  if (!Number.isSafeInteger(capacity) || capacity < 0) {
    throw new RangeError("event bus replay capacity must be a non-negative safe integer");
  }
}

function validateCursor(cursor: number, current: number): void {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > current) {
    throw new RangeError(`event bus cursor must be a safe integer between 0 and ${current}`);
  }
}

function nextMicrotask(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(resolve));
}

export function createEventBus(options: EventBusOptions = {}): EventBusController {
  const replayCapacity = options.replayCapacity ?? DEFAULT_REPLAY_CAPACITY;
  validateReplayCapacity(replayCapacity);

  const runtimeLog = options.runtimeLog ?? new RuntimeLog();
  const liveHandlers = new Map<string, Set<LiveHandlerRegistration>>();
  const cursorSubscriptions = new Set<CursorSubscriptionState>();
  const pendingHandlers = new Set<Promise<void>>();
  const history: EventBusEvent[] = [];
  const droppedThroughByChannel = new Map<string, EventCursor>();
  let cursor: EventCursor = 0;

  const reportError = (channel: string, error: unknown): void => {
    runtimeLog.recordError("event bus", error, "error", `handler failed (${channel})`);
  };

  const track = (task: Promise<void>): void => {
    pendingHandlers.add(task);
    void task.then(
      () => pendingHandlers.delete(task),
      () => pendingHandlers.delete(task),
    );
  };

  const deliverCursorEvent = async (
    subscription: CursorSubscriptionState,
    event: EventBusEvent,
  ): Promise<void> => {
    if (!subscription.active) return;
    try {
      await subscription.handler(event);
    } catch (error: unknown) {
      reportError(subscription.channel, error);
    }
  };

  const enqueue = (subscription: CursorSubscriptionState, event: EventBusEvent): void => {
    subscription.tail = subscription.tail.then(() => deliverCursorEvent(subscription, event));
  };

  const invokeLiveHandler = (
    channel: string,
    registration: LiveHandlerRegistration,
    data: unknown,
  ): void => {
    try {
      const result = registration.handler(data);
      if (result !== undefined) {
        track(result.catch((error: unknown) => reportError(channel, error)));
      }
    } catch (error: unknown) {
      reportError(channel, error);
    }
  };

  return {
    get cursor() {
      return cursor;
    },
    emit: (channel, data) => {
      const nextCursor = cursor + 1;
      if (!Number.isSafeInteger(nextCursor)) {
        throw new RangeError("event bus cursor exhausted the safe integer range");
      }
      cursor = nextCursor;

      const event = Object.freeze({ channel, cursor, data });
      history.push(event);
      if (history.length > replayCapacity) {
        const dropped = history.shift();
        if (dropped !== undefined) {
          droppedThroughByChannel.set(dropped.channel, dropped.cursor);
        }
      }

      for (const subscription of cursorSubscriptions) {
        if (subscription.channel === channel) enqueue(subscription, event);
      }
      for (const registration of Array.from(liveHandlers.get(channel) ?? [])) {
        invokeLiveHandler(channel, registration, data);
      }
    },
    on: (channel, handler) => {
      const registration = { handler };
      const handlers = liveHandlers.get(channel) ?? new Set<LiveHandlerRegistration>();
      handlers.add(registration);
      liveHandlers.set(channel, handlers);
      return () => {
        handlers.delete(registration);
        if (handlers.size === 0) liveHandlers.delete(channel);
      };
    },
    subscribe: (channel, handler, subscribeOptions = {}) => {
      const watermark = cursor;
      const after = subscribeOptions.after;
      if (after !== undefined) validateCursor(after, watermark);

      const availableAfter = droppedThroughByChannel.get(channel) ?? 0;
      if (after !== undefined && after < availableAfter) {
        return {
          synced: Promise.resolve(
            Object.freeze({
              status: "replay-unavailable",
              cursor: watermark,
              requestedAfter: after,
              availableAfter,
            }),
          ),
          unsubscribe: () => {},
        };
      }

      const subscription: CursorSubscriptionState = {
        active: true,
        tail: Promise.resolve(),
        channel,
        handler,
      };
      cursorSubscriptions.add(subscription);
      if (after !== undefined) {
        for (const event of history) {
          if (event.channel === channel && event.cursor > after && event.cursor <= watermark) {
            enqueue(subscription, event);
          }
        }
      }

      const replayTail = subscription.tail;
      const synced = replayTail.then(() => Object.freeze({ status: "synced", cursor: watermark }));
      // Let an awaiting consumer observe the replay marker before queued live delivery resumes.
      subscription.tail = synced.then(() => nextMicrotask());
      return {
        synced,
        unsubscribe: () => {
          subscription.active = false;
          cursorSubscriptions.delete(subscription);
        },
      };
    },
    synchronize: async () => {
      const watermark = cursor;
      await Promise.all([
        ...pendingHandlers,
        ...[...cursorSubscriptions].map((subscription) => subscription.tail),
      ]);
      return watermark;
    },
    clear: () => {
      liveHandlers.clear();
      for (const subscription of cursorSubscriptions) subscription.active = false;
      cursorSubscriptions.clear();
    },
  };
}
