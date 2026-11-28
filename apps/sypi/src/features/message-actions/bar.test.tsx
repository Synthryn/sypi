import { afterEach, describe, expect, it } from "vitest";
import { selectDraft } from "../../state/selectors.ts";
import { mountMenu, unmountMenu } from "../context-menu/harness.tsx";

afterEach(unmountMenu);

type Mounted = Awaited<ReturnType<typeof mountMenu>>;

async function conversation(m: Mounted): Promise<void> {
  m.say("user-1", "user", "explain monads");
  m.say("assistant-1", "assistant", "a monad is a burrito");
  await m.settle();
}

const hover = async (m: Mounted, text: string): Promise<void> => {
  await m.view.user.hover(m.view.getByText(text, { exact: false }));
  await m.settle();
};

const press = async (m: Mounted, name: string): Promise<void> => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

const showsBar = (m: Mounted): boolean => m.view.frame().includes("Markdown");

describe("message action bar", () => {
  it("shows under the hovered message only", async () => {
    const m = await mountMenu();
    await conversation(m);
    expect(showsBar(m)).toBe(false);
    await hover(m, "a monad is a burrito");
    expect(showsBar(m)).toBe(true);
    expect(m.view.frame().match(/Markdown/gu)).toHaveLength(1);
  });

  it("copies, retries and forks from the message it sits under", async () => {
    const m = await mountMenu();
    await conversation(m);
    await hover(m, "a monad is a burrito");
    await press(m, "Markdown");
    expect(m.copied).toEqual(["a monad is a burrito"]);
    await hover(m, "a monad is a burrito");
    await press(m, "Retry");
    expect(m.calls["session.send"]).toEqual(["explain monads"]);
    await hover(m, "a monad is a burrito");
    await press(m, "Fork");
    expect(m.calls["session.fork"]).toEqual(["assistant-1"]);
  });

  it("quotes into the composer and flips Pin to Unpin", async () => {
    const m = await mountMenu();
    await conversation(m);
    await hover(m, "a monad is a burrito");
    await press(m, "Quote");
    expect(selectDraft(m.client.get(), "s1")).toBe("> a monad is a burrito\n\n");
    await hover(m, "a monad is a burrito");
    await press(m, "Pin");
    expect(m.view.frame()).toContain("Unpin");
  });

  it("follows the settings: always, focus only, which actions, and off", async () => {
    const always = await mountMenu({ settings: { messageActions: { show: "always" } } });
    await conversation(always);
    expect(always.view.frame().match(/Markdown/gu)).toHaveLength(2);
    await unmountMenu();

    const focusOnly = await mountMenu({ settings: { messageActions: { show: "focus" } } });
    await conversation(focusOnly);
    await hover(focusOnly, "a monad is a burrito");
    expect(showsBar(focusOnly)).toBe(false);
    await focusOnly.view.user.keyboard("{Tab}");
    await focusOnly.settle();
    expect(showsBar(focusOnly)).toBe(true);
    await unmountMenu();

    const few = await mountMenu({
      settings: { messageActions: { show: "always", items: "message.fork,message.copyText" } },
    });
    await conversation(few);
    const line =
      few.view
        .frame()
        .split("\n")
        .find((row) => row.includes("Fork")) ?? "";
    expect(line.indexOf("Fork")).toBeLessThan(line.indexOf("Copy"));
    expect(few.view.frame()).not.toContain("Markdown");
    await unmountMenu();

    const off = await mountMenu({
      settings: { messageActions: { show: "always", enabled: false } },
    });
    await conversation(off);
    expect(showsBar(off)).toBe(false);
  });

  it("leaves out what does not apply", async () => {
    const m = await mountMenu({
      without: ["session.fork", "session.send"],
      settings: { messageActions: { show: "always" } },
    });
    await conversation(m);
    expect(m.view.frame()).not.toContain("Fork");
    expect(m.view.frame()).not.toContain("Retry");
    expect(m.view.frame()).toContain("Quote");
  });

  it("keeps a row for the hidden bar, or none when asked not to", async () => {
    const row = async (reserveRow: boolean): Promise<number> => {
      const m = await mountMenu({ settings: { messageActions: { reserveRow } } });
      await conversation(m);
      const at = m.view
        .frame()
        .split("\n")
        .findIndex((line) => line.includes("a monad"));
      await unmountMenu();
      return at;
    };
    expect(await row(true)).toBe((await row(false)) + 1);
  });
});
