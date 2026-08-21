import { describe, expect, it } from "vitest";

import { canonicalByteLength } from "../src/policy.ts";
import { parseStartResult, parseTurnResult } from "../src/protocol.ts";

const readyResult = {
  kind: "ready" as const,
  memoryBytes: 64,
  imports: ["sytui:diagnostics/write"],
};

const completedResult = {
  kind: "completed" as const,
  instanceId: "instance.test",
  generation: "1",
  scene: { roots: [], nodes: [], z: "é", a: "漢" },
  tasks: [],
  diagnostics: [],
  usage: {
    memoryBytes: 64,
    executionMicros: 10,
    hostCallMicros: 2,
    events: 1,
  },
};

describe("Component protocol output bounds", () => {
  it("accepts startup output at the exact canonical byte limit", () => {
    const outputLimit = canonicalByteLength(readyResult);

    expect(parseStartResult(readyResult, outputLimit)).toEqual({
      ok: true,
      value: readyResult,
    });
  });

  it("rejects oversized startup output before protocol interpretation", () => {
    const outputLimit = canonicalByteLength(readyResult) - 1;

    expect(parseStartResult(readyResult, outputLimit)).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_COMPONENT_RESOURCE_LIMIT",
        class: "resource-limit",
        operation: "component.start",
        expected: [`outputBytes no greater than ${outputLimit}`],
        received: [`outputBytes greater than ${outputLimit}`],
        terminalOutcome: "failed",
      },
    });
  });

  it("measures nested UTF-8 output canonically and rejects one byte below it", () => {
    const outputLimit = canonicalByteLength(completedResult);

    const parsed = parseTurnResult(completedResult, outputLimit);
    expect(parsed).toMatchObject({ ok: true, value: { outputBytes: outputLimit } });

    const rejected = parseTurnResult(completedResult, outputLimit - 1);
    expect(rejected).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_COMPONENT_RESOURCE_LIMIT",
        operation: "component.turn.output",
      },
    });
  });
});
