import { describe, expect, it } from "vitest";
import {
  isChildWorkEffect,
  isChildWorkStatus,
} from "../../../packages/protocol/src/child-work-contract.ts";

const ref = (runId: string) => ({
  identity: { runtimeId: "rt", historyId: "h", sessionId: `s-${runId}` },
  submissionId: `sub-${runId}`,
  execution: { profileId: "p", runId, generation: "1", configRevision: "c" },
});
const status = {
  child: ref("child"),
  parent: ref("parent"),
  roleLabel: "Reviewer",
  lifecycle: "terminal",
  outcome: "completed",
  retirement: "quiescent",
};

describe("child work status", () => {
  it("keeps accepting the original shape and the additive model, served and result fields", () => {
    expect(isChildWorkStatus(status)).toBe(true);
    expect(isChildWorkStatus({ ...status, handoff: "available" })).toBe(true);
    expect(
      isChildWorkStatus({
        ...status,
        model: "alt-model",
        resultText: "done",
        served: { model: "alt-model", fellBackFrom: [{ model: "main", reason: "rate-limit" }] },
      }),
    ).toBe(true);
    expect(isChildWorkStatus({ ...status, served: { model: null, fellBackFrom: [] } })).toBe(true);
  });

  it("takes whole-number usage and refuses fractions or negatives", () => {
    const usage = { inputTokens: 10, outputTokens: 2, cachedInputTokens: 4, costMicroUsd: 1500 };
    expect(isChildWorkStatus({ ...status, usage })).toBe(true);
    expect(isChildWorkStatus({ ...status, usage: { ...usage, costMicroUsd: 1.5 } })).toBe(false);
    expect(isChildWorkStatus({ ...status, usage: { ...usage, inputTokens: -1 } })).toBe(false);
  });

  it.each([
    ["an unknown key", { extra: 1 }],
    [
      "an unknown fallback reason",
      { served: { model: "a", fellBackFrom: [{ model: "b", reason: "bored" }] } },
    ],
    ["a served model that is not text", { served: { model: 3, fellBackFrom: [] } }],
    ["an oversized result", { resultText: "x".repeat(65537) }],
  ])("refuses %s", (_name, extra) => {
    expect(isChildWorkStatus({ ...status, ...extra })).toBe(false);
  });

  it("still requires every original field", () => {
    const { retirement: _retirement, ...missing } = status;
    expect(isChildWorkStatus(missing)).toBe(false);
  });
});

describe("child.delegate", () => {
  const base = { kind: "child.delegate", parentRunId: "run" };
  it("takes a role task or a handoff to the package's own tool, never a mix", () => {
    expect(isChildWorkEffect({ ...base, roleId: "r", task: "do it" })).toBe(true);
    expect(isChildWorkEffect({ ...base, tool: "research.report", input: { question: "q" } })).toBe(
      true,
    );
    expect(isChildWorkEffect({ ...base, roleId: "r", task: "t", tool: "x", input: {} })).toBe(
      false,
    );
    expect(isChildWorkEffect({ ...base, tool: "research.report" })).toBe(false);
    expect(isChildWorkEffect({ ...base, tool: "x", input: "text" })).toBe(false);
  });

  it("bounds the handed-off input", () => {
    expect(isChildWorkEffect({ ...base, tool: "x", input: { q: "y".repeat(16400) } })).toBe(false);
  });
});
