import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import scope, {
  DEFAULT_SCOPE_CONFIG,
  extractPathTokens,
  inScope,
  readScopeConfig,
} from "./index.js";

describe("sypi-scope", () => {
  it("reads only the host-projected scope settings", () => {
    expect(readScopeConfig({ readScopedSettings: () => undefined })).toEqual(DEFAULT_SCOPE_CONFIG);
    expect(
      readScopeConfig({
        readScopedSettings: () => ({ maxFiles: 2, scopeGuard: false, rateLimitMs: -1 }),
      }),
    ).toEqual({ ...DEFAULT_SCOPE_CONFIG, maxFiles: 2, scopeGuard: false });
  });

  it("blocks unread edits, records one exact large-patch override, and rejects a changed retry", async () => {
    const harness = createHarness();
    harness.scopedSettings.set("scope", { maxFiles: 2, night: false });
    writeFileSync(join(harness.cwd, "known.ts"), "before\n");
    await harness.load(scope);
    expect(
      await harness.emitToolCall({
        toolName: "edit",
        toolCallId: "unread",
        input: { path: "known.ts", text: "after" },
      }),
    ).toMatchObject({
      block: true,
      reason: expect.stringContaining("use the read tool first, then edit."),
    });
    await harness.emitToolCall({
      toolName: "read",
      toolCallId: "read",
      input: { path: "known.ts" },
    });
    expect(
      await harness.emitToolCall({
        toolName: "edit",
        toolCallId: "known",
        input: { path: "known.ts", text: "after" },
      }),
    ).toBeUndefined();

    const patch = [
      "*** Begin Patch",
      "*** Add File: one.ts",
      "+one",
      "*** Add File: two.ts",
      "+two",
      "*** Add File: three.ts",
      "+three",
      "*** End Patch",
    ].join("\n");
    const call = { toolName: "apply_patch", toolCallId: "large", input: { patch } };
    const first = await harness.emitToolCall(call);
    expect(first).toMatchObject({ block: true });
    const reason = first?.reason;
    if (typeof reason !== "string") throw new Error("expected scope rejection reason");

    expect(await harness.emitToolCall(call)).toBeUndefined();
    expect(harness.sentMessages).toContainEqual({
      customType: "sypi.scope.gate",
      content: `scope gate: advisory override after one identical rejection — ${reason}`,
      display: true,
      details: undefined,
      options: undefined,
    });

    const changed = {
      ...call,
      toolCallId: "large-changed",
      input: { patch: `${patch}\n# changed` },
    };
    expect(await harness.emitToolCall(changed)).toMatchObject({ block: true });
  });

  it("derives goal path hints and keeps out-of-scope notices advisory", async () => {
    expect(extractPathTokens("work packages/extensions/sypi-scope/** now")).toEqual([
      "packages/extensions/sypi-scope/**",
    ]);
    expect(
      inScope(
        "packages/extensions/sypi-scope/index.js",
        new Set(["packages/extensions/sypi-scope/**"]),
      ),
    ).toBe(true);
    const harness = createHarness();
    harness.scopedSettings.set("scope", { night: false });
    harness.entries.push({
      type: "custom",
      customType: "sypi.goal",
      data: { goal: { text: "change packages/extensions/sypi-scope/**" } },
    });
    await harness.load(scope);
    expect(
      await harness.emitToolCall({
        toolName: "write",
        toolCallId: "outside",
        input: { path: "elsewhere/new.ts", content: "x" },
      }),
    ).toBeUndefined();
    expect(harness.sentMessages).toContainEqual(
      expect.objectContaining({ customType: "sypi.scope.flag" }),
    );
  });
});
