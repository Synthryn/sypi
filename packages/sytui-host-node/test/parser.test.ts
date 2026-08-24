import { describe, expect, it } from "vitest";

import {
  InputParser,
  InputParserConfigurationError,
  type InputParserEvent,
  type InputParserRemainderContinuation,
} from "../src/index.ts";

const escape = String.fromCharCode(0x1b);

function errorCodes(events: readonly InputParserEvent[]): readonly string[] {
  return events.flatMap((event) => (event.type === "error" ? [event.code] : []));
}

function feedOneByteAtATime(input: Uint8Array): readonly InputParserEvent[] {
  const parser = new InputParser();
  const events: InputParserEvent[] = [];
  for (let index = 0; index < input.length; index += 1) {
    events.push(...parser.feed(Uint8Array.of(input[index] ?? 0), { atMs: index + 1 }));
  }
  return events;
}

interface BoundedReplayResult {
  readonly events: readonly InputParserEvent[];
  readonly acceptedBytes: number;
  readonly remainder: Uint8Array;
}

function collectRemainderChunks(
  remainder: Uint8Array,
  continuation: InputParserRemainderContinuation | null,
): readonly Uint8Array[] {
  const chunks: Uint8Array[] = [remainder];
  let next = continuation;
  while (next !== null) {
    const chunk = next.next();
    chunks.push(chunk.bytes);
    next = chunk.continuation;
  }
  return chunks;
}

function replayBoundedRemainder(input: Uint8Array): BoundedReplayResult {
  const parser = new InputParser({ limits: { maxInputBytes: 4 } });
  const events: InputParserEvent[] = [];
  const pending: Uint8Array[] = [input];
  let acceptedBytes = 0;
  let atMs = 0;
  let remainder: Uint8Array = new Uint8Array();
  while (pending.length > 0) {
    const inputChunk = pending.shift();
    if (inputChunk === undefined || inputChunk.byteLength === 0) continue;
    atMs += 1;
    const feed = parser.feed(inputChunk, { atMs });
    events.push(...feed);
    acceptedBytes += feed.acceptedByteOffset;
    const returned = collectRemainderChunks(feed.remainder, feed.remainderContinuation);
    pending.unshift(...returned.filter((chunk) => chunk.byteLength > 0));
    remainder = returned[returned.length - 1] ?? new Uint8Array();
  }
  return { events, acceptedBytes, remainder };
}

function withoutInputLimitErrors(events: readonly InputParserEvent[]): readonly InputParserEvent[] {
  return events.filter(
    (event) => event.type !== "error" || event.code !== "SYTUI_INPUT_LIMIT_EXCEEDED",
  );
}

describe("SyTUI bounded input parser", () => {
  it("admits bounded native touch identity and explicit cancellation", () => {
    const parser = new InputParser();

    expect(
      parser.pointer({
        action: "press",
        atMs: 1,
        button: "primary",
        column: 4,
        contactCount: 1,
        contactPolicy: "single-primary",
        device: "touch",
        isPrimary: true,
        modifiers: [],
        pointerId: 17,
        row: 2,
      }),
    ).toEqual([
      {
        action: "press",
        button: "primary",
        column: 4,
        contactCount: 1,
        contactPolicy: "single-primary",
        delta: 0,
        device: "touch",
        isPrimary: true,
        modifiers: [],
        pointerId: 17,
        row: 2,
        routeGeneration: "0",
        type: "mouse",
      },
    ]);
    expect(
      parser.pointer({
        action: "cancel",
        atMs: 2,
        column: 4,
        device: "touch",
        pointerId: 17,
        row: 2,
      }),
    ).toEqual([
      expect.objectContaining({
        action: "cancel",
        contactPolicy: "single-primary",
        device: "touch",
        pointerId: 17,
        type: "mouse",
      }),
    ]);
  });

  it("rejects unlabelled multi-contact native samples", () => {
    const parser = new InputParser();
    expect(
      parser.pointer({
        action: "press",
        atMs: 1,
        column: 0,
        contactCount: 2,
        row: 0,
      }),
    ).toMatchObject([{ type: "error", code: "SYTUI_INPUT_MALFORMED_CONTROL" }]);
  });

  it("admits a bounded native IME commit without guessing keyboard bytes", () => {
    const parser = new InputParser();

    expect(parser.compositionEnd("再入力", 3, 1)).toEqual([
      {
        type: "text",
        text: "再入力",
        composition: "end",
        compositionCursor: 3,
        routeGeneration: "0",
      },
    ]);
    expect(parser.compositionEnd("bad\ud800", 4, 2)).toMatchObject([
      {
        type: "error",
        code: "SYTUI_INPUT_MALFORMED_CONTROL",
        class: "invalid-input",
      },
    ]);
    expect(parser.compositionEnd("ok", 3, 3)).toMatchObject([
      {
        type: "error",
        code: "SYTUI_INPUT_MALFORMED_CONTROL",
        class: "invalid-input",
      },
    ]);
  });

  it("routes every bounded IME phase with preedit selection metadata", () => {
    const parser = new InputParser();

    expect(
      parser.compositionStart("かな", { cursor: 2, selectionStart: 1, selectionEnd: 2 }, 1),
    ).toEqual([
      {
        type: "text",
        text: "かな",
        preedit: "かな",
        composition: "start",
        compositionCursor: 2,
        selectionStart: 1,
        selectionEnd: 2,
        routeGeneration: "0",
      },
    ]);
    expect(
      parser.compositionUpdate("漢字", { cursor: 2, selectionStart: 0, selectionEnd: 1 }, 2),
    ).toEqual([
      {
        type: "text",
        text: "漢字",
        preedit: "漢字",
        composition: "update",
        compositionCursor: 2,
        selectionStart: 0,
        selectionEnd: 1,
        routeGeneration: "0",
      },
    ]);
    expect(
      parser.compositionEnd("漢字", { cursor: 2, selectionStart: 2, selectionEnd: 2 }, 3),
    ).toEqual([
      {
        type: "text",
        text: "漢字",
        preedit: "漢字",
        composition: "end",
        compositionCursor: 2,
        selectionStart: 2,
        selectionEnd: 2,
        routeGeneration: "0",
      },
    ]);
    expect(parser.compositionCancel(4)).toEqual([]);
  });

  it("cancels an active preedit before suspend and route changes", () => {
    const parser = new InputParser({ routeGeneration: "one" });
    expect(parser.compositionStart("候補", {}, 1)).toHaveLength(1);
    expect(parser.signal("suspend", 2)).toEqual([
      expect.objectContaining({ type: "text", composition: "cancel", text: "" }),
      { type: "signal", signal: "suspend", routeGeneration: "one" },
    ]);
    expect(parser.compositionStart("候補", {}, 3)).toHaveLength(1);
    expect(parser.beginRoute("two", { atMs: 4 })).toEqual([
      expect.objectContaining({ type: "text", composition: "cancel", routeGeneration: "one" }),
    ]);
    expect(parser.eof(5)).toEqual([{ type: "eof", routeGeneration: "two" }]);
  });

  it("rejects malformed composition selection without retaining the phase", () => {
    const parser = new InputParser();
    expect(parser.compositionStart("A😀", { cursor: 2 }, 1)).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_MALFORMED_CONTROL" },
    ]);
    expect(parser.compositionStart("ok", { selectionStart: 2, selectionEnd: 1 }, 2)).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_MALFORMED_CONTROL" },
    ]);
    expect(parser.compositionCancel(3)).toEqual([]);
  });

  it("buffers split UTF-8 and emits text without leaking controls", () => {
    const parser = new InputParser();

    expect(parser.feed(Uint8Array.from([0xe7, 0x95]), { atMs: 1 })).toEqual([]);
    expect(parser.feed(Uint8Array.from([0x8c]), { atMs: 2 })).toEqual([
      { type: "text", text: "界", routeGeneration: "0" },
    ]);
    expect(parser.feed(`${escape}[?25h`, { atMs: 3 })).toEqual([
      {
        type: "control",
        kind: "csi",
        command: "h",
        recognized: false,
        routeGeneration: "0",
      },
    ]);
  });

  it("normalizes split CSI and SS3 keys with modifiers", () => {
    const parser = new InputParser();

    expect(parser.feed(`${escape}[1;5`, { atMs: 1 })).toEqual([]);
    expect(parser.feed("A", { atMs: 2 })).toEqual([
      { type: "key", key: "up", modifiers: ["ctrl"], routeGeneration: "0" },
    ]);
    expect(parser.feed(`${escape}OP`, { atMs: 3 })).toEqual([
      { type: "key", key: "f1", modifiers: [], routeGeneration: "0" },
    ]);
  });

  it("normalizes CSI Shift+Tab as a previous-navigation key", () => {
    const parser = new InputParser();

    expect(parser.feed(`${escape}[Z`, { atMs: 1 })).toEqual([
      { type: "key", key: "previous", modifiers: [], routeGeneration: "0" },
    ]);
    expect(parser.feed(`${escape}[1;2Z`, { atMs: 2 })).toEqual([
      { type: "key", key: "previous", modifiers: [], routeGeneration: "0" },
    ]);
  });

  it("keeps parameterized non-shift Tab as the forward key", () => {
    const parser = new InputParser();

    expect(parser.feed(`${escape}[1Z`, { atMs: 1 })).toEqual([
      { type: "key", key: "tab", modifiers: [], routeGeneration: "0" },
    ]);
  });

  it("decodes common Kitty and xterm modified-key reports", () => {
    const parser = new InputParser();

    expect(parser.feed(`${escape}[57376;3u`, { atMs: 1 })).toEqual([
      { type: "key", key: "f13", modifiers: ["alt"], routeGeneration: "0" },
    ]);
    expect(parser.feed(`${escape}[27;5;9~`, { atMs: 2 })).toEqual([
      { type: "key", key: "tab", modifiers: ["ctrl"], routeGeneration: "0" },
    ]);
    expect(parser.feed(`${escape}[97;5;3u`, { atMs: 3 })).toMatchObject([
      { type: "control", kind: "csi", command: "u", recognized: false },
    ]);
  });

  it("decodes Kitty colon subparameters without conflating modifiers and event type", () => {
    const parser = new InputParser();

    expect(parser.feed(`${escape}[97:65:99;6:2u`, { atMs: 1 })).toEqual([
      {
        type: "key",
        key: "a",
        modifiers: ["shift", "ctrl"],
        eventType: "repeat",
        shiftedKey: "A",
        baseLayoutKey: "c",
        routeGeneration: "0",
      },
    ]);
    expect(parser.feed(`${escape}[57376;9:3u`, { atMs: 2 })).toEqual([
      {
        type: "key",
        key: "f13",
        modifiers: ["meta"],
        eventType: "release",
        routeGeneration: "0",
      },
    ]);
    expect(parser.feed(`${escape}[97;33u`, { atMs: 3 })).toEqual([
      { type: "key", key: "a", modifiers: ["meta"], routeGeneration: "0" },
    ]);
    expect(parser.feed(`${escape}[1;2:3A`, { atMs: 4 })).toEqual([
      {
        type: "key",
        key: "up",
        modifiers: ["shift"],
        eventType: "release",
        routeGeneration: "0",
      },
    ]);
    expect(parser.feed(`${escape}[97;1:1;65:33u`, { atMs: 5 })).toEqual([
      { type: "key", key: "a", modifiers: [], text: "A!", routeGeneration: "0" },
    ]);
  });

  it("preserves AZERTY alternates and associated text across byte splits", () => {
    const input = new TextEncoder().encode(`${escape}[38:49:49;4;49u`);
    const expected = [
      {
        type: "key" as const,
        key: "&",
        modifiers: ["shift", "alt"] as const,
        shiftedKey: "1",
        baseLayoutKey: "1",
        text: "1",
        routeGeneration: "0",
      },
    ];

    expect(new InputParser().feed(input, { atMs: 1 })).toEqual(expected);
    expect(feedOneByteAtATime(input)).toEqual(expected);
  });

  it("accepts associated text with an omitted modifier field", () => {
    const parser = new InputParser();

    expect(parser.feed(`${escape}[97;;97u`, { atMs: 1 })).toEqual([
      {
        type: "key",
        key: "a",
        modifiers: [],
        text: "a",
        routeGeneration: "0",
      },
    ]);
  });

  it("rejects malformed Kitty subparameters instead of guessing", () => {
    const parser = new InputParser();

    for (const sequence of [
      `${escape}[97:65:;2u`,
      `${escape}[97;2:4u`,
      `${escape}[97;2:3:4u`,
      `${escape}[97;17u`,
      `${escape}[<0:1;4;2M`,
      `${escape}[200:1~`,
    ]) {
      expect(parser.feed(sequence, { atMs: 1 })).toMatchObject([
        { type: "control", kind: "csi", recognized: false },
      ]);
    }
  });

  it("keeps Kitty event types stable across every byte split", () => {
    const input = new TextEncoder().encode(`${escape}[97:65:99;6:2u`);
    const expected = new InputParser().feed(input, { atMs: 1 });

    expect(feedOneByteAtATime(input)).toEqual(expected);
  });

  it("preserves control semantics across every byte split", () => {
    const input = new TextEncoder().encode(
      `${escape}[1;5A${escape}OP${escape}[<0;4;2M${escape}]2;title${String.fromCharCode(0x07)}${escape}P1;reply${escape}\\`,
    );
    const expected = new InputParser().feed(input, { atMs: 1 });

    expect(feedOneByteAtATime(input)).toEqual(expected);
  });

  it("normalizes focus and SGR mouse reports with terminal coordinates", () => {
    const parser = new InputParser();
    const events = parser.feed(
      `${escape}[I${escape}[O${escape}[<0;10;4M${escape}[<64;10;4M${escape}[<65;10;4M${escape}[<0;10;4m`,
      { atMs: 1 },
    );

    expect(events.map((event) => event.type)).toEqual([
      "focus",
      "focus",
      "mouse",
      "mouse",
      "mouse",
      "mouse",
    ]);
    expect(events[0]).toMatchObject({ type: "focus", focused: true });
    expect(events[1]).toMatchObject({ type: "focus", focused: false });
    expect(events[2]).toMatchObject({
      type: "mouse",
      action: "press",
      button: "primary",
      column: 9,
      row: 3,
      delta: 0,
    });
    expect(events[3]).toMatchObject({ type: "mouse", action: "wheel", delta: -1, button: "none" });
    expect(events[4]).toMatchObject({ type: "mouse", action: "wheel", delta: 1, button: "none" });
    expect(events[5]).toMatchObject({ type: "mouse", action: "release", button: "primary" });
  });

  it("normalizes SGR horizontal wheel reports without changing vertical deltas", () => {
    const parser = new InputParser();
    const events = parser.feed(
      `${escape}[<64;8;3M${escape}[<65;8;3M${escape}[<66;8;3M${escape}[<67;8;3M`,
      { atMs: 1 },
    );

    expect(events).toMatchObject([
      { type: "mouse", action: "wheel", delta: -1, button: "none" },
      { type: "mouse", action: "wheel", delta: 1, button: "none" },
      { type: "mouse", action: "wheel", delta: 0, deltaColumn: -1, button: "none" },
      { type: "mouse", action: "wheel", delta: 0, deltaColumn: 1, button: "none" },
    ]);
    expect(events[0]).not.toHaveProperty("deltaColumn");
    expect(events[1]).not.toHaveProperty("deltaColumn");
  });

  it("decodes split legacy X10 press, motion, release, and wheel reports", () => {
    const parser = new InputParser();
    const press = Uint8Array.from([escape.charCodeAt(0), 0x5b, 0x4d, 0x20, 0x23, 0x22]);
    expect(parser.feed(press.subarray(0, 4), { atMs: 1 })).toEqual([]);
    expect(parser.feed(press.subarray(4), { atMs: 2 })).toMatchObject([
      { type: "mouse", action: "press", button: "primary", column: 2, row: 1 },
    ]);

    expect(
      parser.feed(Uint8Array.from([0x1b, 0x5b, 0x4d, 0x40, 0x28, 0x25]), { atMs: 3 }),
    ).toMatchObject([{ type: "mouse", action: "move", button: "primary", column: 7, row: 4 }]);
    expect(
      parser.feed(Uint8Array.from([0x1b, 0x5b, 0x4d, 0x23, 0x28, 0x25]), { atMs: 4 }),
    ).toMatchObject([{ type: "mouse", action: "release", button: "none", column: 7, row: 4 }]);

    expect(
      parser.feed(Uint8Array.from([0x1b, 0x5b, 0x4d, 0x80, 0x28, 0x25]), { atMs: 5 }),
    ).toMatchObject([{ type: "mouse", action: "wheel", delta: -1, column: 7, row: 4 }]);
  });

  it("times out an incomplete X10 report without leaking its tail", () => {
    const parser = new InputParser({ limits: { sequenceTimeoutMs: 10 } });
    expect(parser.feed(Uint8Array.from([0x1b, 0x5b, 0x4d, 0x20]), { atMs: 1 })).toEqual([]);
    expect(errorCodes(parser.advance(12))).toEqual(["SYTUI_INPUT_SEQUENCE_TIMEOUT"]);
    expect(parser.feed("ready", { atMs: 13 })).toEqual([
      { type: "text", text: "ready", routeGeneration: "0" },
    ]);
  });

  it("keeps bracketed paste opaque and handles a split terminator", () => {
    const parser = new InputParser();

    expect(parser.feed(`${escape}[200~hello`, { atMs: 1 })).toEqual([]);
    expect(
      parser.feed(Uint8Array.from([escape.charCodeAt(0), 0x5b, 0x32, 0x30]), { atMs: 2 }),
    ).toEqual([]);
    expect(parser.feed("1~", { atMs: 3 })).toEqual([
      { type: "paste", text: "hello", routeGeneration: "0" },
    ]);
  });

  it("reports an unterminated bracketed paste and resumes cleanly", () => {
    const parser = new InputParser();

    expect(parser.feed(`${escape}[200~unfinished`, { atMs: 1 })).toEqual([]);
    expect(parser.eof(2)).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_TRUNCATED" },
      { type: "eof", routeGeneration: "0" },
    ]);
    expect(parser.snapshot).toMatchObject({ state: "ground", pasteBytes: 0 });
    expect(parser.feed("next", { atMs: 3 })).toEqual([
      { type: "text", text: "next", routeGeneration: "0" },
    ]);
  });

  it("consumes OSC, DCS, and APC strings as replies instead of text", () => {
    const parser = new InputParser();
    const stringTerminator = `${escape}${String.fromCharCode(0x5c)}`;
    const prefix = new TextEncoder().encode(
      `${escape}]2;title${String.fromCharCode(0x07)}${escape}P1;reply${stringTerminator}${escape}_payload${stringTerminator}${escape}]3;cursor`,
    );
    const events = parser.feed(Uint8Array.from([...prefix, 0x9c]), { atMs: 1 });

    expect(events.map((event) => event.type)).toEqual(["reply", "reply", "reply", "reply"]);
    expect(events[0]).toMatchObject({ type: "reply", kind: "osc", command: "2", payload: "title" });
    expect(events[1]).toMatchObject({ type: "reply", kind: "dcs", command: "1", payload: "reply" });
    expect(events[2]).toMatchObject({
      type: "reply",
      kind: "apc",
      command: "payload",
      payload: "",
    });
    expect(events[3]).toMatchObject({
      type: "reply",
      kind: "osc",
      command: "3",
      payload: "cursor",
    });
  });

  it("times out incomplete sequences and rejects malformed UTF-8", () => {
    const parser = new InputParser({ limits: { sequenceTimeoutMs: 10 } });

    expect(parser.feed(Uint8Array.from([escape.charCodeAt(0), 0x5b]), { atMs: 1 })).toEqual([]);
    expect(errorCodes(parser.advance(12))).toEqual(["SYTUI_INPUT_SEQUENCE_TIMEOUT"]);
    expect(errorCodes(parser.feed(Uint8Array.from([0xff]), { atMs: 13 }))).toEqual([
      "SYTUI_INPUT_MALFORMED_UTF8",
    ]);
  });

  it("recovers malformed UTF-8 without dropping the following byte", () => {
    const parser = new InputParser();

    expect(parser.feed(Uint8Array.of(0xc3), { atMs: 1 })).toEqual([]);
    expect(parser.feed(Uint8Array.of(0x41, 0x62), { atMs: 2 })).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_MALFORMED_UTF8" },
      { type: "text", text: "Ab", routeGeneration: "0" },
    ]);
  });

  it("quarantines delayed SGR and X10 mouse continuations after a CSI timeout", () => {
    const sgr = new InputParser({ limits: { sequenceTimeoutMs: 10 } });
    expect(sgr.feed(`${escape}[<`, { atMs: 1 })).toEqual([]);
    expect(errorCodes(sgr.advance(12))).toEqual(["SYTUI_INPUT_SEQUENCE_TIMEOUT"]);
    expect(sgr.feed("64;10;4M", { atMs: 13 })).toEqual([]);
    expect(sgr.feed("ready", { atMs: 14 })).toEqual([
      { type: "text", text: "ready", routeGeneration: "0" },
    ]);

    const x10 = new InputParser({ limits: { sequenceTimeoutMs: 10 } });
    expect(x10.feed(`${escape}[`, { atMs: 1 })).toEqual([]);
    expect(errorCodes(x10.advance(12))).toEqual(["SYTUI_INPUT_SEQUENCE_TIMEOUT"]);
    expect(x10.feed(`M${String.fromCharCode(0x20, 0x20, 0x20)}`, { atMs: 13 })).toEqual([]);
    expect(x10.feed("ready", { atMs: 14 })).toEqual([
      { type: "text", text: "ready", routeGeneration: "0" },
    ]);
    expect(x10.snapshot.quarantinedBytes).toBe(4);
  });

  it("preserves ordinary text after a timed-out bare CSI", () => {
    const parser = new InputParser({ limits: { sequenceTimeoutMs: 10 } });

    expect(parser.feed(`${escape}[`, { atMs: 1 })).toEqual([]);
    expect(errorCodes(parser.advance(12))).toEqual(["SYTUI_INPUT_SEQUENCE_TIMEOUT"]);
    expect(parser.feed("ready", { atMs: 13 })).toEqual([
      { type: "text", text: "ready", routeGeneration: "0" },
    ]);
  });

  it("clears timed-out continuation recovery on invalid input, reset, and route changes", () => {
    const parser = new InputParser({ limits: { sequenceTimeoutMs: 10 } });
    expect(parser.feed(`${escape}[`, { atMs: 1 })).toEqual([]);
    expect(errorCodes(parser.advance(12))).toEqual(["SYTUI_INPUT_SEQUENCE_TIMEOUT"]);
    expect(errorCodes(parser.feed(Uint8Array.of(0xff), { atMs: 13 }))).toEqual([
      "SYTUI_INPUT_MALFORMED_UTF8",
    ]);
    expect(parser.feed("M", { atMs: 14 })).toEqual([
      { type: "text", text: "M", routeGeneration: "0" },
    ]);

    expect(parser.feed(`${escape}[`, { atMs: 15 })).toEqual([]);
    expect(errorCodes(parser.advance(26))).toEqual(["SYTUI_INPUT_SEQUENCE_TIMEOUT"]);
    parser.reset();
    expect(parser.feed("reset", { atMs: 27 })).toEqual([
      { type: "text", text: "reset", routeGeneration: "0" },
    ]);

    expect(parser.feed(`${escape}[`, { atMs: 28 })).toEqual([]);
    expect(errorCodes(parser.advance(39))).toEqual(["SYTUI_INPUT_SEQUENCE_TIMEOUT"]);
    expect(parser.beginRoute("next", { atMs: 40 })).toEqual([]);
    expect(parser.feed("route", { atMs: 41, routeGeneration: "next" })).toEqual([
      { type: "text", text: "route", routeGeneration: "next" },
    ]);
  });

  it("turns a lone Escape into a cancel key instead of a timeout error", () => {
    const parser = new InputParser({ limits: { sequenceTimeoutMs: 10 } });

    expect(parser.feed(escape, { atMs: 1 })).toEqual([]);
    expect(parser.advance(12)).toEqual([
      { type: "key", key: "escape", modifiers: [], routeGeneration: "0" },
    ]);
  });

  it("keeps text before controls and malformed bytes in input order", () => {
    const parser = new InputParser();
    const events = parser.feed(Uint8Array.from([0x61, 0x00, 0x62, 0xff, 0x63]), { atMs: 1 });

    expect(events.map((event) => event.type)).toEqual(["text", "control", "text", "error", "text"]);
    expect(events[0]).toEqual({ type: "text", text: "a", routeGeneration: "0" });
    expect(events[1]).toMatchObject({ type: "control", kind: "c0", command: "nul" });
    expect(events[2]).toEqual({ type: "text", text: "b", routeGeneration: "0" });
    expect(events[3]).toMatchObject({ type: "error", code: "SYTUI_INPUT_MALFORMED_UTF8" });
    expect(events[4]).toEqual({ type: "text", text: "c", routeGeneration: "0" });
  });

  it("bounds CSI, OSC, DCS, and APC independently", () => {
    const parser = new InputParser({
      limits: {
        maxSequenceBytes: 32,
        maxCsiBytes: 4,
        maxOscBytes: 4,
        maxDcsBytes: 4,
        maxApcBytes: 4,
      },
    });

    expect(errorCodes(parser.feed(`${escape}[12345`, { atMs: 1 }))).toEqual([
      "SYTUI_INPUT_LIMIT_EXCEEDED",
    ]);
    expect(errorCodes(parser.feed(`${escape}]12345`, { atMs: 2 }))).toEqual([
      "SYTUI_INPUT_LIMIT_EXCEEDED",
    ]);
    expect(errorCodes(parser.feed(`${escape}P12345`, { atMs: 3 }))).toEqual([
      "SYTUI_INPUT_LIMIT_EXCEEDED",
    ]);
    expect(errorCodes(parser.feed(`${escape}_12345`, { atMs: 4 }))).toEqual([
      "SYTUI_INPUT_LIMIT_EXCEEDED",
    ]);
  });

  it("bounds controls and quarantines stale route tails", () => {
    const parser = new InputParser({
      limits: { maxCsiBytes: 4, maxSequenceBytes: 8, maxPasteBytes: 3 },
      routeGeneration: "1",
    });

    expect(errorCodes(parser.feed(`${escape}[12345`, { atMs: 1 }))).toEqual([
      "SYTUI_INPUT_LIMIT_EXCEEDED",
    ]);
    expect(parser.beginRoute("2", { atMs: 2 })).toEqual([]);
    expect(errorCodes(parser.feed("A", { atMs: 3, routeGeneration: "1" }))).toEqual([
      "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED",
    ]);
    expect(parser.feed(`${escape}[A`, { atMs: 4, routeGeneration: "2" })).toEqual([
      { type: "key", key: "up", modifiers: [], routeGeneration: "2" },
    ]);
  });

  it("normalizes external resize, signal, and EOF events", () => {
    const parser = new InputParser();

    expect(parser.feed("ready", { atMs: 1 })).toEqual([
      { type: "text", text: "ready", routeGeneration: "0" },
    ]);
    expect(parser.resize(120, 40, 2)).toEqual([
      { type: "resize", columns: 120, rows: 40, routeGeneration: "0" },
    ]);
    expect(parser.signal("window-change", 3)).toEqual([
      { type: "signal", signal: "window-change", routeGeneration: "0" },
    ]);
    expect(parser.eof(4)).toEqual([{ type: "eof", routeGeneration: "0" }]);
  });

  it("quarantines delayed duplicate replies from an old route generation", () => {
    const parser = new InputParser({ routeGeneration: "old" });

    expect(parser.beginRoute("new", { atMs: 1 })).toEqual([]);
    const stale = parser.feed(`${escape}]1;ok${String.fromCharCode(0x07)}`, {
      atMs: 2,
      routeGeneration: "old",
    });
    expect(errorCodes(stale)).toEqual(["SYTUI_INPUT_ROUTE_TAIL_QUARANTINED"]);

    const replies = parser.feed(
      `${escape}]1;ok${String.fromCharCode(0x07)}${escape}]1;ok${String.fromCharCode(0x07)}`,
      { atMs: 3, routeGeneration: "new" },
    );
    expect(replies.filter((event) => event.type === "reply")).toHaveLength(2);
    expect(parser.snapshot.quarantinedBytes).toBeGreaterThan(0);
  });

  it("bounds stale-route accounting for a large string feed", () => {
    const maxInputBytes = 7;
    const parser = new InputParser({
      limits: { maxInputBytes },
      routeGeneration: "current",
    });
    const stale = parser.feed("🙂".repeat(100_000), {
      atMs: 1,
      routeGeneration: "stale",
    });

    expect(errorCodes(stale)).toEqual(["SYTUI_INPUT_ROUTE_TAIL_QUARANTINED"]);
    expect(stale.acceptedByteOffset).toBe(0);
    expect(stale.remainder).toEqual(new Uint8Array());
    expect(parser.snapshot.quarantinedBytes).toBe(maxInputBytes);
  });

  it("returns the unprocessed tail when an event feed reaches its limit", () => {
    const parser = new InputParser({ limits: { maxEventsPerFeed: 2 } });
    const input = `${escape}[A${escape}[B${escape}[C`;

    const first = parser.feed(input, { atMs: 1 });
    expect(errorCodes(first)).toEqual(["SYTUI_INPUT_LIMIT_EXCEEDED"]);
    expect(first.acceptedByteOffset).toBe(6);
    expect(first.remainder).toEqual(new TextEncoder().encode(`${escape}[C`));
    expect(first.remainder.buffer.byteLength).toBe(first.remainder.byteLength);
    expect(parser.snapshot.quarantinedBytes).toBe(0);

    const second = parser.feed(first.remainder, { atMs: 2 });
    expect(second[0]).toMatchObject({ type: "key", key: "down" });
    expect(errorCodes(second)).toEqual(["SYTUI_INPUT_LIMIT_EXCEEDED"]);
    expect(second.remainder).toEqual(new Uint8Array());
    expect(parser.feed(new Uint8Array(), { atMs: 3 })).toMatchObject([
      { type: "key", key: "right" },
    ]);
  });

  it("returns a byte-limited remainder without breaking split UTF-8", () => {
    const parser = new InputParser({ limits: { maxInputBytes: 2 } });

    const first = parser.feed(new TextEncoder().encode("界!"), { atMs: 1 });
    expect(first.acceptedByteOffset).toBe(2);
    expect(first.remainder).toEqual(new TextEncoder().encode("界!").slice(2));
    expect(first).toMatchObject([{ type: "error", code: "SYTUI_INPUT_LIMIT_EXCEEDED" }]);

    expect(parser.feed(first.remainder, { atMs: 2 })).toEqual([
      { type: "text", text: "界!", routeGeneration: "0" },
    ]);
  });

  it("does not retain a large chunk capacity for tiny remainders", () => {
    const input = `${escape}[A${escape}[B${escape}[C`;
    const encoded = new TextEncoder().encode(input);
    for (const maxInputBytes of [65_536, 4_194_304]) {
      for (const source of [input, encoded]) {
        const parser = new InputParser({ limits: { maxInputBytes, maxEventsPerFeed: 2 } });
        const first = parser.feed(source, { atMs: 1 });

        expect(first.remainder).toEqual(encoded.slice(6));
        expect(first.remainder.buffer.byteLength).toBe(first.remainder.byteLength);
      }
    }
  });

  it("bounds a large string feed without eagerly encoding its tail", () => {
    const parser = new InputParser({ limits: { maxInputBytes: 3 } });
    const input = `${"🙂a".repeat(20_000)}!`;
    const encoded = new TextEncoder().encode(input);

    const first = parser.feed(input, { atMs: 1 });
    expect(first.acceptedByteOffset).toBe(3);
    expect(errorCodes(first)).toEqual(["SYTUI_INPUT_LIMIT_EXCEEDED"]);
    expect(first.remainder.byteLength).toBeLessThanOrEqual(3);
    expect(first.remainder.buffer.byteLength).toBe(first.remainder.byteLength);

    const tail = collectRemainderChunks(first.remainder, first.remainderContinuation);
    let offset = first.acceptedByteOffset;
    let atMs = 1;
    for (const chunk of tail) {
      expect(chunk.byteLength).toBeLessThanOrEqual(3);
      expect(chunk.buffer.byteLength).toBe(chunk.byteLength);
      expect(chunk).toEqual(encoded.slice(offset, offset + chunk.byteLength));
      offset += chunk.byteLength;
      atMs += 1;
      parser.feed(chunk, { atMs });
    }
    expect(offset).toBe(encoded.byteLength);
  });

  it("replays byte remainders across split paste and Kitty sequences", () => {
    const input = new TextEncoder().encode(`${escape}[200~界${escape}[201~${escape}[97:65:99;6:2u`);
    const result = replayBoundedRemainder(input);

    expect(result.acceptedBytes).toBe(input.byteLength);
    expect(result.remainder).toEqual(new Uint8Array());
    expect(withoutInputLimitErrors(result.events)).toEqual([
      { type: "paste", text: "界", routeGeneration: "0" },
      {
        type: "key",
        key: "a",
        modifiers: ["shift", "ctrl"],
        eventType: "repeat",
        shiftedKey: "A",
        baseLayoutKey: "c",
        routeGeneration: "0",
      },
    ]);
  });

  it("bounds malformed error batches and returns their unprocessed remainder", () => {
    const parser = new InputParser({ limits: { maxEventsPerFeed: 2 } });
    const input = Uint8Array.from([0xff, 0xff, 0xff, 0xff]);

    const first = parser.feed(input, { atMs: 1 });
    expect(first).toHaveLength(2);
    expect(errorCodes(first)).toEqual(["SYTUI_INPUT_MALFORMED_UTF8", "SYTUI_INPUT_MALFORMED_UTF8"]);
    expect(first.acceptedByteOffset).toBe(3);
    expect(first.remainder).toEqual(input.slice(3));

    expect(parser.feed(new Uint8Array(), { atMs: 2 })).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_MALFORMED_UTF8" },
    ]);
  });

  it("rejects unsafe configuration and dimensions", () => {
    expect(() => new InputParser({ limits: { maxEventsPerFeed: 1 } })).toThrow(
      InputParserConfigurationError,
    );
    expect(() => new InputParser({ limits: { maxEventsPerFeed: 65_537 } })).toThrow(
      InputParserConfigurationError,
    );
    expect(() => new InputParser({ limits: { maxSequenceBytes: 4_194_305 } })).toThrow(
      InputParserConfigurationError,
    );
    expect(() => new InputParser({ limits: { maxTextBytes: 4_194_305 } })).toThrow(
      InputParserConfigurationError,
    );
    const parser = new InputParser();
    expect(errorCodes(parser.resize(0, 24, 1))).toEqual(["SYTUI_INPUT_MALFORMED_CONTROL"]);
  });
});
