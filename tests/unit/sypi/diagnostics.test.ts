import { expect, it } from "vitest";
import { createDiagnostics } from "../../../apps/sypi/src/diagnostics.ts";

it("holds notices while the TUI owns the terminal and prints them after", () => {
  const out: string[] = [];
  const d = createDiagnostics((t) => out.push(t));
  d.report("before");
  d.hold();
  d.report("during");
  expect(out).toEqual(["sypi: before\n"]);
  d.release();
  expect(out).toEqual(["sypi: before\n", "sypi: during\n"]);
});
