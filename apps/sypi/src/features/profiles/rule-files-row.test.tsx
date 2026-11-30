import { describe, expect, it } from "vitest";
import { mountProfiles, testAdmin } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mountProfiles>>;

async function openPage(m: Mounted): Promise<void> {
  await m.actions.run("profile.pick");
  await m.settle();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await m.settle();
}
/** Focus the rows and move to row `n` (0 is the name). */
async function row(m: Mounted, n: number): Promise<void> {
  await m.keys("{Tab}");
  await m.keys("{ArrowDown}".repeat(n));
}
const retype = async (m: Mounted, old: string, next: string): Promise<void> => {
  await m.keys("{Enter}");
  await m.keys("{Backspace}".repeat(old.length));
  await m.keys(next);
  await m.keys("{Enter}");
};

describe("rule files row", () => {
  it("names the workspace rule files to read, defaults to AGENTS.md and refuses unknown names", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 80 });
    await openPage(m);
    await row(m, 14);
    expect(m.frame()).toContain("Rule files to read");
    await retype(m, "AGENTS.md", "AGENTS.md,CLAUDE.md,.cursorrules");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.context.ruleFiles).toBe(
      "AGENTS.md,CLAUDE.md,.cursorrules",
    );
    await m.keys("{Enter}");
    await m.keys("{Backspace}".repeat(40));
    await m.keys("notes.txt");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("invalid");
    expect(m.admin.editor.saved("main")?.context.ruleFiles).toBe(
      "AGENTS.md,CLAUDE.md,.cursorrules",
    );
  });
});
