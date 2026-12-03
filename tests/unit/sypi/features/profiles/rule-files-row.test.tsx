import { describe, expect, it, vi } from "vitest";
import { mountProfiles, testAdmin } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mountProfiles>>;

async function openPage(m: Mounted): Promise<void> {
  await m.actions.run("profile.pick");
  await vi.waitFor(async () => {
    await m.settle();
    expect(m.frame()).toContain("Instructions");
  });
}
/** Focus the rows and move to row `n` (0 is the name). */
async function row(m: Mounted, n: number): Promise<void> {
  await m.keys("{Tab}");
  await m.keys("{ArrowDown}".repeat(n));
}

describe("rule files rows", () => {
  it("lists one toggle per known source, AGENTS.md on by default, and stores the same comma value", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 100 });
    await openPage(m);
    await row(m, 15);
    expect(m.frame()).toMatch(/Read AGENTS\.md\s+on/u);
    expect(m.frame()).toMatch(/Read CLAUDE\.md\s+off/u);
    await m.keys("{ArrowDown}{Enter}");
    await m.keys("{ArrowDown}".repeat(3));
    await m.keys("{Enter}");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.context.ruleFiles).toBe(
      "AGENTS.md,CLAUDE.md,.cursorrules",
    );
    await m.keys("{ArrowUp}".repeat(4));
    await m.keys("{Enter}");
    await m.keys("{ArrowDown}".repeat(4));
    await m.keys("{Enter}");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.context.ruleFiles).toBe("CLAUDE.md");
  });
});
