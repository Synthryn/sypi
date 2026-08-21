import {
  type InputParserErrorCode,
  type InputParserErrorEvent,
  type InputParserEvent,
  type InputParserFeedOptions,
  type InputParserLimits,
  type InputParserOptions,
  type InputParserSignal,
  type InputParserSnapshot,
  type InputParserState,
  type InputParserStringKind,
} from "./input-parser-types.ts";
import {
  boundedAdd,
  inputLength,
  isDimension,
  normalizeLimits,
  toInputBytes,
  validateRouteGeneration,
} from "./input-parser-utils.ts";

const INPUT_SIGNALS: readonly InputParserSignal[] = Object.freeze([
  "interrupt",
  "terminate",
  "quit",
  "hangup",
  "suspend",
  "window-change",
]);

type MutableEventList = InputParserEvent[];

export abstract class InputParserBase {
  protected readonly parserLimits: Readonly<InputParserLimits>;
  protected routeGeneration: string;
  protected lastTimestamp = 0;
  protected state: InputParserState = "ground";
  protected sequenceKind: InputParserStringKind | null = null;
  protected sequenceStartedAt: number | undefined;
  protected sequenceBytes = 0;
  protected stringBytes: number[] = [];
  protected csiParameters = "";
  protected csiIntermediates = "";
  protected pasteBytes: number[] = [];
  protected pasteCandidate: number[] = [];
  protected utf8Bytes: number[] = [];
  protected utf8Expected = 0;
  protected text = "";
  protected textBytes = 0;
  protected quarantinedBytes = 0;
  protected eventLimitReached = false;
  protected events: MutableEventList = [];

  constructor(options: InputParserOptions = {}) {
    this.parserLimits = normalizeLimits(options.limits ?? {});
    this.routeGeneration = validateRouteGeneration(options.routeGeneration ?? "0");
  }

  get limits(): Readonly<InputParserLimits> {
    return this.parserLimits;
  }

  get snapshot(): InputParserSnapshot {
    return Object.freeze({
      state: this.state,
      routeGeneration: this.routeGeneration,
      sequenceBytes: this.sequenceBytes,
      stringBytes: this.stringBytes.length,
      pasteBytes: this.pasteBytes.length + this.pasteCandidate.length,
      utf8Bytes: this.utf8Bytes.length,
      bufferedTextBytes: this.textBytes,
      quarantinedBytes: this.quarantinedBytes,
    });
  }

  get pendingDeadlineAtMs(): number | null {
    if (!this.hasPendingSequence() || this.sequenceStartedAt === undefined) return null;
    return this.sequenceStartedAt + this.parserLimits.sequenceTimeoutMs;
  }

  feed(
    input: Uint8Array | string,
    options: InputParserFeedOptions = {},
  ): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(options.atMs);
    if (timestamp === undefined) return this.finishEvents();
    const routeGeneration = options.routeGeneration ?? this.routeGeneration;
    if (routeGeneration !== this.routeGeneration) {
      this.quarantinedBytes = boundedAdd(this.quarantinedBytes, inputLength(input));
      this.emitError(
        "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED",
        "stale-generation",
        "rejected",
        "never",
        ["current route generation"],
        ["stale route tail"],
        "drop bytes from the previous route and feed them after relabeling",
      );
      return this.finishEvents();
    }

    const bytes = toInputBytes(input, this.parserLimits.maxInputBytes);
    if (bytes === null) {
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.parserLimits.maxInputBytes} input bytes`],
        ["input chunk"],
        "split the input into bounded chunks",
      );
      this.abortPending();
      return this.finishEvents();
    }
    this.checkTimeout(timestamp);
    for (let index = 0; index < bytes.length; index += 1) {
      if (!this.processByte(bytes[index] ?? 0, timestamp)) {
        if (this.eventLimitReached) {
          this.quarantinedBytes = boundedAdd(this.quarantinedBytes, bytes.length - index - 1);
        }
        break;
      }
    }
    this.flushText();
    return this.finishEvents();
  }

  advance(atMs: number): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(atMs);
    if (timestamp !== undefined) this.checkTimeout(timestamp);
    return this.finishEvents();
  }

  beginRoute(
    routeGeneration: string,
    options: Readonly<{ readonly atMs?: number }> = {},
  ): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(options.atMs);
    if (timestamp === undefined) return this.finishEvents();
    let nextGeneration: string;
    try {
      nextGeneration = validateRouteGeneration(routeGeneration);
    } catch (error: unknown) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["non-empty route generation"],
        ["invalid route generation"],
        error instanceof Error ? error.message : "provide a bounded route generation",
      );
      return this.finishEvents();
    }
    this.flushText();
    this.abortPending();
    this.text = "";
    this.textBytes = 0;
    this.routeGeneration = nextGeneration;
    return this.finishEvents();
  }

  resize(columns: number, rows: number, atMs = this.lastTimestamp): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(atMs);
    if (timestamp === undefined) return this.finishEvents();
    if (!isDimension(columns) || !isDimension(rows)) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["positive terminal dimensions"],
        ["invalid resize"],
        "provide positive integer columns and rows",
      );
      return this.finishEvents();
    }
    this.flushText();
    this.pushEvent({
      type: "resize",
      columns,
      rows,
      routeGeneration: this.routeGeneration,
    });
    return this.finishEvents();
  }

  signal(signal: InputParserSignal, atMs = this.lastTimestamp): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(atMs);
    if (timestamp === undefined) return this.finishEvents();
    if (!INPUT_SIGNALS.includes(signal)) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["known signal"],
        ["unknown signal"],
        "use a supported normalized signal",
      );
      return this.finishEvents();
    }
    this.flushText();
    this.pushEvent({ type: "signal", signal, routeGeneration: this.routeGeneration });
    return this.finishEvents();
  }

  eof(atMs = this.lastTimestamp): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(atMs);
    if (timestamp === undefined) return this.finishEvents();
    if (this.hasPendingSequence()) {
      this.emitError(
        "SYTUI_INPUT_TRUNCATED",
        "invalid-input",
        "rejected",
        "after-correction",
        ["complete control sequence"],
        ["end of input"],
        "discard the incomplete sequence and send a complete input frame",
      );
      this.abortPending();
    }
    this.flushText();
    this.pushEvent({ type: "eof", routeGeneration: this.routeGeneration });
    return this.finishEvents();
  }

  reset(): void {
    this.abortPending();
    this.text = "";
    this.textBytes = 0;
    this.quarantinedBytes = 0;
  }

  protected abstract processByte(byte: number, timestamp: number): boolean;
  protected abstract flushText(): void;
  protected abstract abortPending(): void;
  protected abstract hasPendingSequence(): boolean;

  protected beginEvents(): void {
    this.events = [];
    this.eventLimitReached = false;
  }

  protected finishEvents(): readonly InputParserEvent[] {
    const events = this.events;
    this.events = [];
    return Object.freeze(events);
  }

  protected prepareTimestamp(atMs: number | undefined): number | undefined {
    const timestamp = atMs ?? this.lastTimestamp;
    if (!Number.isFinite(timestamp) || timestamp < 0 || timestamp < this.lastTimestamp) {
      this.emitError(
        "SYTUI_INPUT_INVALID_TIMESTAMP",
        "invalid-input",
        "rejected",
        "after-correction",
        ["finite monotonic timestamp"],
        ["timestamp"],
        "provide a finite timestamp that does not move backwards",
      );
      return undefined;
    }
    this.lastTimestamp = timestamp;
    return timestamp;
  }

  protected checkTimeout(timestamp: number): void {
    const startedAt = this.sequenceStartedAt;
    if (startedAt === undefined || timestamp - startedAt < this.parserLimits.sequenceTimeoutMs)
      return;
    if (this.state === "escape" && this.sequenceBytes === 1) {
      this.abortPending();
      this.pushEvent({
        type: "key",
        key: "escape",
        modifiers: Object.freeze([]),
        routeGeneration: this.routeGeneration,
      });
      return;
    }
    this.emitError(
      "SYTUI_INPUT_SEQUENCE_TIMEOUT",
      "resource-limit",
      "rejected",
      "after-correction",
      [`sequence shorter than ${this.parserLimits.sequenceTimeoutMs}ms`],
      [this.state],
      "discard the stale sequence and retry the input",
    );
    this.abortPending();
  }

  protected emitError(
    code: InputParserErrorCode,
    errorClass: InputParserErrorEvent["class"],
    terminalOutcome: InputParserErrorEvent["terminalOutcome"],
    retryability: InputParserErrorEvent["retryability"],
    expected: readonly string[],
    received: readonly string[],
    remedy: string,
  ): void {
    this.flushText();
    this.pushEvent({
      type: "error",
      code,
      class: errorClass,
      terminalOutcome,
      retryability,
      expected: Object.freeze([...expected]),
      received: Object.freeze([...received]),
      remedy,
      routeGeneration: this.routeGeneration,
    });
  }

  protected pushEvent(event: InputParserEvent): boolean {
    if (event.type !== "error" && this.events.length >= this.parserLimits.maxEventsPerFeed - 1) {
      this.eventLimitReached = true;
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.parserLimits.maxEventsPerFeed} events per feed`],
        ["event stream"],
        "split the input into smaller event-producing chunks",
      );
      this.abortPending();
      return false;
    }
    if (this.events.length >= this.parserLimits.maxEventsPerFeed) {
      this.abortPending();
      return false;
    }
    this.events.push(Object.freeze(event));
    return true;
  }
}
