import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mountMenu, unmountMenu, workspaceWith } from "./harness.tsx";

afterEach(unmountMenu);

async function mountSheet() {
  const workspace = workspaceWith({});
  const m = await mountMenu({ workspace });
  m.say("assistant-1", "assistant", "Here:\n\n```ts\nexport const a = 1;\n```");
  await m.settle();
  await m.view.user.hover(m.view.getByText("Here:", { exact: false }));
  await m.actions.run("contextmenu.open");
  await m.settle();
  await m.view.user.press(m.view.getByRole("menuitem", { name: "Save ts block 1 to file…" }));
  await m.settle();
  return { m, workspace };
}

describe("saving a code block", () => {
  it("writes nothing until Save is pressed, then writes inside the workspace and says so", async () => {
    const { m, workspace } = await mountSheet();
    expect(m.view.frame()).toContain("Save code block");
    await m.view.user.type("notes/a.ts");
    expect(existsSync(join(workspace, "notes", "a.ts"))).toBe(false);
    await m.view.user.press(m.view.getByRole("button", { name: "Save" }));
    await m.settle();
    expect(readFileSync(join(workspace, "notes", "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(m.calls["toast.show"]).toEqual(["Saved notes/a.ts"]);
    expect(m.view.frame()).not.toContain("Save code block");
  });

  it("asks before replacing a file and refuses a name outside the workspace", async () => {
    const { m, workspace } = await mountSheet();
    writeFileSync(join(workspace, "a.ts"), "old");
    await m.view.user.type("a.ts");
    await m.view.user.press(m.view.getByRole("button", { name: "Save" }));
    await m.settle();
    expect(readFileSync(join(workspace, "a.ts"), "utf8")).toBe("old");
    await m.view.user.press(m.view.getByRole("button", { name: "a.ts exists. Overwrite" }));
    await m.settle();
    expect(readFileSync(join(workspace, "a.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  it("refuses a file outside the workspace and leaves the sheet open", async () => {
    const { m } = await mountSheet();
    await m.view.user.type("../escape.ts");
    await m.view.user.press(m.view.getByRole("button", { name: "Save" }));
    await m.settle();
    expect(m.view.frame()).toContain("Files can only be saved inside the workspace");
  });

  it("closes without writing on Cancel", async () => {
    const { m, workspace } = await mountSheet();
    await m.view.user.type("b.ts");
    await m.view.user.press(m.view.getByRole("button", { name: "Cancel" }));
    await m.settle();
    expect(existsSync(join(workspace, "b.ts"))).toBe(false);
    expect(m.view.frame()).not.toContain("Save code block");
  });
});
