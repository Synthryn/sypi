import { describe, expect, it } from "vitest";
import { openPage, row } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

describe("rule files rows", () => {
  it("lists one toggle per known source, AGENTS.md on by default, and stores them as one list", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 100 });
    await openPage(m);
    await row(m, 15);
    expect(m.frame()).toMatch(/Read AGENTS\.md\s+on/u);
    expect(m.frame()).toMatch(/Read CLAUDE\.md\s+off/u);
    await m.keys("{ArrowDown}".repeat(2) + "{Enter}");
    await m.keys("{ArrowDown}".repeat(5));
    await m.keys("{Enter}");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.context.ruleFiles).toBe(
      "AGENTS.md,CLAUDE.md,.cursorrules",
    );
    await m.keys("{ArrowUp}".repeat(7));
    await m.keys("{Enter}");
    await m.keys("{ArrowDown}".repeat(7));
    await m.keys("{Enter}");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.context.ruleFiles).toBe("CLAUDE.md");
  });
});
