import type { CellFrame } from "@sytui/spec";

const MAX_FRAME_CELLS = 1_000_000;
const MAX_FRAME_SPANS = 1_000_000;
const MAX_FRAME_TEXT = 1_000_000;
const MAX_FRAME_TEXT_BYTES = 4_194_304;
const MAX_FRAME_TABLE_ENTRIES = 65_536;
const TEXT_ENCODER = new TextEncoder();

export interface FrameValidationIssue {
  readonly code:
    | "SYTUI_BOUNDARY_INVALID_UNICODE"
    | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
    | "SYTUI_BOUNDARY_MALFORMED_VALUE";
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

export function validateFrameCollections(
  frame: CellFrame,
  label: string,
): FrameValidationIssue | null {
  if (!Array.isArray(frame.spans) || !Array.isArray(frame.styles) || !Array.isArray(frame.links)) {
    return issue(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      `${label} collection fields as arrays`,
      "malformed frame collections",
      "compose a valid CellFrame before encoding",
    );
  }
  if (frame.columns * frame.rows > MAX_FRAME_CELLS) {
    return issue(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `at most ${MAX_FRAME_CELLS} frame cells`,
      "frame cell budget",
      "reduce the frame dimensions before encoding",
    );
  }
  if (frame.spans.length > MAX_FRAME_SPANS) {
    return issue(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `at most ${MAX_FRAME_SPANS} frame spans`,
      "frame span budget",
      "reduce the frame spans before encoding",
    );
  }
  if (frame.styles.length > MAX_FRAME_TABLE_ENTRIES) {
    return issue(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `at most ${MAX_FRAME_TABLE_ENTRIES} frame styles`,
      "frame style budget",
      "reduce the frame style table before encoding",
    );
  }
  if (frame.links.length > MAX_FRAME_TABLE_ENTRIES) {
    return issue(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `at most ${MAX_FRAME_TABLE_ENTRIES} frame links`,
      "frame link budget",
      "reduce the frame link table before encoding",
    );
  }
  return null;
}

export function validateFrameText(frame: CellFrame): FrameValidationIssue | null {
  let textBytes = 0;
  for (const span of frame.spans) {
    if (typeof span.text !== "string" || span.text.length > MAX_FRAME_TEXT) {
      return issue(
        "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        `span text no longer than ${MAX_FRAME_TEXT} characters`,
        "oversized frame text",
        "reduce the frame text before encoding",
      );
    }
    const spanBytes = TEXT_ENCODER.encode(span.text).byteLength;
    if (spanBytes > MAX_FRAME_TEXT_BYTES - textBytes) {
      return issue(
        "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        `aggregate frame text no larger than ${MAX_FRAME_TEXT_BYTES} bytes`,
        "aggregate frame text",
        "reduce the frame text before encoding",
      );
    }
    textBytes += spanBytes;
    if (hasUnpairedSurrogate(span.text) || hasTerminalControl(span.text)) {
      return issue(
        "SYTUI_BOUNDARY_INVALID_UNICODE",
        "well-formed printable Unicode frame text",
        "malformed or terminal-control text",
        "normalize text before composing the CellFrame",
      );
    }
  }
  return null;
}

function issue(
  code: FrameValidationIssue["code"],
  expected: string,
  received: string,
  remedy: string,
): FrameValidationIssue {
  return { code, expected, received, remedy };
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function hasTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}
