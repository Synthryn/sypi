import { describe, expect, it } from "vitest";
import {
  BARE_HOST_MODEL,
  BARE_HOST_VERSION,
  parseBareHostRebaselineReceipt,
  summarizeBareHostRebaseline,
} from "./bare-host-rebaseline.ts";

const SHA256 = "a".repeat(64);

function receipt(): unknown {
  return {
    schema: 1,
    target: "pi",
    version: BARE_HOST_VERSION,
    model: BARE_HOST_MODEL,
    runId: "deepseek-v4-flash-001",
    rawRunsSha256: SHA256,
    tasks: [
      {
        id: "edit-file",
        promptSha256: SHA256,
        attempts: [
          { correct: true, tokens: 21, rawOutputSha256: SHA256 },
          { correct: true, tokens: 22, rawOutputSha256: SHA256 },
          { correct: true, tokens: 23, rawOutputSha256: SHA256 },
        ],
      },
      {
        id: "read-file",
        promptSha256: SHA256,
        attempts: [
          { correct: true, tokens: 24, rawOutputSha256: SHA256 },
          { correct: false, tokens: 25, rawOutputSha256: SHA256 },
          { correct: true, tokens: 26, rawOutputSha256: SHA256 },
        ],
      },
    ],
  };
}

describe("bare-host rebaseline receipt", () => {
  it("pins host, version, model, and three raw runs per task", () => {
    const parsed = parseBareHostRebaselineReceipt(receipt());

    expect(parsed.target).toBe("pi");
    expect(parsed.version).toBe("0.82.1");
    expect(parsed.model).toBe("openrouter/deepseek/deepseek-v4-flash");
    expect(parsed.tasks[0]?.attempts).toHaveLength(3);
  });

  it("reports token total and every task below the three-of-three floor", () => {
    const summary = summarizeBareHostRebaseline(parseBareHostRebaselineReceipt(receipt()));

    expect(summary).toEqual({
      totalTasks: 2,
      passedTasks: 1,
      failedTaskIds: ["read-file"],
      totalTokens: 141,
    });
  });

  it("refuses drift, malformed raw evidence, and incomplete task attempts", () => {
    const wrongModel = receipt() as { model: string };
    wrongModel.model = "provider/other";
    expect(() => parseBareHostRebaselineReceipt(wrongModel)).toThrow(
      "model must be openrouter/deepseek/deepseek-v4-flash",
    );

    const incomplete = receipt() as { tasks: Array<{ attempts: unknown[] }> };
    const firstTask = incomplete.tasks.at(0);
    if (firstTask === undefined) throw new Error("fixture task missing");
    firstTask.attempts.pop();
    expect(() => parseBareHostRebaselineReceipt(incomplete)).toThrow(
      "attempts must contain exactly 3 runs",
    );
  });
});
