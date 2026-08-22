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
export type InputKeyEventType = "press" | "repeat" | "release";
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
  /** Present for Kitty key-report events that are not ordinary presses. */
  readonly eventType?: Exclude<InputKeyEventType, "press">;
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

/**
 * Events emitted by one parser feed, with explicit byte-accounting metadata.
 *
 * The value remains an array for source compatibility with existing event
 * consumers. `remainder` owns a copy of bytes that were not admitted by the
 * feed's event or byte budget; callers can pass it to a later feed without
 * losing a split control sequence.
 */
export interface InputParserFeedResult extends ReadonlyArray<InputParserEvent> {
  /** Alias for the array value, useful when a feed is passed as a receipt. */
  readonly events: readonly InputParserEvent[];
  /** Number of bytes consumed from the supplied input. */
  readonly acceptedBytes: number;
  /** Writer-style spelling of `acceptedBytes`. */
  readonly acceptedByteOffset: number;
  /** Bytes not consumed by this call, in their original order. */
  readonly remainder: Uint8Array;
}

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
export class InputParserConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputParserConfigurationError";
  }
}
