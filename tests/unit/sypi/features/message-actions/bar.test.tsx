import { showFocus } from "../../../../helpers/sytui-version.ts";
import { afterEach, describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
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

// The buttons are icons: the Markdown one is Ⓜ, Retry ↻, Fork Ψ, Quote ❝, Pin ⚑.
const MARKDOWN = "\u24c2";
const count = (m: Mounted, glyph: string): number => m.view.frame().split(glyph).length - 1;
const showsBar = (m: Mounted): boolean => count(m, MARKDOWN) > 0;
const named = (m: Mounted, name: string): boolean =>
  m.view.queryByRole("button", { name }) !== null;

describe("message action bar", () => {
  it("shows under the hovered message only", async () => {
    const m = await mountMenu();
    await conversation(m);
    expect(showsBar(m)).toBe(false);
    await hover(m, "a monad is a burrito");
    expect(showsBar(m)).toBe(true);
    expect(count(m, MARKDOWN)).toBe(1);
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
    expect(named(m, "Unpin")).toBe(true);
  });

  it("opens from the keyboard by default even when the menu does not focus messages", async () => {
    const m = await mountMenu({ settings: { contextMenu: { focusMessages: false } } });
    await conversation(m);
    expect(showsBar(m)).toBe(false);
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}");
    await m.settle();
    expect(showsBar(m)).toBe(true);
  });

  it("follows the settings: always, focus only, which actions, and off", async () => {
    const always = await mountMenu({ settings: { messageActions: { show: "always" } } });
    await conversation(always);
    expect(count(always, MARKDOWN)).toBe(2);
    await unmountMenu();

    const focusOnly = await mountMenu({ settings: { messageActions: { show: "focus" } } });
    await conversation(focusOnly);
    await hover(focusOnly, "a monad is a burrito");
    expect(showsBar(focusOnly)).toBe(false);
    await showFocus(focusOnly.view.user);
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
        .find((row) => row.includes("\u03a8")) ?? "";
    expect(line.indexOf("\u03a8")).toBeLessThan(line.indexOf("\u29c9"));
    expect(count(few, MARKDOWN)).toBe(0);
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
    expect(count(m, "\u03a8")).toBe(0);
    expect(count(m, "\u21bb")).toBe(0);
    expect(count(m, "\u275d")).toBe(2);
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

  it("names every icon button", async () => {
    const m = await mountMenu();
    await conversation(m);
    await hover(m, "a monad is a burrito");
    for (const name of ["Copy", "Markdown", "Retry", "Fork", "Quote", "Pin"]) {
      expect(named(m, name)).toBe(true);
    }
  });

  it("opens on a tap of the message, stays while the pointer is elsewhere, and closes on the next tap", async () => {
    const m = await mountMenu();
    await conversation(m);
    const tap = async (): Promise<void> => {
      await m.view.user.press(m.view.getByText("a monad is a burrito", { exact: false }));
      await m.settle();
    };
    await tap();
    await hover(m, "explain monads");
    expect(count(m, MARKDOWN)).toBe(2);
    await tap();
    await hover(m, "explain monads");
    expect(count(m, MARKDOWN)).toBe(1);
  });

  it("keeps the newest reply's bar showing when asked, and only that one", async () => {
    const off = await mountMenu();
    await conversation(off);
    expect(showsBar(off)).toBe(false);
    await unmountMenu();
    const on = await mountMenu({ settings: { messageActions: { latest: true } } });
    await conversation(on);
    on.say("user-2", "user", "and comonads?");
    on.say("assistant-2", "assistant", "a comonad is a burrito in reverse");
    await on.settle();
    expect(count(on, MARKDOWN)).toBe(1);
    expect(on.view.frame().indexOf(MARKDOWN)).toBeGreaterThan(
      on.view.frame().indexOf("in reverse"),
    );
  });
});

describe("message action bar names and place", () => {
  it("names the button under the pointer", async () => {
    const m = await mountMenu();
    await conversation(m);
    await hover(m, "a monad is a burrito");
    expect(m.view.frame()).not.toContain("Markdown");
    await m.view.user.hover(m.view.getByRole("button", { name: "Markdown" }));
    await m.settle();
    expect(m.view.frame()).toContain("Markdown");
  });
});
