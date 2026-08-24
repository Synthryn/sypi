import {
  type InputParserErrorCode,
  type InputParserErrorEvent,
  type InputParserEvent,
  type InputParserFeedResult,
  type InputParserFeedOptions,
  type InputCompositionOptions,
  type InputCompositionPhase,
  type InputPointerSample,
  type InputParserLimits,
  type InputParserOptions,
  type InputParserRemainderContinuation,
  type InputParserSignal,
  type InputParserSnapshot,
  type InputParserState,
  type InputParserStringKind,
} from "./input-parser-types.ts";
import {
  boundedAdd,
  isDimension,
  isInputRemainderEmpty,
  INPUT_REMAINDER,
  normalizeLimits,
  inputRemainderByteLength,
  prependInputBytes,
  takeInputBytes,
  toInputRemainder,
  utf8ByteLength,
  validateRouteGeneration,
  type InputRemainder,
} from "./input-parser-utils.ts";
import { exposeInputRemainder } from "./input-parser-remainder.ts";
import { normalizePointerSample } from "./input-pointer-samples.ts";

const INPUT_SIGNALS: readonly InputParserSignal[] = Object.freeze([
  "interrupt",
  "terminate",
  "quit",
  "hangup",
  "suspend",
  "window-change",
]);

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function validCompositionOffset(value: string, offset: number): boolean {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > value.length) return false;
  if (offset === 0 || offset === value.length) return true;
  const previous = value.charCodeAt(offset - 1);
  const current = value.charCodeAt(offset);
  return !(previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff);
}

type MutableEventList = InputParserEvent[];

interface TimeoutRecovery {
  remainingBytes: number;
  x10Candidate: boolean;
  x10RemainingBytes: number;
}

class FeedResultArray extends Array<InputParserEvent> implements InputParserFeedResult {
  declare readonly events: readonly InputParserEvent[];
  declare readonly acceptedBytes: number;
  declare readonly acceptedByteOffset: number;
  declare readonly remainder: Uint8Array;
  declare readonly remainderContinuation: InputParserRemainderContinuation | null;

  static get [Symbol.species](): ArrayConstructor {
    return Array;
  }

  constructor(
    events: readonly InputParserEvent[],
    acceptedBytes: number,
    remainder: InputRemainder,
    maxRemainderBytes: number,
  ) {
    super(...events);
    const exposed = exposeInputRemainder(remainder, maxRemainderBytes);
    Object.defineProperties(this, {
      events: { value: this, enumerable: false },
      acceptedBytes: { value: acceptedBytes, enumerable: false },
      acceptedByteOffset: { value: acceptedBytes, enumerable: false },
      remainder: { value: exposed.remainder, enumerable: false },
      remainderContinuation: { value: exposed.continuation, enumerable: false },
      [INPUT_REMAINDER]: { value: remainder, enumerable: false },
    });
  }
}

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
  protected x10MouseBytes: number[] = [];
  protected pasteBytes: number[] = [];
  protected pasteCandidate: number[] = [];
  protected utf8Bytes: number[] = [];
  protected utf8Expected = 0;
  protected text = "";
  protected textBytes = 0;
  protected compositionActive = false;
  protected quarantinedBytes = 0;
  protected timeoutRecovery: TimeoutRecovery | null = null;
  protected eventLimitReached = false;
  protected events: MutableEventList = [];
  protected pendingEvents: MutableEventList = [];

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

  feed(input: Uint8Array | string, options: InputParserFeedOptions = {}): InputParserFeedResult {
    this.beginEvents();
    const source = toInputRemainder(input);
    const timestamp = this.prepareTimestamp(options.atMs);
    if (timestamp === undefined) return this.finishEvents(0, source);
    const routeGeneration = options.routeGeneration ?? this.routeGeneration;
    if (routeGeneration !== this.routeGeneration) {
      this.quarantinedBytes = boundedAdd(
        this.quarantinedBytes,
        inputRemainderByteLength(source, this.parserLimits.maxInputBytes),
      );
      this.emitError(
        "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED",
        "stale-generation",
        "rejected",
        "never",
        ["current route generation"],
        ["stale route tail"],
        "drop bytes from the previous route and feed them after relabeling",
      );
      return this.finishEvents(0);
    }

    this.checkTimeout(timestamp);
    if (this.pendingEvents.length > 0 || this.events.length >= this.parserLimits.maxEventsPerFeed) {
      return this.finishEvents(0, source);
    }

    const admitted = takeInputBytes(source, this.parserLimits.maxInputBytes);
    const bytes = admitted.bytes;
    const inputLimitReached = !isInputRemainderEmpty(admitted.remainder);
    let acceptedBytes = 0;
    for (; acceptedBytes < bytes.byteLength; acceptedBytes += 1) {
      const keepGoing = this.processByte(bytes[acceptedBytes] ?? 0, timestamp);
      if (!keepGoing || this.eventLimitReached) {
        acceptedBytes += 1;
        break;
      }
    }
    this.flushText();
    let remainder = admitted.remainder;
    if (acceptedBytes < bytes.byteLength) {
      remainder = prependInputBytes(bytes.subarray(acceptedBytes), remainder);
    }
    if (inputLimitReached && !this.eventLimitReached) {
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.parserLimits.maxInputBytes} input bytes per feed`],
        ["input chunk"],
        "feed the returned remainder after this bounded chunk",
      );
    }
    return this.finishEvents(acceptedBytes, remainder);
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
    this.emitCompositionCancel();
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

  /** Admit one bounded native IME phase without fabricating keyboard bytes. */
  compositionStart(preedit?: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionStart(
    preedit?: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionStart(
    preedit = "",
    optionsOrCursor: number | Readonly<InputCompositionOptions> = {},
    atMs = this.lastTimestamp,
  ): readonly InputParserEvent[] {
    const options =
      typeof optionsOrCursor === "number"
        ? Object.freeze({ cursor: optionsOrCursor })
        : optionsOrCursor;
    return this.compositionPhase("start", preedit, options, atMs, true);
  }

  /** Admit an IME preedit update; update is valid even when start was omitted. */
  compositionUpdate(preedit: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionUpdate(
    preedit: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionUpdate(
    preedit: string,
    optionsOrCursor: number | Readonly<InputCompositionOptions> = {},
    atMs = this.lastTimestamp,
  ): readonly InputParserEvent[] {
    const options =
      typeof optionsOrCursor === "number"
        ? Object.freeze({ cursor: optionsOrCursor })
        : optionsOrCursor;
    return this.compositionPhase("update", preedit, options, atMs, true);
  }

  /**
   * Admit a bounded native IME commit without fabricating keyboard bytes.
   * The numeric overload preserves the original `(text, cursor, atMs)` API.
   */
  compositionEnd(preedit: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionEnd(
    preedit: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionEnd(
    preedit: string,
    cursorOrOptions: number | Readonly<InputCompositionOptions> = preedit.length,
    atMs = this.lastTimestamp,
  ): readonly InputParserEvent[] {
    const options =
      typeof cursorOrOptions === "number"
        ? Object.freeze({ cursor: cursorOrOptions })
        : cursorOrOptions;
    return this.compositionPhase(
      "end",
      preedit,
      options,
      atMs,
      typeof cursorOrOptions !== "number",
    );
  }

  /** Cancel the active native IME preedit without committing it. */
  compositionCancel(atMs = this.lastTimestamp): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(atMs);
    if (timestamp === undefined) return this.finishEvents();
    this.flushText();
    this.abortPending();
    this.emitCompositionCancel();
    return this.finishEvents();
  }

  /**
   * Admit one bounded native pointer sample. Terminal ANSI mouse reports use
   * the same event shape, while mobile and embedding hosts can preserve their
   * device and contact identity without fabricating escape bytes.
   */
  pointer(sample: InputPointerSample): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(sample.atMs);
    if (timestamp === undefined) return this.finishEvents();
    const routeGeneration = sample.routeGeneration ?? this.routeGeneration;
    let generation: string;
    try {
      generation = validateRouteGeneration(routeGeneration);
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
    if (generation !== this.routeGeneration) {
      this.emitError(
        "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED",
        "stale-generation",
        "rejected",
        "never",
        ["current route generation"],
        ["stale pointer sample"],
        "drop the stale pointer sample and feed it after relabeling",
      );
      return this.finishEvents();
    }
    const normalized = normalizePointerSample(sample);
    if (!normalized.ok) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        normalized.expected,
        normalized.received,
        normalized.remedy,
      );
      return this.finishEvents();
    }
    this.flushText();
    this.abortPending();
    this.pushEvent({
      type: "mouse",
      routeGeneration: this.routeGeneration,
      ...normalized.value,
    });
    return this.finishEvents();
  }

  private compositionPhase(
    phase: InputCompositionPhase,
    preedit: string,
    options: Readonly<InputCompositionOptions>,
    atMs: number,
    includeMetadata: boolean,
  ): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(atMs);
    if (timestamp === undefined) return this.finishEvents();
    if (!isWellFormedUtf16(preedit)) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["well-formed UTF-16 composition text"],
        ["malformed composition text"],
        "replace or remove the malformed composition text",
      );
      return this.finishEvents();
    }
    if (utf8ByteLength(preedit) > this.parserLimits.maxTextBytes) {
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.parserLimits.maxTextBytes} composition bytes`],
        ["composition text"],
        "split the composition commit into bounded input chunks",
      );
      return this.finishEvents();
    }
    const cursor = options.cursor ?? preedit.length;
    const selectionStart = options.selectionStart ?? cursor;
    const selectionEnd = options.selectionEnd ?? cursor;
    if (
      !validCompositionOffset(preedit, cursor) ||
      !validCompositionOffset(preedit, selectionStart) ||
      !validCompositionOffset(preedit, selectionEnd) ||
      selectionStart > selectionEnd
    ) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["integer UTF-16 composition caret and selection offsets within the payload"],
        [`${cursor},${selectionStart},${selectionEnd}`],
        "provide bounded composition caret and selection offsets",
      );
      return this.finishEvents();
    }
    if (phase === "start" && this.compositionActive) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["no active native composition"],
        ["active native composition"],
        "end or cancel the active composition before starting another",
      );
      return this.finishEvents();
    }
    this.flushText();
    this.abortPending();
    this.pushEvent({
      type: "text",
      text: preedit,
      composition: phase,
      ...(includeMetadata ? { preedit } : {}),
      compositionCursor: cursor,
      ...(includeMetadata ? { selectionStart, selectionEnd } : {}),
      routeGeneration: this.routeGeneration,
    });
    this.compositionActive = phase !== "end" && phase !== "cancel";
    return this.finishEvents();
  }

  private emitCompositionCancel(): void {
    if (!this.compositionActive) return;
    this.pushEvent({
      type: "text",
      text: "",
      composition: "cancel",
      preedit: "",
      compositionCursor: 0,
      selectionStart: 0,
      selectionEnd: 0,
      routeGeneration: this.routeGeneration,
    });
    this.compositionActive = false;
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
    if (signal === "suspend") this.emitCompositionCancel();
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
    this.emitCompositionCancel();
    this.pushEvent({ type: "eof", routeGeneration: this.routeGeneration });
    return this.finishEvents();
  }

  reset(): void {
    this.abortPending();
    this.text = "";
    this.textBytes = 0;
    this.quarantinedBytes = 0;
    this.compositionActive = false;
    this.pendingEvents = [];
  }

  protected abstract processByte(byte: number, timestamp: number): boolean;
  protected abstract flushText(): void;
  protected abstract abortPending(): void;
  protected abstract hasPendingSequence(): boolean;

  protected beginEvents(): void {
    this.events = [];
    this.eventLimitReached = false;
    while (
      this.pendingEvents.length > 0 &&
      this.events.length < this.parserLimits.maxEventsPerFeed
    ) {
      const event = this.pendingEvents.shift();
      if (event !== undefined) this.events.push(event);
    }
  }

  protected finishEvents(
    acceptedBytes = 0,
    remainder: InputRemainder = new Uint8Array(),
  ): InputParserFeedResult {
    const events = this.events;
    this.events = [];
    return Object.freeze(
      new FeedResultArray(events, acceptedBytes, remainder, this.parserLimits.maxInputBytes),
    );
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
    const timedOutState = this.state;
    const x10Candidate =
      timedOutState === "csi" &&
      this.csiParameters.length === 0 &&
      this.csiIntermediates.length === 0;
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
    if (timedOutState === "csi") {
      this.timeoutRecovery = {
        remainingBytes: Math.min(this.parserLimits.maxSequenceBytes, this.parserLimits.maxCsiBytes),
        x10Candidate,
        x10RemainingBytes: 0,
      };
    }
  }

  /**
   * Drop a bounded continuation after a timed-out CSI. A late X10 report has
   * three payload bytes after its `M` final; consuming those bytes prevents
   * stale mouse input from becoming application text.
   */
  protected consumeTimeoutRecoveryByte(byte: number): boolean {
    const recovery = this.timeoutRecovery;
    if (recovery === null) return false;
    if (recovery.x10RemainingBytes > 0) {
      if (byte < 0x20) {
        this.timeoutRecovery = null;
        return false;
      }
      recovery.x10RemainingBytes -= 1;
      recovery.remainingBytes -= 1;
      this.quarantinedBytes = boundedAdd(this.quarantinedBytes, 1);
      if (recovery.x10RemainingBytes === 0 || recovery.remainingBytes === 0) {
        this.timeoutRecovery = null;
      }
      return true;
    }
    if (byte < 0x20 || byte > 0x7e) {
      this.timeoutRecovery = null;
      return false;
    }
    if (recovery.x10Candidate) {
      if (byte !== 0x4d || recovery.remainingBytes <= 0) {
        this.timeoutRecovery = null;
        return false;
      }
      recovery.remainingBytes -= 1;
      this.quarantinedBytes = boundedAdd(this.quarantinedBytes, 1);
      recovery.x10Candidate = false;
      recovery.x10RemainingBytes = Math.min(3, recovery.remainingBytes);
      if (recovery.x10RemainingBytes === 0) this.timeoutRecovery = null;
      return true;
    }
    recovery.remainingBytes -= 1;
    this.quarantinedBytes = boundedAdd(this.quarantinedBytes, 1);
    if (byte >= 0x40) {
      this.timeoutRecovery = null;
    } else if (recovery.remainingBytes === 0) {
      this.timeoutRecovery = null;
    }
    return true;
  }

  protected clearTimeoutRecovery(): void {
    this.timeoutRecovery = null;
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
    if (event.type !== "error" && this.events.length === this.parserLimits.maxEventsPerFeed - 1) {
      this.eventLimitReached = true;
      const error: InputParserErrorEvent = Object.freeze({
        type: "error",
        code: "SYTUI_INPUT_LIMIT_EXCEEDED",
        class: "resource-limit",
        terminalOutcome: "rejected",
        retryability: "after-correction",
        expected: Object.freeze([`at most ${this.parserLimits.maxEventsPerFeed} events per feed`]),
        received: Object.freeze(["event stream"]),
        remedy: "feed the returned remainder after this bounded event batch",
        routeGeneration: this.routeGeneration,
      });
      this.events.push(error);
      this.pendingEvents.push(Object.freeze(event));
      return false;
    }
    if (this.events.length >= this.parserLimits.maxEventsPerFeed) {
      this.pendingEvents.push(Object.freeze(event));
      return false;
    }
    this.events.push(Object.freeze(event));
    return true;
  }
}
