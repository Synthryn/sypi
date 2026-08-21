const ESC = 0x1b;
const BEL = 0x07;
const ST = 0x5c;
const CSI = 0x5b;
const OSC = 0x5d;
const DCS = 0x50;
const APC = 0x5f;
const MAX_ROUTE_GENERATION_LENGTH = 64;
const MAX_COORDINATE = 1_000_000;
const PASTE_START = [ESC, CSI, 0x32, 0x30, 0x30, 0x7e] as const;
const PASTE_END = [ESC, CSI, 0x32, 0x30, 0x31, 0x7e] as const;

export type InputParserState =
  | "ground"
  | "escape"
  | "csi"
  | "ss3"
  | "osc"
  | "dcs"
  | "apc"
  | "string-escape"
  | "discard"
  | "discard-escape"
  | "paste"
  | "paste-discard";

export type InputModifier = "shift" | "alt" | "ctrl" | "meta";
export type InputParserStringKind = "osc" | "dcs" | "apc";
export type InputParserSignal =
  | "interrupt"
  | "terminate"
  | "quit"
  | "hangup"
  | "suspend"
  | "window-change";

export type InputParserErrorCode =
  | "SYTUI_INPUT_INVALID_TIMESTAMP"
  | "SYTUI_INPUT_MALFORMED_UTF8"
  | "SYTUI_INPUT_MALFORMED_CONTROL"
  | "SYTUI_INPUT_SEQUENCE_TIMEOUT"
  | "SYTUI_INPUT_LIMIT_EXCEEDED"
  | "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED"
  | "SYTUI_INPUT_TRUNCATED";

export interface InputParserLimits {
  readonly maxInputBytes: number;
  readonly maxEventsPerFeed: number;
  readonly maxSequenceBytes: number;
  readonly maxCsiBytes: number;
  readonly maxOscBytes: number;
  readonly maxDcsBytes: number;
  readonly maxApcBytes: number;
  readonly maxPasteBytes: number;
  readonly maxTextBytes: number;
  readonly maxUtf8Bytes: number;
  readonly sequenceTimeoutMs: number;
}

export const DEFAULT_INPUT_PARSER_LIMITS: Readonly<InputParserLimits> = Object.freeze({
  maxInputBytes: 65_536,
  maxEventsPerFeed: 512,
  maxSequenceBytes: 8_192,
  maxCsiBytes: 512,
  maxOscBytes: 4_096,
  maxDcsBytes: 4_096,
  maxApcBytes: 4_096,
  maxPasteBytes: 1_048_576,
  maxTextBytes: 65_536,
  maxUtf8Bytes: 4,
  sequenceTimeoutMs: 5_000,
});

export interface InputParserOptions {
  readonly limits?: Readonly<Partial<InputParserLimits>>;
  readonly routeGeneration?: string;
}

export interface InputParserFeedOptions {
  readonly atMs?: number;
  readonly routeGeneration?: string;
}

interface InputEventBase {
  readonly routeGeneration: string;
}

export interface InputKeyEvent extends InputEventBase {
  readonly type: "key";
  readonly key: string;
  readonly modifiers: readonly InputModifier[];
}

export interface InputTextEvent extends InputEventBase {
  readonly type: "text";
  readonly text: string;
}

export interface InputPasteEvent extends InputEventBase {
  readonly type: "paste";
  readonly text: string;
}

export type InputMouseButton = "none" | "primary" | "middle" | "secondary";
export type InputMouseAction = "press" | "release" | "move" | "wheel";

export interface InputMouseEvent extends InputEventBase {
  readonly type: "mouse";
  readonly action: InputMouseAction;
  readonly button: InputMouseButton;
  readonly column: number;
  readonly row: number;
  readonly delta: -1 | 0 | 1;
  readonly modifiers: readonly InputModifier[];
}

export interface InputFocusEvent extends InputEventBase {
  readonly type: "focus";
  readonly focused: boolean;
}

export interface InputReplyEvent extends InputEventBase {
  readonly type: "reply";
  readonly kind: InputParserStringKind | "csi" | "ss3";
  readonly command: string;
  readonly payload: string;
}

export interface InputControlEvent extends InputEventBase {
  readonly type: "control";
  readonly kind: "csi" | "ss3" | InputParserStringKind | "c0";
  readonly command: string;
  readonly recognized: boolean;
}

export interface InputResizeEvent extends InputEventBase {
  readonly type: "resize";
  readonly columns: number;
  readonly rows: number;
}

export interface InputSignalEvent extends InputEventBase {
  readonly type: "signal";
  readonly signal: InputParserSignal;
}

export interface InputEofEvent extends InputEventBase {
  readonly type: "eof";
}

export interface InputParserErrorEvent extends InputEventBase {
  readonly type: "error";
  readonly code: InputParserErrorCode;
  readonly class: "invalid-input" | "resource-limit" | "stale-generation";
  readonly terminalOutcome: "rejected" | "unavailable";
  readonly retryability: "after-correction" | "never";
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

export type InputParserEvent =
  | InputKeyEvent
  | InputTextEvent
  | InputPasteEvent
  | InputMouseEvent
  | InputFocusEvent
  | InputReplyEvent
  | InputControlEvent
  | InputResizeEvent
  | InputSignalEvent
  | InputEofEvent
  | InputParserErrorEvent;

export interface InputParserSnapshot {
  readonly state: InputParserState;
  readonly routeGeneration: string;
  readonly sequenceBytes: number;
  readonly stringBytes: number;
  readonly pasteBytes: number;
  readonly utf8Bytes: number;
  readonly bufferedTextBytes: number;
  readonly quarantinedBytes: number;
}

type SequenceState = Exclude<InputParserState, "ground" | "paste" | "paste-discard">;
type MutableLimits = { -readonly [Key in keyof InputParserLimits]: InputParserLimits[Key] };
type MutableEventList = InputParserEvent[];

interface ParsedCsi {
  readonly privateMarker: string | null;
  readonly parameters: readonly (number | null)[];
  readonly valid: boolean;
}

interface MouseData {
  readonly code: number;
  readonly column: number;
  readonly row: number;
}

export class InputParserConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputParserConfigurationError";
  }
}

export class InputParser {
  readonly #limits: Readonly<InputParserLimits>;
  #routeGeneration: string;
  #lastTimestamp = 0;
  #state: InputParserState = "ground";
  #sequenceKind: InputParserStringKind | null = null;
  #sequenceStartedAt: number | undefined;
  #sequenceBytes = 0;
  #stringBytes: number[] = [];
  #csiParameters = "";
  #csiIntermediates = "";
  #pasteBytes: number[] = [];
  #pasteCandidate: number[] = [];
  #utf8Bytes: number[] = [];
  #utf8Expected = 0;
  #text = "";
  #textBytes = 0;
  #quarantinedBytes = 0;
  #eventLimitReached = false;
  #events: MutableEventList = [];

  constructor(options: InputParserOptions = {}) {
    this.#limits = normalizeLimits(options.limits ?? {});
    this.#routeGeneration = validateRouteGeneration(options.routeGeneration ?? "0");
  }

  get limits(): Readonly<InputParserLimits> {
    return this.#limits;
  }

  get snapshot(): InputParserSnapshot {
    return Object.freeze({
      state: this.#state,
      routeGeneration: this.#routeGeneration,
      sequenceBytes: this.#sequenceBytes,
      stringBytes: this.#stringBytes.length,
      pasteBytes: this.#pasteBytes.length + this.#pasteCandidate.length,
      utf8Bytes: this.#utf8Bytes.length,
      bufferedTextBytes: this.#textBytes,
      quarantinedBytes: this.#quarantinedBytes,
    });
  }

  feed(
    input: Uint8Array | string,
    options: InputParserFeedOptions = {},
  ): readonly InputParserEvent[] {
    this.beginEvents();
    const timestamp = this.prepareTimestamp(options.atMs);
    if (timestamp === undefined) return this.finishEvents();
    const routeGeneration = options.routeGeneration ?? this.#routeGeneration;
    if (routeGeneration !== this.#routeGeneration) {
      this.#quarantinedBytes = boundedAdd(this.#quarantinedBytes, inputLength(input));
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

    const bytes = toInputBytes(input, this.#limits.maxInputBytes);
    if (bytes === null) {
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.#limits.maxInputBytes} input bytes`],
        ["input chunk"],
        "split the input into bounded chunks",
      );
      this.abortPending();
      return this.finishEvents();
    }
    this.checkTimeout(timestamp);
    for (let index = 0; index < bytes.length; index += 1) {
      if (!this.processByte(bytes[index] ?? 0, timestamp)) {
        if (this.#eventLimitReached) {
          this.#quarantinedBytes = boundedAdd(this.#quarantinedBytes, bytes.length - index - 1);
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
    this.#text = "";
    this.#textBytes = 0;
    this.#routeGeneration = nextGeneration;
    return this.finishEvents();
  }

  resize(columns: number, rows: number, atMs = this.#lastTimestamp): readonly InputParserEvent[] {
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
      routeGeneration: this.#routeGeneration,
    });
    return this.finishEvents();
  }

  signal(signal: InputParserSignal, atMs = this.#lastTimestamp): readonly InputParserEvent[] {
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
    this.pushEvent({ type: "signal", signal, routeGeneration: this.#routeGeneration });
    return this.finishEvents();
  }

  eof(atMs = this.#lastTimestamp): readonly InputParserEvent[] {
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
    this.pushEvent({ type: "eof", routeGeneration: this.#routeGeneration });
    return this.finishEvents();
  }

  reset(): void {
    this.abortPending();
    this.#text = "";
    this.#textBytes = 0;
    this.#quarantinedBytes = 0;
  }

  private beginEvents(): void {
    this.#events = [];
    this.#eventLimitReached = false;
  }

  private finishEvents(): readonly InputParserEvent[] {
    const events = this.#events;
    this.#events = [];
    return Object.freeze(events);
  }

  private prepareTimestamp(atMs: number | undefined): number | undefined {
    const timestamp = atMs ?? this.#lastTimestamp;
    if (!Number.isFinite(timestamp) || timestamp < 0 || timestamp < this.#lastTimestamp) {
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
    this.#lastTimestamp = timestamp;
    return timestamp;
  }

  private checkTimeout(timestamp: number): void {
    const startedAt = this.#sequenceStartedAt;
    if (startedAt === undefined || timestamp - startedAt < this.#limits.sequenceTimeoutMs) return;
    this.emitError(
      "SYTUI_INPUT_SEQUENCE_TIMEOUT",
      "resource-limit",
      "rejected",
      "after-correction",
      [`sequence shorter than ${this.#limits.sequenceTimeoutMs}ms`],
      [this.#state],
      "discard the stale sequence and retry the input",
    );
    this.abortPending();
  }

  private processByte(byte: number, timestamp: number): boolean {
    if (this.#state === "paste") return this.processPasteByte(byte);
    if (this.#state === "paste-discard") return this.processPasteDiscardByte(byte);
    if (this.#state === "discard" || this.#state === "discard-escape") {
      return this.processDiscardByte(byte);
    }
    if (this.#utf8Bytes.length > 0) {
      if (isUtf8Continuation(byte)) {
        this.#utf8Bytes.push(byte);
        if (this.#utf8Bytes.length === this.#utf8Expected) this.finishUtf8();
        return true;
      }
      this.emitError(
        "SYTUI_INPUT_MALFORMED_UTF8",
        "invalid-input",
        "rejected",
        "after-correction",
        ["UTF-8 continuation byte"],
        ["non-continuation byte"],
        "replace or remove the malformed UTF-8 byte",
      );
      this.#utf8Bytes = [];
      this.#utf8Expected = 0;
    }

    switch (this.#state) {
      case "ground":
        return this.processGroundByte(byte, timestamp);
      case "escape":
        return this.processEscapeByte(byte, timestamp);
      case "csi":
        return this.processCsiByte(byte);
      case "ss3":
        return this.processSs3Byte(byte);
      case "osc":
      case "dcs":
      case "apc":
        return this.processStringByte(byte);
      case "string-escape":
        return this.processStringEscapeByte(byte);
      default:
        return true;
    }
  }

  private processGroundByte(byte: number, timestamp: number): boolean {
    if (byte === ESC) {
      this.flushText();
      this.startSequence("escape", timestamp);
      return true;
    }
    if (byte >= 0x80 && byte <= 0x9f) return this.processC1Byte(byte, timestamp);
    if (byte >= 0xc2 && byte <= 0xf4) {
      const expected = utf8ExpectedLength(byte);
      if (expected === 0) return this.emitMalformedUtf8();
      this.#utf8Bytes = [byte];
      this.#utf8Expected = expected;
      this.#sequenceStartedAt = timestamp;
      return true;
    }
    if (byte >= 0x80) return this.emitMalformedUtf8();
    if (byte >= 0x20 && byte <= 0x7e) {
      this.appendText(String.fromCharCode(byte));
      return true;
    }
    return this.processC0Byte(byte);
  }

  private processC1Byte(byte: number, timestamp: number): boolean {
    if (byte === 0x9b) {
      this.flushText();
      this.startCsi(timestamp);
      return true;
    }
    if (byte === 0x9d || byte === 0x90 || byte === 0x9f) {
      this.flushText();
      this.startString(byte === 0x9d ? "osc" : byte === 0x90 ? "dcs" : "apc", timestamp);
      return true;
    }
    if (byte === 0x9c) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["string terminator inside a string"],
        ["unexpected string terminator"],
        "discard the unexpected terminator",
      );
      return true;
    }
    return this.emitControl("c0", `c1-${byte.toString(16)}`, false);
  }

  private processC0Byte(byte: number): boolean {
    if (byte === 0x00) return this.emitControl("c0", "nul", true);
    if (byte === 0x03) return this.emitKey("c", ["ctrl"]);
    if (byte === 0x08 || byte === 0x7f) return this.emitKey("backspace", []);
    if (byte === 0x09) return this.emitKey("tab", []);
    if (byte === 0x0a || byte === 0x0d) return this.emitKey("enter", []);
    if (byte >= 0x01 && byte <= 0x1a) {
      return this.emitKey(String.fromCharCode(0x60 + byte), ["ctrl"]);
    }
    return this.emitControl("c0", `control-${byte.toString(16)}`, false);
  }

  private processEscapeByte(byte: number, timestamp: number): boolean {
    if (!this.recordSequenceByte()) return false;
    if (byte === CSI) {
      this.startCsi(timestamp);
      return true;
    }
    if (byte === OSC) {
      this.startString("osc", timestamp);
      return true;
    }
    if (byte === DCS) {
      this.startString("dcs", timestamp);
      return true;
    }
    if (byte === APC) {
      this.startString("apc", timestamp);
      return true;
    }
    if (byte === 0x4f) {
      this.#state = "ss3";
      return true;
    }
    if (byte === ESC) {
      this.emitKey("escape", []);
      this.startSequence("escape", timestamp);
      return true;
    }
    if (byte >= 0x20 && byte <= 0x7e) {
      const key = String.fromCharCode(byte);
      this.abortPending();
      return this.emitKey(key, ["alt"]);
    }
    this.emitControl("c0", `escape-${byte.toString(16)}`, false);
    this.abortPending();
    return true;
  }

  private processCsiByte(byte: number): boolean {
    if (!this.recordSequenceByte()) return false;
    if (byte >= 0x40 && byte <= 0x7e) {
      return this.finishCsi(String.fromCharCode(byte));
    }
    if (byte >= 0x30 && byte <= 0x3f) {
      this.#csiParameters += String.fromCharCode(byte);
      if (this.#csiParameters.length <= this.#limits.maxCsiBytes) return true;
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.#limits.maxCsiBytes} CSI parameter bytes`],
        ["csi"],
        "discard the oversized CSI sequence and retry with bounded input",
      );
      this.abortPending();
      return false;
    }
    if (byte >= 0x20 && byte <= 0x2f) {
      this.#csiIntermediates += String.fromCharCode(byte);
      if (this.#csiIntermediates.length <= this.#limits.maxCsiBytes) return true;
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.#limits.maxCsiBytes} CSI intermediate bytes`],
        ["csi"],
        "discard the oversized CSI sequence and retry with bounded input",
      );
      this.abortPending();
      return false;
    }
    this.emitError(
      "SYTUI_INPUT_MALFORMED_CONTROL",
      "invalid-input",
      "rejected",
      "after-correction",
      ["CSI parameter, intermediate, or final byte"],
      ["invalid CSI byte"],
      "discard the malformed CSI sequence",
    );
    this.abortPending();
    return true;
  }

  private processSs3Byte(byte: number): boolean {
    if (!this.recordSequenceByte()) return false;
    if (byte < 0x40 || byte > 0x7e) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["SS3 final byte"],
        ["invalid SS3 byte"],
        "discard the malformed SS3 sequence",
      );
      this.abortPending();
      return true;
    }
    const final = String.fromCharCode(byte);
    const key = ss3Key(final);
    this.abortPending();
    if (key === null) return this.emitControl("ss3", final, false);
    return this.emitKey(key, []);
  }

  private processStringByte(byte: number): boolean {
    if (!this.recordSequenceByte()) return false;
    const kind =
      this.#state === "osc" || this.#state === "dcs" || this.#state === "apc" ? this.#state : null;
    if (kind === null) return true;
    if (byte === ESC) {
      this.#state = "string-escape";
      return true;
    }
    if (byte === 0x9c) {
      this.finishString();
      return true;
    }
    if (kind === "osc" && byte === BEL) {
      this.finishString();
      return true;
    }
    if (!this.appendStringByte(byte)) {
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`bounded ${kind} payload`],
        [kind],
        "discard the oversized control and retry with bounded data",
      );
      this.#state = "discard";
    }
    return true;
  }

  private processStringEscapeByte(byte: number): boolean {
    if (!this.recordSequenceByte()) return false;
    if (byte === ST) {
      this.finishString();
      return true;
    }
    const kind = this.#sequenceKind;
    this.#state = kind ?? "ground";
    if (kind === null) return true;
    if (!this.appendStringByte(ESC) || !this.appendStringByte(byte)) {
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`bounded ${kind} payload`],
        [kind],
        "discard the oversized control and retry with bounded data",
      );
      this.#state = "discard";
    }
    return true;
  }

  private processDiscardByte(byte: number): boolean {
    if (this.#state === "discard-escape") {
      if (byte === ST) this.abortPending();
      else this.#state = byte === ESC ? "discard-escape" : "discard";
      return true;
    }
    if (byte === 0x9c) {
      this.abortPending();
      return true;
    }
    if (this.#sequenceKind === "osc" && byte === BEL) {
      this.abortPending();
      return true;
    }
    if (byte === ESC) this.#state = "discard-escape";
    return true;
  }

  private processPasteByte(byte: number): boolean {
    this.#pasteCandidate.push(byte);
    if (sameBytes(this.#pasteCandidate, PASTE_END)) {
      const text = decodeUtf8(this.#pasteBytes);
      this.abortPending();
      if (text === null) return this.emitMalformedUtf8();
      return this.pushEvent({ type: "paste", text, routeGeneration: this.#routeGeneration });
    }
    if (isPrefix(this.#pasteCandidate, PASTE_END)) return true;
    while (this.#pasteCandidate.length > 0 && !isPrefix(this.#pasteCandidate, PASTE_END)) {
      const next = this.#pasteCandidate.shift();
      if (next === undefined || !this.appendPasteByte(next)) {
        this.emitError(
          "SYTUI_INPUT_LIMIT_EXCEEDED",
          "resource-limit",
          "rejected",
          "after-correction",
          [`at most ${this.#limits.maxPasteBytes} paste bytes`],
          ["bracketed paste"],
          "discard the paste and retry with a smaller payload",
        );
        this.#state = "paste-discard";
        this.#pasteCandidate = [];
        return true;
      }
    }
    return true;
  }

  private processPasteDiscardByte(byte: number): boolean {
    this.#pasteCandidate.push(byte);
    if (sameBytes(this.#pasteCandidate, PASTE_END)) {
      this.abortPending();
      return true;
    }
    while (this.#pasteCandidate.length > 0 && !isPrefix(this.#pasteCandidate, PASTE_END)) {
      this.#pasteCandidate.shift();
    }
    return true;
  }

  private finishCsi(final: string): boolean {
    const parsed = parseCsi(this.#csiParameters);
    const intermediates = this.#csiIntermediates;
    const parameters = parsed.parameters;
    this.abortPending();
    if (!parsed.valid || intermediates.length > 0) {
      return this.emitControl("csi", final, false);
    }
    if (final === "I" && parameters.length === 0) {
      return this.pushEvent({
        type: "focus",
        focused: true,
        routeGeneration: this.#routeGeneration,
      });
    }
    if (final === "O" && parameters.length === 0) {
      return this.pushEvent({
        type: "focus",
        focused: false,
        routeGeneration: this.#routeGeneration,
      });
    }
    if (final === "M" || final === "m") {
      const mouse = parsed.privateMarker === "<" ? parseMouse(parameters) : null;
      if (mouse !== null) return this.emitMouse(mouse, final === "m");
    }
    if (final === "~") {
      const value = parameters[0];
      if (value === 200) {
        this.startPaste();
        return true;
      }
      if (value === 201) {
        return this.emitControl("csi", "201~", false);
      }
      const key = tildeKey(value);
      if (key !== null) return this.emitKey(key, modifiersFromCsi(parameters));
    }
    const key = csiKey(final);
    if (key !== null) return this.emitKey(key, modifiersFromCsi(parameters));
    if (final === "c" || final === "n" || final === "R") {
      return this.pushEvent({
        type: "reply",
        kind: "csi",
        command: final,
        payload: parameters.map((value) => (value === null ? "" : String(value))).join(";"),
        routeGeneration: this.#routeGeneration,
      });
    }
    return this.emitControl("csi", final, false);
  }

  private finishString(): void {
    const kind = this.#sequenceKind;
    const bytes = this.#stringBytes;
    const payload = safePayload(bytes);
    const separator = payload.indexOf(";");
    const command = separator < 0 ? payload : payload.slice(0, separator);
    const body = separator < 0 ? "" : payload.slice(separator + 1);
    this.abortPending();
    if (kind === null) return;
    this.pushEvent({
      type: "reply",
      kind,
      command: command.length > 0 ? command : "data",
      payload: body,
      routeGeneration: this.#routeGeneration,
    });
  }

  private emitMouse(mouse: MouseData, release: boolean): boolean {
    const modifiers = mouseModifiers(mouse.code);
    const motion = (mouse.code & 32) !== 0;
    const wheelCode = mouse.code & 64;
    const buttonCode = mouse.code & 3;
    let action: InputMouseAction;
    let button: InputMouseButton;
    let delta: -1 | 0 | 1 = 0;
    if (wheelCode !== 0) {
      action = "wheel";
      button = "none";
      delta = wheelCode === 64 ? 1 : -1;
    } else if (release) {
      action = "release";
      button = mouseButton(buttonCode);
    } else if (motion) {
      action = "move";
      button = mouseButton(buttonCode);
    } else {
      action = "press";
      button = mouseButton(buttonCode);
    }
    return this.pushEvent({
      type: "mouse",
      action,
      button,
      column: mouse.column - 1,
      row: mouse.row - 1,
      delta,
      modifiers,
      routeGeneration: this.#routeGeneration,
    });
  }

  private startSequence(state: SequenceState, timestamp: number): void {
    this.#state = state;
    this.#sequenceStartedAt = timestamp;
    this.#sequenceBytes = 1;
    this.#sequenceKind = null;
    this.#stringBytes = [];
    this.#csiParameters = "";
    this.#csiIntermediates = "";
  }

  private startCsi(timestamp: number): void {
    this.startSequence("csi", timestamp);
  }

  private startString(kind: InputParserStringKind, timestamp: number): void {
    this.startSequence(kind, timestamp);
    this.#sequenceKind = kind;
  }

  private startPaste(): void {
    this.#state = "paste";
    this.#sequenceStartedAt = this.#lastTimestamp;
    this.#sequenceBytes = PASTE_START.length;
    this.#sequenceKind = null;
    this.#pasteBytes = [];
    this.#pasteCandidate = [];
  }

  private recordSequenceByte(): boolean {
    this.#sequenceBytes += 1;
    const limit = this.sequenceLimit();
    if (this.#sequenceBytes <= limit) return true;
    this.emitError(
      "SYTUI_INPUT_LIMIT_EXCEEDED",
      "resource-limit",
      "rejected",
      "after-correction",
      [`at most ${limit} sequence bytes`],
      [this.#state],
      "discard the oversized sequence and retry with bounded input",
    );
    this.abortPending();
    return false;
  }

  private sequenceLimit(): number {
    switch (this.#state) {
      case "csi":
        return Math.min(this.#limits.maxSequenceBytes, this.#limits.maxCsiBytes);
      case "osc":
        return Math.min(this.#limits.maxSequenceBytes, this.#limits.maxOscBytes);
      case "dcs":
        return Math.min(this.#limits.maxSequenceBytes, this.#limits.maxDcsBytes);
      case "apc":
        return Math.min(this.#limits.maxSequenceBytes, this.#limits.maxApcBytes);
      case "ground":
      case "escape":
      case "ss3":
      case "string-escape":
      case "discard":
      case "discard-escape":
      case "paste":
      case "paste-discard":
        return this.#limits.maxSequenceBytes;
    }
  }

  private appendStringByte(byte: number): boolean {
    const limit =
      this.#sequenceKind === "osc"
        ? this.#limits.maxOscBytes
        : this.#sequenceKind === "dcs"
          ? this.#limits.maxDcsBytes
          : this.#limits.maxApcBytes;
    if (this.#stringBytes.length >= limit) return false;
    this.#stringBytes.push(byte);
    return true;
  }

  private appendPasteByte(byte: number): boolean {
    if (this.#pasteBytes.length >= this.#limits.maxPasteBytes) return false;
    this.#pasteBytes.push(byte);
    return true;
  }

  private finishUtf8(): void {
    const text = decodeUtf8(this.#utf8Bytes);
    this.#utf8Bytes = [];
    this.#utf8Expected = 0;
    if (text === null) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_UTF8",
        "invalid-input",
        "rejected",
        "after-correction",
        ["well-formed UTF-8"],
        ["malformed UTF-8"],
        "replace or remove the malformed UTF-8 sequence",
      );
      return;
    }
    this.appendText(text);
  }

  private emitMalformedUtf8(): boolean {
    this.emitError(
      "SYTUI_INPUT_MALFORMED_UTF8",
      "invalid-input",
      "rejected",
      "after-correction",
      ["UTF-8 leading byte"],
      ["malformed UTF-8"],
      "replace or remove the malformed UTF-8 byte",
    );
    return true;
  }

  private appendText(text: string): void {
    const bytes = utf8ByteLength(text);
    if (bytes > this.#limits.maxTextBytes) {
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.#limits.maxTextBytes} text bytes per event`],
        ["text"],
        "split text into bounded input chunks",
      );
      return;
    }
    if (this.#textBytes + bytes > this.#limits.maxTextBytes) this.flushText();
    this.#text += text;
    this.#textBytes += bytes;
  }

  private flushText(): void {
    if (this.#text.length === 0) return;
    const text = this.#text;
    this.#text = "";
    this.#textBytes = 0;
    this.pushEvent({ type: "text", text, routeGeneration: this.#routeGeneration });
  }

  private emitKey(key: string, modifiers: readonly InputModifier[]): boolean {
    this.flushText();
    return this.pushEvent({
      type: "key",
      key,
      modifiers: Object.freeze([...modifiers]),
      routeGeneration: this.#routeGeneration,
    });
  }

  private emitControl(
    kind: InputControlEvent["kind"],
    command: string,
    recognized: boolean,
  ): boolean {
    this.flushText();
    return this.pushEvent({
      type: "control",
      kind,
      command,
      recognized,
      routeGeneration: this.#routeGeneration,
    });
  }

  private emitError(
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
      routeGeneration: this.#routeGeneration,
    });
  }

  private pushEvent(event: InputParserEvent): boolean {
    if (event.type !== "error" && this.#events.length >= this.#limits.maxEventsPerFeed - 1) {
      this.#eventLimitReached = true;
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.#limits.maxEventsPerFeed} events per feed`],
        ["event stream"],
        "split the input into smaller event-producing chunks",
      );
      this.abortPending();
      return false;
    }
    if (this.#events.length >= this.#limits.maxEventsPerFeed) {
      this.abortPending();
      return false;
    }
    this.#events.push(Object.freeze(event));
    return true;
  }

  private abortPending(): void {
    this.#state = "ground";
    this.#sequenceKind = null;
    this.#sequenceStartedAt = undefined;
    this.#sequenceBytes = 0;
    this.#stringBytes = [];
    this.#csiParameters = "";
    this.#csiIntermediates = "";
    this.#pasteBytes = [];
    this.#pasteCandidate = [];
    this.#utf8Bytes = [];
    this.#utf8Expected = 0;
  }

  private hasPendingSequence(): boolean {
    return this.#state !== "ground" || this.#utf8Bytes.length > 0;
  }
}

const INPUT_SIGNALS: readonly InputParserSignal[] = Object.freeze([
  "interrupt",
  "terminate",
  "quit",
  "hangup",
  "suspend",
  "window-change",
]);

const INPUT_LIMIT_KEYS = [
  "maxInputBytes",
  "maxEventsPerFeed",
  "maxSequenceBytes",
  "maxCsiBytes",
  "maxOscBytes",
  "maxDcsBytes",
  "maxApcBytes",
  "maxPasteBytes",
  "maxTextBytes",
  "maxUtf8Bytes",
  "sequenceTimeoutMs",
] as const satisfies readonly (keyof InputParserLimits)[];

function normalizeLimits(
  overrides: Readonly<Partial<InputParserLimits>>,
): Readonly<InputParserLimits> {
  const limits: MutableLimits = { ...DEFAULT_INPUT_PARSER_LIMITS };
  for (const key of INPUT_LIMIT_KEYS) {
    const value = overrides[key];
    if (value !== undefined) limits[key] = value;
  }
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new InputParserConfigurationError(`${key} must be a positive safe integer`);
    }
  }
  if (limits.maxEventsPerFeed < 2) {
    throw new InputParserConfigurationError("maxEventsPerFeed must leave room for a limit error");
  }
  if (limits.maxUtf8Bytes !== 4) {
    throw new InputParserConfigurationError("maxUtf8Bytes must remain 4 for Unicode scalar values");
  }
  if (limits.maxInputBytes > 4_194_304 || limits.maxPasteBytes > 4_194_304) {
    throw new InputParserConfigurationError(
      "input and paste limits exceed the hard safety ceiling",
    );
  }
  return Object.freeze(limits);
}

function validateRouteGeneration(value: string): string {
  if (value.length === 0 || value.length > MAX_ROUTE_GENERATION_LENGTH) {
    throw new InputParserConfigurationError("route generation must be bounded and non-empty");
  }
  return value;
}

function inputLength(input: Uint8Array | string): number {
  return typeof input === "string" ? input.length : input.byteLength;
}

function toInputBytes(input: Uint8Array | string, maxBytes: number): Uint8Array | null {
  if (inputLength(input) > maxBytes) return null;
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return bytes.byteLength <= maxBytes ? bytes : null;
}

function boundedAdd(current: number, increment: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, current + increment);
}

function isDimension(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_COORDINATE;
}

function isUtf8Continuation(byte: number): boolean {
  return byte >= 0x80 && byte <= 0xbf;
}

function utf8ExpectedLength(byte: number): number {
  if (byte >= 0xc2 && byte <= 0xdf) return 2;
  if (byte >= 0xe0 && byte <= 0xef) return 3;
  if (byte >= 0xf0 && byte <= 0xf4) return 4;
  return 0;
}

function decodeUtf8(bytes: readonly number[]): string | null {
  let output = "";
  for (let index = 0; index < bytes.length; index += 1) {
    const first = bytes[index];
    if (first === undefined) return null;
    const length = utf8ExpectedLength(first);
    if (length === 0) {
      if (first < 0x80) {
        output += String.fromCharCode(first);
        continue;
      }
      return null;
    }
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const fourth = bytes[index + 3];
    if (second === undefined || !isUtf8Continuation(second)) return null;
    if (length >= 3 && (third === undefined || !isUtf8Continuation(third))) return null;
    if (length === 4 && (fourth === undefined || !isUtf8Continuation(fourth))) return null;
    const thirdByte = third ?? 0;
    const fourthByte = fourth ?? 0;
    const codePoint =
      length === 2
        ? ((first & 0x1f) << 6) | (second & 0x3f)
        : length === 3
          ? ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (thirdByte & 0x3f)
          : ((first & 0x07) << 18) |
            ((second & 0x3f) << 12) |
            ((thirdByte & 0x3f) << 6) |
            (fourthByte & 0x3f);
    if (
      (length === 2 && codePoint < 0x80) ||
      (length === 3 && codePoint < 0x800) ||
      (length === 4 && codePoint < 0x10000) ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return null;
    }
    output += String.fromCodePoint(codePoint);
    index += length - 1;
  }
  return output;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function safePayload(bytes: readonly number[]): string {
  let output = "";
  for (const byte of bytes) {
    if (byte >= 0x20 && byte <= 0x7e && byte !== ESC) output += String.fromCharCode(byte);
    else if (byte === 0x09) output += "\\t";
    else output += `\\x${byte.toString(16).padStart(2, "0")}`;
  }
  return output;
}

function sameBytes(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < right.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function isPrefix(candidate: readonly number[], pattern: readonly number[]): boolean {
  if (candidate.length > pattern.length) return false;
  for (let index = 0; index < candidate.length; index += 1) {
    if (candidate[index] !== pattern[index]) return false;
  }
  return true;
}

function parseCsi(value: string): ParsedCsi {
  let privateMarker: string | null = null;
  let parameters = value;
  const first = parameters[0];
  if (first === "?" || first === ">" || first === "<" || first === "=") {
    privateMarker = first;
    parameters = parameters.slice(1);
  }
  if (parameters.length === 0) return { privateMarker, parameters: [], valid: true };
  const parts = parameters.split(";");
  const parsed: (number | null)[] = [];
  for (const part of parts) {
    if (part.length === 0) {
      parsed.push(null);
      continue;
    }
    let number = 0;
    for (const character of part) {
      if (character < "0" || character > "9")
        return { privateMarker, parameters: [], valid: false };
      number = number * 10 + Number(character);
      if (!Number.isSafeInteger(number) || number > MAX_COORDINATE) {
        return { privateMarker, parameters: [], valid: false };
      }
    }
    parsed.push(number);
  }
  return { privateMarker, parameters: parsed, valid: true };
}

function csiKey(final: string): string | null {
  switch (final) {
    case "A":
      return "up";
    case "B":
      return "down";
    case "C":
      return "right";
    case "D":
      return "left";
    case "H":
      return "home";
    case "F":
      return "end";
    case "Z":
      return "tab";
    default:
      return null;
  }
}

function ss3Key(final: string): string | null {
  switch (final) {
    case "A":
      return "up";
    case "B":
      return "down";
    case "C":
      return "right";
    case "D":
      return "left";
    case "F":
      return "end";
    case "H":
      return "home";
    case "P":
      return "f1";
    case "Q":
      return "f2";
    case "R":
      return "f3";
    case "S":
      return "f4";
    default:
      return null;
  }
}

function tildeKey(value: number | null): string | null {
  switch (value) {
    case null:
      return null;
    case 1:
    case 7:
      return "home";
    case 2:
      return "insert";
    case 3:
      return "delete";
    case 4:
    case 8:
      return "end";
    case 5:
      return "pageup";
    case 6:
      return "pagedown";
    case 11:
      return "f1";
    case 12:
      return "f2";
    case 13:
      return "f3";
    case 14:
      return "f4";
    case 15:
      return "f5";
    case 17:
      return "f6";
    case 18:
      return "f7";
    case 19:
      return "f8";
    case 20:
      return "f9";
    case 21:
      return "f10";
    case 23:
      return "f11";
    case 24:
      return "f12";
    default:
      return null;
  }
}

function modifiersFromCsi(parameters: readonly (number | null)[]): readonly InputModifier[] {
  const code = parameters.length > 1 ? parameters[1] : null;
  return modifiersFromCode(code);
}

function modifiersFromCode(code: number | null): readonly InputModifier[] {
  if (code === null || code <= 1) return Object.freeze([]);
  const mask = code - 1;
  const modifiers: InputModifier[] = [];
  if ((mask & 1) !== 0) modifiers.push("shift");
  if ((mask & 2) !== 0) modifiers.push("alt");
  if ((mask & 4) !== 0) modifiers.push("ctrl");
  if ((mask & 8) !== 0) modifiers.push("meta");
  return Object.freeze(modifiers);
}

function parseMouse(parameters: readonly (number | null)[]): MouseData | null {
  if (parameters.length < 3) return null;
  const code = parameters[0];
  const column = parameters[1];
  const row = parameters[2];
  if (code === null || column === null || row === null) return null;
  if (column < 1 || row < 1 || column > MAX_COORDINATE || row > MAX_COORDINATE) return null;
  return { code, column, row };
}

function mouseModifiers(code: number): readonly InputModifier[] {
  const modifiers: InputModifier[] = [];
  if ((code & 4) !== 0) modifiers.push("shift");
  if ((code & 8) !== 0) modifiers.push("alt");
  if ((code & 16) !== 0) modifiers.push("ctrl");
  return Object.freeze(modifiers);
}

function mouseButton(code: number): InputMouseButton {
  switch (code) {
    case 0:
      return "primary";
    case 1:
      return "middle";
    case 2:
      return "secondary";
    default:
      return "none";
  }
}

export { ModeLeaseError, ModeLeaseManager, NOOP_MODE_CONTROLLER } from "./mode-lease.ts";
export type {
  ModeController,
  ModeLeaseErrorCode,
  ModeLeaseRecord,
  ModeLeaseRequest,
  ModeLeaseResult,
  ModeLeaseSnapshot,
  ModeLeaseState,
  ModeLeaseToken,
  ModePriorState,
  ModeRestoreReport,
  ModeSurfaceKind,
  TerminalMode,
} from "./mode-lease.ts";
export { SerializedWriter, WriterError, DEFAULT_WRITER_LIMITS } from "./writer.ts";
export type {
  WriterErrorCode,
  WriterLimits,
  WriterOutcome,
  WriterReceipt,
  WriterSink,
  WriterSnapshot,
  WriterState,
  WriterSubmission,
  WriterWriteResult,
  WriterWriteStatus,
} from "./writer.ts";
export { TerminalSession, TerminalSessionError } from "./session.ts";
export type {
  SessionCloseReport,
  SessionOutput,
  SessionOutputReceipt,
  SessionParser,
  SessionRecoveryState,
  TerminalSessionErrorCode,
  TerminalSessionOptions,
  TerminalSessionSnapshot,
  TerminalSessionState,
} from "./session.ts";
export { EncoderInputError, encodeTerminalTransaction, resolveEncoderProfile } from "./encoder.ts";
export type {
  EncoderErrorCode,
  EncoderProfile,
  ResolvedEncoderProfile,
  TerminalEncoderInput,
} from "./encoder.ts";
export { CapabilityLedger, CapabilityLedgerError } from "./capability.ts";
export type {
  CapabilityEvidenceSource,
  CapabilityLedgerErrorCode,
  CapabilityLedgerOptions,
  CapabilityLedgerRecord,
  CapabilityLedgerSnapshot,
  CapabilityModeState,
  CapabilityObservation,
  CapabilityObservationOutcome,
  CapabilityObservationReceipt,
  CapabilityRecognition,
  CapabilityState,
} from "./capability.ts";
export { ProbeBroker, ProbeBrokerError } from "./probe.ts";
export type {
  ActiveProbeSnapshot,
  CapabilityProbe,
  ProbeAdvanceOutcome,
  ProbeAdvanceReceipt,
  ProbeBrokerErrorCode,
  ProbeBrokerOptions,
  ProbeBrokerSnapshot,
  ProbeLifecycleScheduler,
  ProbeLifecycleTimer,
  ProbeLeaseContext,
  ProbeParserLeaseController,
  ProbeParserLeaseToken,
  ProbeQuerySink,
  ProbeReplyEnvelope,
  ProbeReplyOutcome,
  ProbeReplyReceipt,
  ProbeResolution,
  ProbeStartOutcome,
  ProbeStartReceipt,
  TerminalProbeQuery,
} from "./probe.ts";
export { NodeTerminalHost, NodeTerminalHostError } from "./host-node.ts";
export type {
  NodeHostClock,
  NodeHostCloseReport,
  NodeHostReadReceipt,
  NodeHostTeardownIssue,
  NodeHostTeardownScheduler,
  NodeHostTeardownStage,
  NodeHostTeardownStep,
  NodeHostTeardownTimer,
  NodeHostWriteReceipt,
  NodeTerminalHandle,
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
  NodeTerminalHandleReadResult,
  NodeTerminalHostErrorCode,
  NodeTerminalHostOptions,
  NodeTerminalHostSnapshot,
  NodeTerminalHostState,
} from "./host-node.ts";
export { InputInteractionHost } from "./interaction-host.ts";
export type {
  InputInteractionArtifactPreparation,
  InputInteractionArtifactLimits,
  InputInteractionArtifactSnapshot,
  InputInteractionCommandHandler,
  InputInteractionArtifacts,
  InputInteractionHandlerResult,
  InputInteractionHostOptions,
  InputInteractionHostSnapshot,
  InputInteractionKeyHandler,
  InputInteractionPasteHandler,
  InputInteractionParent,
  InputInteractionReceipt,
  InputInteractionRoute,
  InputInteractionTextHandler,
  InputInteractionViewport,
} from "./interaction-host.ts";
export { TerminalApp, TerminalAppError, createTerminalApp, runTerminalApp } from "./app.ts";
export type {
  TerminalAppErrorCode,
  TerminalAppOptions,
  TerminalAppRenderOutput,
  TerminalAppRenderContext,
  TerminalAppRenderResult,
  TerminalAppRenderReason,
  TerminalAppRunReceipt,
  TerminalAppSnapshot,
  TerminalAppState,
  TerminalAppStepReceipt,
} from "./app.ts";
export { CONPTY_ADAPTER, POSIX_TTY_ADAPTER, PlatformAdapterError } from "./platform-adapter.ts";
export type {
  ConptyAnsiVtProfile,
  ConptyBuildConfiguration,
  ConptyOpenPlan,
  ConptyRouteConfiguration,
  ConptyTeardownConfiguration,
  ConptyTeardownPlan,
  PlatformAdapter,
  PlatformAdapterAccepted,
  PlatformAdapterErrorCode,
  PlatformAdapterKind,
  PlatformAdapterValidation,
  PlatformAdapterVersion,
  PlatformConfigurationRevision,
  PlatformOpenPlan,
  PlatformRouteConfiguration,
  PlatformTeardownPlan,
  PlatformTerminalProfile,
  PosixTtyOpenPlan,
  PosixTtyProfile,
  PosixTtyRouteConfiguration,
  PosixTtyTeardownPlan,
} from "./platform-adapter.ts";
export {
  AccessibilityNativeHost,
  AccessibilityNativeHostError,
  createAccessibilityNativeHost,
  createOptionalAccessibilityHost,
} from "./accessibility-host.ts";
export type {
  AccessibilityHostAvailable,
  AccessibilityHostUnavailable,
  AccessibilityHostUnavailableReason,
  AccessibilityNativeHostErrorCode,
  AccessibilityNativeHostOptions,
  AccessibilityNativeHostResult,
  AccessibilityNativeHostTransport,
  OptionalAccessibilityHostResult,
} from "./accessibility-host.ts";
export {
  StdioTerminalHandle,
  createStdioTerminal,
  createStdioTerminalHandle,
  createStdioWriter,
} from "./stdio.ts";
export type {
  StdioInputStream,
  StdioOutputStream,
  StdioTerminal,
  StdioTerminalOptions,
} from "./stdio.ts";
