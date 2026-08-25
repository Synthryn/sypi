import { stripAnsi } from "../utils/ansi.ts";

export type RuntimeLogLevel = "debug" | "info" | "warning" | "error";

interface RuntimeLogEntryFields {
  readonly sequence: number;
  readonly timestamp: number;
  readonly source: string;
  readonly message: string;
  readonly detail?: string;
}

export type RuntimeLogEntry = {
  readonly [Level in RuntimeLogLevel]: Readonly<RuntimeLogEntryFields & { readonly level: Level }>;
}[RuntimeLogLevel];

interface RuntimeLogInputFields {
  readonly source: string;
  readonly message: string;
  readonly detail?: string;
}

export type RuntimeLogInput = {
  readonly [Level in RuntimeLogLevel]: Readonly<RuntimeLogInputFields & { readonly level: Level }>;
}[RuntimeLogLevel];

export type RuntimeLogSubscriber = (entry: RuntimeLogEntry) => void;

export type RuntimeLogSubscriberErrorHandler = (error: unknown, entry: RuntimeLogEntry) => void;

export interface RuntimeLogOptions {
  readonly capacity?: number;
  readonly now?: () => number;
  readonly onEntry?: RuntimeLogSubscriber;
  readonly onSubscriberError?: RuntimeLogSubscriberErrorHandler;
}

const DEFAULT_CAPACITY = 200;
const DISPLAY_WHITESPACE = /\s+/g;
const DISPLAY_CONTROLS = /[\p{Cc}\p{Cf}]/gu;

function normalizeDisplayText(value: string): string {
  return stripAnsi(value).replace(DISPLAY_CONTROLS, " ").trim().replace(DISPLAY_WHITESPACE, " ");
}

function normalizeDetail(value: string): string {
  return stripAnsi(value)
    .replace(/\r\n?/gu, "\n")
    .replace(DISPLAY_CONTROLS, (character) =>
      character === "\n" || character === "\t" ? character : " ",
    );
}

function stringifyUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return String(value);
  } catch (conversionError: unknown) {
    return conversionError instanceof Error
      ? `<unprintable thrown value: ${conversionError.message}>`
      : "<unprintable thrown value>";
  }
}

function errorHeader(error: Error): string {
  const name = error.name === "" ? "Error" : error.name;
  return error.message === "" ? name : `${name}: ${error.message}`;
}

function errorSegment(error: Error): string {
  const header = errorHeader(error);
  if (error.stack === undefined || error.stack === "") return header;
  return error.message === "" || error.stack.includes(error.message)
    ? error.stack
    : `${header}\n${error.stack}`;
}

function errorDetail(error: Error): string {
  const segments: string[] = [];
  const seen = new Set<Error>();
  let current: unknown = error;
  let first = true;

  while (current instanceof Error) {
    if (seen.has(current)) {
      segments.push("Caused by:\n<circular Error cause>");
      return segments.join("\n");
    }
    seen.add(current);
    const segment = errorSegment(current);
    segments.push(first ? segment : `Caused by:\n${segment}`);
    first = false;
    current = current.cause;
  }

  if (current !== undefined) segments.push(`Caused by:\n${stringifyUnknown(current)}`);
  return segments.join("\n");
}

function makeEntry(input: RuntimeLogInput, sequence: number, timestamp: number): RuntimeLogEntry {
  const fields = {
    sequence,
    timestamp,
    source: normalizeDisplayText(input.source),
    message: normalizeDisplayText(input.message),
    ...(input.detail === undefined ? {} : { detail: normalizeDetail(input.detail) }),
  };

  switch (input.level) {
    case "debug":
      return Object.freeze({ ...fields, level: "debug" });
    case "info":
      return Object.freeze({ ...fields, level: "info" });
    case "warning":
      return Object.freeze({ ...fields, level: "warning" });
    case "error":
      return Object.freeze({ ...fields, level: "error" });
  }
}

function throwFailures(failures: readonly unknown[], message: string): void {
  if (failures.length === 0) return;
  if (failures.length === 1) throw failures[0];
  throw new AggregateError(failures, message);
}

export class RuntimeLog {
  private readonly capacity: number;
  private readonly now: () => number;
  private readonly onSubscriberError: RuntimeLogSubscriberErrorHandler | undefined;
  private readonly entries: RuntimeLogEntry[] = [];
  private readonly subscribers = new Set<RuntimeLogSubscriber>();
  private sequence = 0;

  constructor(options: RuntimeLogOptions = {}) {
    const capacity = options.capacity ?? DEFAULT_CAPACITY;
    if (!Number.isSafeInteger(capacity) || capacity <= 0) {
      throw new RangeError("runtime log capacity must be a positive safe integer");
    }
    this.capacity = capacity;
    this.now = options.now ?? Date.now;
    this.onSubscriberError = options.onSubscriberError;
    if (options.onEntry !== undefined) this.subscribers.add(options.onEntry);
  }

  record(input: RuntimeLogInput): RuntimeLogEntry {
    this.sequence += 1;
    const entry = makeEntry(input, this.sequence, this.now());
    this.entries.push(entry);
    if (this.entries.length > this.capacity) this.entries.shift();
    this.notify(entry);
    return entry;
  }

  recordError(
    source: string,
    error: unknown,
    level: RuntimeLogLevel = "error",
    userMessage?: string,
  ): RuntimeLogEntry {
    if (error instanceof Error) {
      return this.record({
        level,
        source,
        message: userMessage ?? error.message,
        detail: errorDetail(error),
      });
    }

    const message = stringifyUnknown(error);
    return this.record({
      level,
      source,
      message: userMessage ?? message,
      ...(userMessage === undefined ? {} : { detail: message }),
    });
  }

  snapshot(): readonly RuntimeLogEntry[] {
    return Object.freeze([...this.entries]);
  }

  clear(): void {
    this.entries.length = 0;
  }

  subscribe(subscriber: RuntimeLogSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  private notify(entry: RuntimeLogEntry): void {
    const subscriberFailures: unknown[] = [];
    const subscribers = Array.from(this.subscribers);
    for (const subscriber of subscribers) {
      try {
        subscriber(entry);
      } catch (error: unknown) {
        subscriberFailures.push(error);
      }
    }

    if (this.onSubscriberError === undefined) {
      throwFailures(subscriberFailures, "runtime log subscribers failed");
      return;
    }

    const reportingFailures: unknown[] = [];
    for (const failure of subscriberFailures) {
      try {
        this.onSubscriberError(failure, entry);
      } catch (error: unknown) {
        reportingFailures.push(error);
      }
    }
    throwFailures(reportingFailures, "runtime log subscriber error reporting failed");
  }
}
