import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import extension, { summarizeFromHere } from "./index.js";

describe("sypi-compaction", () => {
  it("requests host compaction with optional focused instructions", async () => {
    const harness = createHarness();
    await harness.load(extension);

    await harness.callTool("compact", { op: "now" });
    await harness.callTool("compact", {
      op: "request_condensation",
      instructions: "keep the API surface",
    });

    expect(harness.compactCalls).toEqual([{}, { customInstructions: "keep the API surface" }]);
    harness.cleanup();
  });

  it("does not receive host policy or root imports", () => {
    const calls: Array<{ readonly customInstructions?: string }> = [];
    summarizeFromHere({ compact: (options = {}) => calls.push(options) });
    expect(calls).toEqual([{}]);
  });
});
