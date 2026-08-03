import { describe, expect, it } from "vitest";
import { PARITY_DEFAULT_TOOLS } from "../parity.ts";
import {
  captureComparisonReceipt,
  summarizeComparisonReceipt,
  type ComparisonCapture,
} from "./comparison-receipt.ts";

function capture(): ComparisonCapture {
  const tasks = ["edit", "read", "create", "replace", "remove"] as const;
  const target = (
    name: "pi" | "sypi",
    version: string,
    token: number,
  ): ComparisonCapture["targets"][number] => ({
    target: name,
    version,
    registeredTools: name === "sypi" ? PARITY_DEFAULT_TOOLS : [],
    tasks: tasks.map((id) => ({
      id,
      prompt: `complete ${id}`,
      attempts: [
        {
          correct: true,
          rawOutput: `${name} ${id} first`,
          tokens: { prefix: token, history: 1, retries: 0, cacheRead: 0 },
        },
        {
          correct: true,
          rawOutput: `${name} ${id} second`,
          tokens: { prefix: token, history: 1, retries: 0, cacheRead: 0 },
        },
        {
          correct: true,
          rawOutput: `${name} ${id} third`,
          tokens: { prefix: token, history: 1, retries: 0, cacheRead: 0 },
        },
      ],
    })),
  });
  return {
    runId: "comparison-001",
    targets: [target("sypi", "0.2.0", 20), target("pi", "0.82.1", 10)],
  };
}

describe("comparison benchmark receipt", () => {
  it("derives a deterministic content-free ratio from five complete task triplicates", () => {
    const first = captureComparisonReceipt(capture());
    const second = captureComparisonReceipt(capture());

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).not.toContain("complete edit");
    expect(summarizeComparisonReceipt(first)).toEqual({
      productMedianTokens: 63,
      bareMedianTokens: 33,
      overheadRatio: 63 / 33,
      unavailableReason: undefined,
    });
  });

  it("withholds the ratio for a parity gap or an incomplete accuracy floor", () => {
    const parityGap = capture();
    const [product, bare] = parityGap.targets;
    expect(
      summarizeComparisonReceipt(
        captureComparisonReceipt({
          ...parityGap,
          targets: [{ ...product, registeredTools: [] }, bare],
        }),
      ).overheadRatio,
    ).toBeUndefined();

    const failed = capture();
    const [successful, candidate] = failed.targets;
    const failedTasks = candidate.tasks.map((task, index) =>
      index === 0
        ? {
            ...task,
            attempts: [
              task.attempts[0],
              task.attempts[1],
              {
                correct: false,
                rawOutput: "incorrect",
                tokens: { prefix: 10, history: 1, retries: 0, cacheRead: 0 },
              },
            ] as const,
          }
        : task,
    );
    expect(
      summarizeComparisonReceipt(
        captureComparisonReceipt({
          ...failed,
          targets: [{ ...successful }, { ...candidate, tasks: failedTasks }],
        }),
      ),
    ).toMatchObject({
      overheadRatio: undefined,
      unavailableReason: "all five tasks require three correct attempts per target",
    });
  });
});
