import { describe, expect, it } from "vitest";
import { createHarness } from "../../../test/harness.ts";
import verify, { VERIFY_STATE_ENTRY, registerVerify } from "./index.js";

describe("sypi-verify optional package", () => {
  it("preserves tool-result ordering while rendering SDK-normalized diagnostics", async () => {
    const harness = createHarness();
    harness.scopedSettings.set("verify", { diagnosticsOnEdit: true });
    await harness.load((pi) =>
      registerVerify(pi, {
        discover: () => ({
          found: true,
          source: "package-json",
          commands: [{ command: "npm", args: ["run", "typecheck"], label: "npm run typecheck" }],
          reason: "typecheck",
        }),
        runCommand: async () => ({
          exitCode: 1,
          output: "src/a.ts(2,4): error TS2322: not assignable",
        }),
      }),
    );
    const result = await harness.emitToolCall({
      toolName: "write",
      toolCallId: "w",
      input: { path: "src/a.ts", content: "x" },
    });
    expect(result).toBeUndefined();
    const results = await harness.emit("tool_result", {
      toolName: "write",
      input: { path: "src/a.ts" },
      content: [{ type: "text", text: "saved" }],
      isError: false,
    });
    expect(results[0]).toEqual({
      content: [
        { type: "text", text: "saved" },
        {
          type: "text",
          text: "verification diagnostics:\nsrc/a.ts:2 error not assignable",
        },
      ],
    });
  });

  it("runs an injected configured gate before the ordered receipt", async () => {
    const harness = createHarness();
    harness.scopedSettings.set("verify", { gate: { command: "npm", args: ["run", "check"] } });
    const calls: unknown[] = [];
    await harness.load((pi) =>
      registerVerify(pi, {
        runCommand: async (...args) => {
          calls.push(args);
          return { exitCode: 0, output: "green" };
        },
      }),
    );
    await harness.emit("tool_result", {
      toolName: "write",
      input: { path: "src/a.ts" },
      content: [],
      isError: false,
    });
    await harness.emit("turn_end", { message: { content: "done" } });
    expect(calls).toEqual([["npm", ["run", "check"], harness.cwd, 120000]]);
    expect(harness.sentMessages.map((message) => message.customType)).toEqual([
      "sypi.verify.receipt",
    ]);
  });

  it("runs a discovered public-SDK gate when trusted configuration leaves it unset", async () => {
    const harness = createHarness();
    const calls: unknown[] = [];
    await harness.load((pi) =>
      registerVerify(pi, {
        discover: () => ({
          found: true,
          source: "package-json",
          commands: [{ command: "npm", args: ["run", "check"], label: "npm run check" }],
          reason: "check",
        }),
        runCommand: async (...args) => {
          calls.push(args);
          return { exitCode: 0, output: "green" };
        },
      }),
    );
    await harness.emit("tool_result", {
      toolName: "write",
      input: { path: "src/a.ts" },
      content: [],
      isError: false,
    });
    await harness.emit("turn_end", { message: { content: "done" } });

    expect(calls).toEqual([["npm", ["run", "check"], harness.cwd, 120000]]);
    expect(harness.sentMessages.map((message) => message.customType)).toEqual([
      "sypi.verify.receipt",
    ]);
  });

  it("migrates legacy baseline session state once", async () => {
    const harness = createHarness();
    harness.entries.push({
      type: "custom",
      customType: "sypi.verify.baseline",
      data: { root: "x" },
    });
    await harness.load(verify);
    await harness.emit("session_start", { type: "session_start" });
    expect(harness.entries).toContainEqual(
      expect.objectContaining({
        customType: VERIFY_STATE_ENTRY,
        data: { migrated: true, baselineCount: 1 },
      }),
    );
  });
});
