import { afterEach, describe, expect, it } from "vitest";
import { REVEAL_ACTION } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { mountMenu, unmountMenu } from "./harness.tsx";
import { configWith } from "../testing.tsx";
import type { PinStorage } from "../../../../../apps/sypi/src/features/context-menu/pins.ts";

afterEach(unmountMenu);

type Mounted = Awaited<ReturnType<typeof mountMenu>>;

function memoryFile(initial?: string): PinStorage & { text: string | undefined; writes: number } {
  const file = {
    text: initial,
    writes: 0,
    read: () => file.text,
    write(text: string) {
      file.text = text;
      file.writes += 1;
    },
  };
  return file;
}

async function pin(m: Mounted, text: string): Promise<void> {
  await m.view.user.hover(m.view.getByText(text, { exact: false }));
  await m.actions.run("contextmenu.open");
  await m.settle();
  await m.view.user.press(m.view.getByRole("menuitem", { name: "Pin message" }));
  m.client.flush();
  await m.settle();
}

async function openPins(m: Mounted): Promise<void> {
  await m.actions.run("pins.open");
  await m.settle();
}

describe("pins that survive a restart", () => {
  it("lists a pin in a new run, before its message has been loaded", async () => {
    const file = memoryFile();
    const first = await mountMenu({ pins: file });
    first.say("assistant-1", "assistant", "remember this answer");
    await first.settle();
    await pin(first, "remember this answer");
    expect(file.text).toContain("remember this answer");
    await unmountMenu();

    const second = await mountMenu({ pins: file });
    await openPins(second);
    expect(second.view.frame()).toContain("remember this answer");
    expect(second.view.frame()).toContain("Unpin: remember this answer");
  });

  it("keeps pins apart by session", async () => {
    const file = memoryFile(
      JSON.stringify({ other: [{ id: "assistant-9", role: "assistant", text: "elsewhere" }] }),
    );
    const m = await mountMenu({ pins: file });
    await openPins(m);
    expect(m.view.frame()).not.toContain("elsewhere");
    expect(m.view.frame()).toContain("No messages are pinned in this session");
  });

  it("ignores a file that is not a list of pins", async () => {
    const m = await mountMenu({ pins: memoryFile("{ not json") });
    await openPins(m);
    expect(m.view.frame()).toContain("No messages are pinned in this session");
  });

  it("writes and reads nothing while remembering pins is off, and writes again when it is on", async () => {
    const kept = JSON.stringify({
      s1: [{ id: "assistant-1", role: "assistant", text: "from before" }],
    });
    const file = memoryFile(kept);
    const m = await mountMenu({ pins: file, settings: { contextMenu: { persistPins: false } } });
    m.say("assistant-2", "assistant", "fresh answer");
    await m.settle();
    await openPins(m);
    expect(m.view.frame()).toContain("No messages are pinned in this session");
    expect(m.view.frame()).not.toContain("from before");
    await m.view.user.keyboard("{Escape}");
    await pin(m, "fresh answer");
    expect(file.writes).toBe(0);
    expect(file.text).toBe(kept);
    m.config.set(configWith({ progress: { reduceMotion: true } }));
    // A user message: a second assistant message would share the first one's menu.
    m.say("user-3", "user", "later question");
    await m.settle();
    await pin(m, "later question");
    expect(file.text).toContain("later question");
  });
});

describe("the pins panel", () => {
  it("scrolls to the message a pin names", async () => {
    const m = await mountMenu();
    const revealed: (string | undefined)[] = [];
    m.actions.provide({
      id: REVEAL_ACTION,
      title: "reveal",
      palette: false,
      run: (id) => void revealed.push(id),
    });
    m.say("assistant-1", "assistant", "remember this answer");
    await m.settle();
    await pin(m, "remember this answer");
    await openPins(m);
    await m.view.user.keyboard("{Enter}");
    expect(revealed).toEqual(["assistant-1"]);
  });

  it("unpins from the list and keeps the others", async () => {
    const file = memoryFile(
      JSON.stringify({ s1: [{ id: "assistant-1", role: "assistant", text: "first answer" }] }),
    );
    const m = await mountMenu({ pins: file });
    m.say("assistant-2", "assistant", "second answer");
    await m.settle();
    await pin(m, "second answer");
    await openPins(m);
    await m.view.user.keyboard("Unpin: first");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(JSON.parse(file.text ?? "{}")).toEqual({
      s1: [{ id: "assistant-2", role: "assistant", text: "second answer" }],
    });
    expect(m.view.frame()).not.toContain("Unpin:");
    await openPins(m);
    expect(m.view.frame()).toContain("Unpin: second answer");
    expect(m.view.frame()).not.toContain("Unpin: first answer");
  });
});
