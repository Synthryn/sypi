import { describe, expect, it } from "vitest";

import { composeCellFrame } from "@sytui/core";
import { encodeTerminalTransaction, type TerminalEncoderInput } from "../src/index.ts";
import type { CellFrame, ResourceProfile, TerminalTransaction } from "@sytui/spec";

const HASH = "a".repeat(64);

function frame(): CellFrame {
  const result = composeCellFrame({
    frameId: "1",
    sceneRevision: "1",
    columns: 5,
    rows: 2,
    unicodeProfileHash: HASH,
    themeProfileHash: HASH,
    cursor: { column: 0, row: 0, visible: true, shape: "block" },
    spans: [
      {
        id: "first",
        row: 0,
        startColumn: 0,
        width: 5,
        text: "hello",
        semanticOwner: "surface",
        hitOwner: null,
      },
      {
        id: "second",
        row: 1,
        startColumn: 0,
        width: 5,
        text: "world",
        semanticOwner: "surface",
        hitOwner: null,
      },
    ],
  });
  if (!result.ok) throw new Error(`unexpected frame failure: ${result.error.code}`);
  return result.value;
}

function resource(): ResourceProfile {
  return {
    profileId: "plain-test",
    revision: "0.1",
    memoryBytes: 1_048_576,
    stackBytes: 65_536,
    executionMicros: 100_000,
    hostCallMicros: 10_000,
    messageBytes: 1_048_576,
    sceneNodes: 256,
    sceneDepth: 32,
    pendingTasks: 8,
    eventsPerSecond: 100,
    outputBytes: 1_048_576,
    terminalOperations: 4096,
    writeBoundaries: 4096,
    persistentStateBytes: 0,
    restartsPerMinute: 3,
  };
}

function encoderInput(profile: TerminalEncoderInput["profile"]): TerminalEncoderInput {
  return {
    transactionId: "1",
    modeEpoch: "1",
    targetFrame: frame(),
    profile,
    resourceProfile: resource(),
    routeEvidence: {
      routeId: "plain-route",
      routeGeneration: "1",
      observedAt: "1",
      topology: [
        {
          kind: "terminal",
          name: "plain-terminal",
          version: "0.1",
          configurationHash: HASH,
        },
      ],
    },
    capabilitySnapshot: { routeGeneration: "1", evidence: [] },
  };
}

function requireTransaction(
  result: ReturnType<typeof encodeTerminalTransaction>,
): TerminalTransaction {
  if (!result.ok) throw new Error(`unexpected plain failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI plain terminal floor", () => {
  it("projects TERM=dumb content as visible UTF-8 without controls", () => {
    const transaction = requireTransaction(
      encodeTerminalTransaction(encoderInput({ kind: "plain" })),
    );
    const output = Buffer.from(transaction.encodedBase64, "base64").toString("utf8");

    expect(output).toBe("hello\nworld");
    expect(output).not.toContain(String.fromCharCode(0x1b));
    expect(transaction.operations).toEqual([
      { kind: "text", text: "hello\n" },
      { kind: "text", text: "world" },
    ]);
    expect(transaction.operations.some((operation) => operation.kind !== "text")).toBe(false);
  });

  it("keeps the plain floor independent from an ANSI baseline", () => {
    const baseline = { ...frame(), frameId: "0" };
    const transaction = requireTransaction(
      encodeTerminalTransaction({
        ...encoderInput({ kind: "plain" }),
        baselineFrame: baseline,
      }),
    );

    expect(Buffer.from(transaction.encodedBase64, "base64").toString("utf8")).toBe("hello\nworld");
    expect(transaction.baselineFrameId).toBeNull();
  });
});
