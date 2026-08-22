import { describe, expect, it } from "vitest";

import { InputParser, type InputParserEvent } from "../src/index.ts";

const ESC = String.fromCharCode(0x1b);
const textEncoder = new TextEncoder();

interface InputCorpusCase {
  readonly name: string;
  readonly input: Uint8Array;
  readonly expected: readonly InputParserEvent[];
  readonly splitAt: readonly number[];
}

function text(textValue: string): InputParserEvent {
  return { type: "text", text: textValue, routeGeneration: "0" };
}

function control(command: string): InputParserEvent {
  return {
    type: "control",
    kind: "csi",
    command,
    recognized: false,
    routeGeneration: "0",
  };
}

function bytes(value: string): Uint8Array {
  return textEncoder.encode(value);
}

function parseChunks(input: Uint8Array, splitAt: readonly number[]): readonly InputParserEvent[] {
  const parser = new InputParser();
  const events: InputParserEvent[] = [];
  const boundaries = [...splitAt, input.byteLength];
  let start = 0;
  for (const end of boundaries) {
    events.push(...parser.feed(input.slice(start, end), { atMs: end }));
    start = end;
  }
  return events;
}

function parseOneByteAtATime(input: Uint8Array): readonly InputParserEvent[] {
  const parser = new InputParser();
  const events: InputParserEvent[] = [];
  for (let index = 0; index < input.byteLength; index += 1) {
    events.push(...parser.feed(input.slice(index, index + 1), { atMs: index + 1 }));
  }
  return events;
}

function coalesceText(events: readonly InputParserEvent[]): readonly InputParserEvent[] {
  const result: InputParserEvent[] = [];
  for (const event of events) {
    const previous = result[result.length - 1];
    if (event.type === "text" && previous?.type === "text") {
      result[result.length - 1] = {
        ...previous,
        text: `${previous.text}${event.text}`,
      };
      continue;
    }
    result.push(event);
  }
  return result;
}

const CORPUS: readonly InputCorpusCase[] = [
  {
    name: "split csi modifier key",
    input: bytes(`${ESC}[1;5A`),
    expected: [{ type: "key", key: "up", modifiers: ["ctrl"], routeGeneration: "0" }],
    splitAt: [1, 2, 4, 5],
  },
  {
    name: "split bracketed paste with utf8",
    input: bytes(`${ESC}[200~line 1\n界${ESC}[201~`),
    expected: [{ type: "paste", text: "line 1\n界", routeGeneration: "0" }],
    splitAt: [1, 3, 6, 12, 15, 18],
  },
  {
    name: "malformed sgr mouse coordinates",
    input: bytes(`${ESC}[<0;0;2M`),
    expected: [control("M")],
    splitAt: [1, 2, 4, 7, 8],
  },
  {
    name: "kitty csi-u decodes a modified printable key",
    input: bytes(`before${ESC}[99;5uafter`),
    expected: [
      text("before"),
      { type: "key", key: "c", modifiers: ["ctrl"], routeGeneration: "0" },
      text("after"),
    ],
    splitAt: [1, 7, 9, 12],
  },
  {
    name: "kitty csi-u preserves alternate keys and repeat events",
    input: bytes(`${ESC}[97:65:99;6:2u`),
    expected: [
      {
        type: "key",
        key: "a",
        modifiers: ["shift", "ctrl"],
        eventType: "repeat",
        shiftedKey: "A",
        baseLayoutKey: "c",
        routeGeneration: "0",
      },
    ],
    splitAt: [1, 2, 5, 10, 13],
  },
  {
    name: "malformed kitty csi-u resumes following text",
    input: bytes(`${ESC}[97;2:4uafter`),
    expected: [control("u"), text("after")],
    splitAt: [1, 2, 5, 8, 11],
  },
  {
    name: "modifyOtherKeys decodes a modified printable key",
    input: bytes(`before${ESC}[27;5;99~after`),
    expected: [
      text("before"),
      { type: "key", key: "c", modifiers: ["ctrl"], routeGeneration: "0" },
      text("after"),
    ],
    splitAt: [1, 7, 10, 14],
  },
];

describe("SyTUI bounded input corpus", () => {
  it("keeps every corpus case bounded and lossless across chunk boundaries", () => {
    for (const entry of CORPUS) {
      expect(entry.input.byteLength, entry.name).toBeLessThanOrEqual(512);
      expect(Math.min(...entry.splitAt), entry.name).toBeGreaterThan(0);
      expect(Math.max(...entry.splitAt), entry.name).toBeLessThan(entry.input.byteLength);
      expect(new Set(entry.splitAt).size, entry.name).toBe(entry.splitAt.length);
      expect(
        entry.splitAt.toSorted((left, right) => left - right),
        entry.name,
      ).toEqual(entry.splitAt);
      expect(coalesceText(parseChunks(entry.input, entry.splitAt)), entry.name).toEqual(
        entry.expected,
      );
      expect(coalesceText(parseOneByteAtATime(entry.input)), entry.name).toEqual(entry.expected);
    }
  });
});
