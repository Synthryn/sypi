import { expect, it } from "vitest";
import { reduce } from "../src/reduce.ts";
import type { ResultProjectionInput } from "../../../packages/protocol/src/result-projection-contract.ts";
const input = (
  producer: ResultProjectionInput["producer"],
  result: unknown,
): ResultProjectionInput => ({
  phase: "tool.after_result",
  producer,
  result: JSON.stringify(result).match(/[\s\S]{1,2048}/gu) ?? [],
  reference: { submissionId: "submission", effectId: "effect" },
  maxBytes: 4096,
});
it("puts late command diagnostics before ordinary output without changing input", () => {
  const result = {
    status: "completed",
    operation: "command",
    exitCode: 2,
    stdout: "ordinary\n".repeat(2000) + "ERROR: late critical error",
    stderr: "WARN: check this\n",
  };
  const before = JSON.stringify(result);
  const projected = reduce(input("command", result));
  expect(projected.supported).toBe(true);
  expect(projected.text.indexOf("WARN: check this")).toBeLessThan(
    projected.text.indexOf("ERROR: late critical error"),
  );
  expect(projected.text).toContain("ERROR: late critical error");
  expect(Buffer.byteLength(projected.text)).toBeLessThanOrEqual(4096);
  expect(JSON.stringify(result)).toBe(before);
});
it("selects exact structured search matches and multibyte line excerpts deterministically", () => {
  const matches = Array.from({ length: 20 }, (_, index) => ({
    text: `match-${index}`,
    line: index,
  }));
  const search = input("search", { status: "completed", operation: "search", matches });
  expect(JSON.parse(reduce(search).text).matches).toEqual(matches.slice(0, 8));
  const read = input("read", {
    status: "completed",
    operation: "read",
    text: "é".repeat(6000) + "\nERROR: tail",
  });
  const projected = reduce(read);
  expect(projected).toEqual(reduce(read));
  expect(projected.text.startsWith("2: ERROR: tail")).toBe(true);
  expect(projected.text).not.toContain("�");
  expect(Buffer.byteLength(projected.text)).toBeLessThanOrEqual(4096);
});
it("does not guess unknown JSON or binary producer formats", () => {
  expect(reduce(input("read", { status: "unknown", binary: "AA==" })).supported).toBe(false);
  expect(() => reduce({ ...input("read", {}), maxBytes: 8192 })).toThrow(TypeError);
});

it("keeps a middle compiler error ahead of ordinary stderr and head-tail excerpts", () => {
  const diagnostic = "source.ts(64,5): error TS2322: selected critical failure";
  const result = {
    status: "completed",
    operation: "command",
    exitCode: 2,
    stdout: "ordinary stdout\n".repeat(63) + diagnostic + "\n" + "ordinary stdout\n".repeat(60),
    stderr: "ordinary stderr ".repeat(500),
  };
  const before = JSON.stringify(result);
  const projected = reduce(input("command", result));
  expect(projected.supported).toBe(true);
  expect(projected.text).toContain(diagnostic);
  expect(projected.text).toContain("ordinary stderr");
  expect(projected.text.indexOf(diagnostic)).toBeLessThan(
    projected.text.indexOf("ordinary stderr"),
  );
  expect(Buffer.byteLength(projected.text)).toBeLessThanOrEqual(4096);
  expect(JSON.stringify(result)).toBe(before);
});
