import {
  type InputControlEvent,
  type InputParserErrorCode,
  type InputParserErrorEvent,
  type InputMouseButton,
  type InputMouseAction,
  type InputModifier,
  type InputParserState,
  type InputParserStringKind,
} from "./input-parser-types.ts";
import {
  PASTE_END,
  PASTE_START,
  csiKey,
  csiModifiers,
  decodeUtf8,
  isUtf8Continuation,
  isPrefix,
  kittyKey,
  modifyOtherKeys,
  mouseButton,
  mouseModifiers,
  parseCsi,
  parseMouse,
  safePayload,
  sameBytes,
  ss3Key,
  tildeKey,
  utf8ExpectedLength,
  utf8ByteLength,
  type MouseData,
} from "./input-parser-utils.ts";
import { InputParserBase } from "./input-parser-base.ts";

function acceptsLegacyModifierShape(
  subparameters: readonly (readonly (number | null)[])[],
): boolean {
  return (
    subparameters.length <= 2 &&
    subparameters.every((field, index) => index === 1 || field.length === 1)
  );
}

function acceptsSimpleCsiShape(subparameters: readonly (readonly (number | null)[])[]): boolean {
  return subparameters.every((field) => field.length === 1);
}

function acceptsSingleCsiParameter(
  subparameters: readonly (readonly (number | null)[])[],
): boolean {
  return subparameters.length === 1 && acceptsSimpleCsiShape(subparameters);
}

const ESC = 0x1b;
const BEL = 0x07;
const ST = 0x5c;
const CSI = 0x5b;
const OSC = 0x5d;
const DCS = 0x50;
const APC = 0x5f;

type SequenceState = Exclude<InputParserState, "ground" | "paste" | "paste-discard">;

export class InputParser extends InputParserBase {
  protected override emitError(
    code: InputParserErrorCode,
    errorClass: InputParserErrorEvent["class"],
    terminalOutcome: InputParserErrorEvent["terminalOutcome"],
    retryability: InputParserErrorEvent["retryability"],
    expected: readonly string[],
    received: readonly string[],
    remedy: string,
  ): void {
    // Error events also consume the feed budget; stop malformed-input floods from queuing unbounded pending errors.
    if (this.events.length >= this.parserLimits.maxEventsPerFeed) {
      this.eventLimitReached = true;
    }
    super.emitError(code, errorClass, terminalOutcome, retryability, expected, received, remedy);
  }

  protected processByte(byte: number, timestamp: number): boolean {
    if (this.consumeTimeoutRecoveryByte(byte)) return true;
    if (this.state === "paste") return this.processPasteByte(byte);
    if (this.state === "paste-discard") return this.processPasteDiscardByte(byte);
    if (this.state === "x10-mouse") return this.processX10MouseByte(byte);
    if (this.state === "discard" || this.state === "discard-escape") {
      return this.processDiscardByte(byte);
    }
    if (this.utf8Bytes.length > 0) {
      if (isUtf8Continuation(byte)) {
        this.utf8Bytes.push(byte);
        if (this.utf8Bytes.length === this.utf8Expected) this.finishUtf8();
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
      this.utf8Bytes = [];
      this.utf8Expected = 0;
    }

    switch (this.state) {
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
      this.utf8Bytes = [byte];
      this.utf8Expected = expected;
      this.sequenceStartedAt = timestamp;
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
      this.state = "ss3";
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
      this.csiParameters += String.fromCharCode(byte);
      if (this.csiParameters.length <= this.parserLimits.maxCsiBytes) return true;
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.parserLimits.maxCsiBytes} CSI parameter bytes`],
        ["csi"],
        "discard the oversized CSI sequence and retry with bounded input",
      );
      this.abortPending();
      return false;
    }
    if (byte >= 0x20 && byte <= 0x2f) {
      this.csiIntermediates += String.fromCharCode(byte);
      if (this.csiIntermediates.length <= this.parserLimits.maxCsiBytes) return true;
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.parserLimits.maxCsiBytes} CSI intermediate bytes`],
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
      this.state === "osc" || this.state === "dcs" || this.state === "apc" ? this.state : null;
    if (kind === null) return true;
    if (byte === ESC) {
      this.state = "string-escape";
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
      this.state = "discard";
    }
    return true;
  }

  private processStringEscapeByte(byte: number): boolean {
    if (!this.recordSequenceByte()) return false;
    if (byte === ST) {
      this.finishString();
      return true;
    }
    const kind = this.sequenceKind;
    this.state = kind ?? "ground";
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
      this.state = "discard";
    }
    return true;
  }

  private processDiscardByte(byte: number): boolean {
    if (this.state === "discard-escape") {
      if (byte === ST) this.abortPending();
      else this.state = byte === ESC ? "discard-escape" : "discard";
      return true;
    }
    if (byte === 0x9c) {
      this.abortPending();
      return true;
    }
    if (this.sequenceKind === "osc" && byte === BEL) {
      this.abortPending();
      return true;
    }
    if (byte === ESC) this.state = "discard-escape";
    return true;
  }

  private processPasteByte(byte: number): boolean {
    this.pasteCandidate.push(byte);
    if (sameBytes(this.pasteCandidate, PASTE_END)) {
      const text = decodeUtf8(this.pasteBytes);
      this.abortPending();
      if (text === null) return this.emitMalformedUtf8();
      return this.pushEvent({ type: "paste", text, routeGeneration: this.routeGeneration });
    }
    if (isPrefix(this.pasteCandidate, PASTE_END)) return true;
    while (this.pasteCandidate.length > 0 && !isPrefix(this.pasteCandidate, PASTE_END)) {
      const next = this.pasteCandidate.shift();
      if (next === undefined || !this.appendPasteByte(next)) {
        this.emitError(
          "SYTUI_INPUT_LIMIT_EXCEEDED",
          "resource-limit",
          "rejected",
          "after-correction",
          [`at most ${this.parserLimits.maxPasteBytes} paste bytes`],
          ["bracketed paste"],
          "discard the paste and retry with a smaller payload",
        );
        this.state = "paste-discard";
        this.pasteCandidate = [];
        return true;
      }
    }
    return true;
  }

  private processPasteDiscardByte(byte: number): boolean {
    this.pasteCandidate.push(byte);
    if (sameBytes(this.pasteCandidate, PASTE_END)) {
      this.abortPending();
      return true;
    }
    while (this.pasteCandidate.length > 0 && !isPrefix(this.pasteCandidate, PASTE_END)) {
      this.pasteCandidate.shift();
    }
    return true;
  }

  private finishCsi(final: string): boolean {
    const rawParameters = this.csiParameters;
    const parsed = parseCsi(rawParameters);
    const intermediates = this.csiIntermediates;
    const parameters = parsed.parameters;
    this.abortPending();
    if (!parsed.valid || intermediates.length > 0) {
      return this.emitControl("csi", final, false);
    }
    if (final === "I" && parameters.length === 0) {
      return this.pushEvent({
        type: "focus",
        focused: true,
        routeGeneration: this.routeGeneration,
      });
    }
    if (final === "O" && parameters.length === 0) {
      return this.pushEvent({
        type: "focus",
        focused: false,
        routeGeneration: this.routeGeneration,
      });
    }
    const mouseResult = this.finishCsiMouse(
      final,
      parsed.privateMarker,
      parameters,
      parsed.subparameters,
    );
    if (mouseResult !== null) return mouseResult;
    if (final === "~") {
      const value = parameters[0];
      if (acceptsSingleCsiParameter(parsed.subparameters)) {
        if (value === 200) {
          this.startPaste();
          return true;
        }
        if (value === 201) return this.emitControl("csi", "201~", false);
      }
      const modifiedKey = modifyOtherKeys(parameters, parsed.subparameters);
      if (modifiedKey !== null) {
        return this.emitKey(modifiedKey.key, modifiedKey.modifiers);
      }
      const key = tildeKey(value);
      if (key !== null && acceptsLegacyModifierShape(parsed.subparameters)) {
        const modifierDetails = csiModifiers(parameters, parsed.subparameters);
        if (modifierDetails === null) return this.emitControl("csi", final, false);
        return this.emitKey(key, modifierDetails.modifiers, modifierDetails.eventType);
      }
    }
    if (final === "u" && parsed.privateMarker === null) {
      const key = kittyKey(parameters, parsed.subparameters);
      if (key !== null) {
        return this.emitKey(key.key, key.modifiers, key.eventType, key);
      }
    }
    const key = csiKey(final);
    if (key !== null && acceptsLegacyModifierShape(parsed.subparameters)) {
      const modifierDetails = csiModifiers(parameters, parsed.subparameters);
      if (modifierDetails === null) return this.emitControl("csi", final, false);
      const modifiers = modifierDetails.modifiers;
      if (key === "tab" && (parameters.length === 0 || modifiers.includes("shift"))) {
        return this.emitKey(
          "previous",
          modifiers.filter((modifier) => modifier !== "shift"),
          modifierDetails.eventType,
        );
      }
      return this.emitKey(key, modifiers, modifierDetails.eventType);
    }
    if (
      (final === "c" || final === "n" || final === "R") &&
      acceptsSimpleCsiShape(parsed.subparameters)
    ) {
      return this.pushEvent({
        type: "reply",
        kind: "csi",
        command: final,
        payload: parsed.privateMarker === null ? rawParameters : rawParameters.slice(1),
        routeGeneration: this.routeGeneration,
      });
    }
    return this.emitControl("csi", final, false);
  }

  private finishCsiMouse(
    final: string,
    privateMarker: string | null,
    parameters: readonly (number | null)[],
    subparameters: readonly (readonly (number | null)[])[],
  ): boolean | null {
    if (final !== "M" && final !== "m") return null;
    if (subparameters.some((field) => field.length !== 1)) return null;
    if (final === "M" && privateMarker === null && parameters.length === 0) {
      this.startSequence("x10-mouse", this.lastTimestamp);
      return true;
    }
    const mouse = privateMarker === "<" ? parseMouse(parameters) : null;
    return mouse === null ? null : this.emitMouse(mouse, final === "m");
  }

  private processX10MouseByte(byte: number): boolean {
    if (!this.recordSequenceByte()) return false;
    if (byte < 0x20) {
      this.emitError(
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "invalid-input",
        "rejected",
        "after-correction",
        ["X10 mouse payload bytes"],
        ["control byte"],
        "discard the malformed X10 mouse report",
      );
      this.abortPending();
      return true;
    }
    this.x10MouseBytes.push(byte);
    if (this.x10MouseBytes.length < 3) return true;
    const [codeByte, columnByte, rowByte] = this.x10MouseBytes;
    this.abortPending();
    if (codeByte === undefined || columnByte === undefined || rowByte === undefined) return true;
    const code = codeByte - 0x20;
    const column = columnByte - 0x20;
    const row = rowByte - 0x20;
    if (column < 1 || row < 1) {
      return this.emitControl("csi", "M", false);
    }
    return this.emitMouse({ code, column, row }, (code & 3) === 3 && (code & 32) === 0);
  }

  private finishString(): void {
    const kind = this.sequenceKind;
    const bytes = this.stringBytes;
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
      routeGeneration: this.routeGeneration,
    });
  }

  private emitMouse(mouse: MouseData, release: boolean): boolean {
    const modifiers = mouseModifiers(mouse.code);
    const motion = (mouse.code & 32) !== 0;
    const wheelCode = mouse.code & 64;
    const buttonCode = mouse.code & 3;
    let action: InputMouseAction;
    let button: InputMouseButton;
    let deltaColumn: -1 | 0 | 1 | undefined;
    let delta: -1 | 0 | 1 = 0;
    if (wheelCode !== 0) {
      action = "wheel";
      button = "none";
      if (buttonCode === 2 || buttonCode === 3) {
        deltaColumn = buttonCode === 2 ? -1 : 1;
      } else {
        delta = buttonCode === 0 ? -1 : 1;
      }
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
      ...(deltaColumn === undefined ? {} : { deltaColumn }),
      delta,
      modifiers,
      routeGeneration: this.routeGeneration,
    });
  }

  private startSequence(state: SequenceState, timestamp: number): void {
    this.state = state;
    this.sequenceStartedAt = timestamp;
    this.sequenceBytes = 1;
    this.sequenceKind = null;
    this.stringBytes = [];
    this.csiParameters = "";
    this.csiIntermediates = "";
    this.x10MouseBytes = [];
  }

  private startCsi(timestamp: number): void {
    this.startSequence("csi", timestamp);
  }

  private startString(kind: InputParserStringKind, timestamp: number): void {
    this.startSequence(kind, timestamp);
    this.sequenceKind = kind;
  }

  private startPaste(): void {
    this.state = "paste";
    this.sequenceStartedAt = this.lastTimestamp;
    this.sequenceBytes = PASTE_START.length;
    this.sequenceKind = null;
    this.pasteBytes = [];
    this.pasteCandidate = [];
  }

  private recordSequenceByte(): boolean {
    this.sequenceBytes += 1;
    const limit = this.sequenceLimit();
    if (this.sequenceBytes <= limit) return true;
    this.emitError(
      "SYTUI_INPUT_LIMIT_EXCEEDED",
      "resource-limit",
      "rejected",
      "after-correction",
      [`at most ${limit} sequence bytes`],
      [this.state],
      "discard the oversized sequence and retry with bounded input",
    );
    this.abortPending();
    return false;
  }

  private sequenceLimit(): number {
    switch (this.state) {
      case "csi":
        return Math.min(this.parserLimits.maxSequenceBytes, this.parserLimits.maxCsiBytes);
      case "x10-mouse":
        return this.parserLimits.maxSequenceBytes;
      case "osc":
        return Math.min(this.parserLimits.maxSequenceBytes, this.parserLimits.maxOscBytes);
      case "dcs":
        return Math.min(this.parserLimits.maxSequenceBytes, this.parserLimits.maxDcsBytes);
      case "apc":
        return Math.min(this.parserLimits.maxSequenceBytes, this.parserLimits.maxApcBytes);
      case "ground":
      case "escape":
      case "ss3":
      case "string-escape":
      case "discard":
      case "discard-escape":
      case "paste":
      case "paste-discard":
        return this.parserLimits.maxSequenceBytes;
    }
  }

  private appendStringByte(byte: number): boolean {
    const limit =
      this.sequenceKind === "osc"
        ? this.parserLimits.maxOscBytes
        : this.sequenceKind === "dcs"
          ? this.parserLimits.maxDcsBytes
          : this.parserLimits.maxApcBytes;
    if (this.stringBytes.length >= limit) return false;
    this.stringBytes.push(byte);
    return true;
  }

  private appendPasteByte(byte: number): boolean {
    if (this.pasteBytes.length >= this.parserLimits.maxPasteBytes) return false;
    this.pasteBytes.push(byte);
    return true;
  }

  private finishUtf8(): void {
    const text = decodeUtf8(this.utf8Bytes);
    this.utf8Bytes = [];
    this.utf8Expected = 0;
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
    if (bytes > this.parserLimits.maxTextBytes) {
      this.emitError(
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "resource-limit",
        "rejected",
        "after-correction",
        [`at most ${this.parserLimits.maxTextBytes} text bytes per event`],
        ["text"],
        "split text into bounded input chunks",
      );
      return;
    }
    if (this.textBytes + bytes > this.parserLimits.maxTextBytes) this.flushText();
    this.text += text;
    this.textBytes += bytes;
  }

  protected flushText(): void {
    if (this.text.length === 0) return;
    const text = this.text;
    this.text = "";
    this.textBytes = 0;
    this.pushEvent({ type: "text", text, routeGeneration: this.routeGeneration });
  }

  private emitKey(
    key: string,
    modifiers: readonly InputModifier[],
    eventType: "press" | "repeat" | "release" = "press",
    metadata: Readonly<{
      readonly shiftedKey?: string;
      readonly baseLayoutKey?: string;
      readonly text?: string;
    }> = {},
  ): boolean {
    this.flushText();
    return this.pushEvent({
      type: "key",
      key,
      modifiers: Object.freeze([...modifiers]),
      ...(eventType === "press" ? {} : { eventType }),
      ...(metadata.shiftedKey === undefined ? {} : { shiftedKey: metadata.shiftedKey }),
      ...(metadata.baseLayoutKey === undefined ? {} : { baseLayoutKey: metadata.baseLayoutKey }),
      ...(metadata.text === undefined ? {} : { text: metadata.text }),
      routeGeneration: this.routeGeneration,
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
      routeGeneration: this.routeGeneration,
    });
  }
  protected abortPending(): void {
    this.clearTimeoutRecovery();
    this.state = "ground";
    this.sequenceKind = null;
    this.sequenceStartedAt = undefined;
    this.sequenceBytes = 0;
    this.stringBytes = [];
    this.csiParameters = "";
    this.csiIntermediates = "";
    this.x10MouseBytes = [];
    this.pasteBytes = [];
    this.pasteCandidate = [];
    this.utf8Bytes = [];
    this.utf8Expected = 0;
  }

  protected hasPendingSequence(): boolean {
    return this.state !== "ground" || this.utf8Bytes.length > 0;
  }
}
