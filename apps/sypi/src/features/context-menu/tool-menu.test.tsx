import { afterEach, describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import { mountMenu, toolCall, unmountMenu } from "./harness.tsx";

afterEach(unmountMenu);

type Mounted = Awaited<ReturnType<typeof mountMenu>>;

async function openOn(m: Mounted, text: string): Promise<void> {
  await m.view.user.hover(m.view.getByText(text, { exact: false }));
  await m.actions.run("contextmenu.open");
  await m.settle();
}

const choose = async (m: Mounted, name: string): Promise<void> => {
  await m.view.user.press(m.view.getByRole("menuitem", { name }));
  m.client.flush();
  await m.settle();
};

const hasItem = (m: Mounted, name: string): boolean =>
  m.view.queryByRole("menuitem", { name }) !== null;

async function withRead(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountMenu({ settings });
  m.say("assistant-1", "assistant", "Looking at the file now.");
  toolCall(m, {
    id: "t1",
    name: "read",
    input: JSON.stringify({ path: "src/app.ts", note: "key sk-abcdefghijklmnopqrstuvwxyz123456" }),
    output: "export const a = 1;",
    original: true,
  });
  await m.settle();
  return m;
}

describe("the tool card menu", () => {
  it("copies the input and the output, with secrets masked, then lists the message's items", async () => {
    const m = await withRead();
    await openOn(m, "src/app.ts");
    await choose(m, "Copy input");
    await openOn(m, "src/app.ts");
    await choose(m, "Copy output");
    expect(m.copied).toHaveLength(2);
    expect(m.copied[0]).toContain('"path": "src/app.ts"');
    expect(m.copied[0]).not.toContain("sk-abcdefghijklmnopqrstuvwxyz123456");
    expect(m.copied[1]).toBe("export const a = 1;");
    await openOn(m, "src/app.ts");
    expect(hasItem(m, "Copy text")).toBe(true);
  });

  it("opens the file the card is about in the editor pane and the stored original", async () => {
    const m = await withRead();
    await openOn(m, "src/app.ts");
    await choose(m, "Open src/app.ts");
    expect(m.calls["panes.nvim.open"]).toEqual(["src/app.ts"]);
    await openOn(m, "src/app.ts");
    await choose(m, "Open original output");
    expect(m.calls["originals.open"]).toEqual([
      JSON.stringify({ submissionId: "sub", effectId: "eff" }),
    ]);
  });

  it("asks for a read-only call again, and for the kinds the setting names", async () => {
    const m = await withRead();
    await openOn(m, "src/app.ts");
    await choose(m, "Run again");
    expect(m.calls["session.send"]).toHaveLength(1);
    expect(m.calls["session.send"]?.[0]).toMatch(
      /^Run this read call again and show me the new result: .*src\/app\.ts/u,
    );
    toolCall(m, { id: "t2", name: "bash", input: "pnpm test", output: "ok" });
    await m.settle();
    // The command is in the summary and the body; the body is one match.
    await m.view.user.hover(m.view.getByText("$ pnpm test"));
    await m.actions.run("contextmenu.open");
    await m.settle();
    expect(hasItem(m, "Run again")).toBe(false);
    m.config.set(configWith({ contextMenu: { rerunKinds: "read,bash" } }));
    await m.settle();
    expect(hasItem(m, "Run again")).toBe(true);
    m.config.set(configWith({ contextMenu: { rerunKinds: "" } }));
    await m.settle();
    expect(hasItem(m, "Run again")).toBe(false);
  });

  it("does not offer to run a call again while it is still running", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "Working.");
    m.emit({
      type: "toolcall.started",
      sessionId: "s1",
      seq: m.nextSeq(),
      messageId: "assistant-1",
      toolCallId: "t1",
      name: "read",
      input: "read src/app.ts",
    });
    await m.settle();
    await openOn(m, "src/app.ts");
    expect(hasItem(m, "Copy input")).toBe(true);
    expect(hasItem(m, "Run again")).toBe(false);
  });
});
