import { describe, expect, it } from "vitest";
import { createHarness } from "../../../test/harness.ts";
import { auditPrefix, createCacheauditExtension, isClean, readCacheauditConfig } from "./index.js";

describe("sypi-cacheaudit", () => {
  it("finds volatile prefix content and keeps stable content clean", () => {
    expect(
      isClean(
        auditPrefix({ systemPrompt: "careful coding assistant", tools: [], prefixMessages: [] }),
      ),
    ).toBe(true);
    expect(
      auditPrefix({ systemPrompt: "today is 2026-07-19", tools: [], prefixMessages: [] })
        .findings[0]?.kind,
    ).toBe("iso-date");
  });

  it("uses host-scoped settings and audits captured prefix through shared harness", async () => {
    const harness = createHarness();
    harness.scopedSettings.set("cacheaudit", { auto: true });
    expect(readCacheauditConfig(harness.ctx)).toEqual({ auto: true });
    createCacheauditExtension(harness.pi);
    await harness.emit("context", {
      type: "context",
      messages: [
        { role: "user", content: "old date 2026-07-19" },
        { role: "user", content: "live turn" },
      ],
    });
    await harness.runCommand("cacheaudit");
    expect(harness.notifications.at(-1)?.message).toContain("2026-07-19");
    harness.cleanup();
  });
});
