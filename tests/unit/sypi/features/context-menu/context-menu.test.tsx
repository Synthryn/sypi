import { afterEach, describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { configWith } from "../testing.tsx";
import { contextMenus } from "../../../../../apps/sypi/src/features/context-menu/controller.ts";
import { mountMenu, unmountMenu, workspaceWith } from "./harness.tsx";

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

describe("the message menu", () => {
  it("offers copying, quoting and the session actions for a message", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "How do I rebase?");
    await m.settle();
    await openOn(m, "How do I rebase?");
    for (const name of [
      "Copy text",
      "Copy as Markdown",
      "Quote in composer",
      "Edit in composer",
      "Retry from here",
      "Fork from here",
      "Pin message",
    ]) {
      expect(hasItem(m, name), name).toBe(true);
    }
  });

  it("copies the text without markdown markers, or the markdown as written", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "Use **git rebase** with `-i`.");
    await m.settle();
    await openOn(m, "Use");
    await choose(m, "Copy text");
    await openOn(m, "Use");
    await choose(m, "Copy as Markdown");
    expect(m.copied).toEqual(["Use git rebase with -i.", "Use **git rebase** with `-i`."]);
  });

  it("quotes into the prompt behind the quote prefix and hands the prompt the focus", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "first line\nsecond line");
    await m.settle();
    await openOn(m, "first line");
    await choose(m, "Quote in composer");
    expect(selectDraft(m.client.get(), "s1")).toBe("> first line\n> second line\n\n");
    expect(m.calls["composer.focus"]).toHaveLength(1);
    m.config.set(
      configWith({ contextMenu: { quotePrefix: "| " }, progress: { reduceMotion: true } }),
    );
    m.client.setDraft("s1", "");
    await openOn(m, "first line");
    await choose(m, "Quote in composer");
    expect(selectDraft(m.client.get(), "s1")).toBe("| first line\n| second line\n\n");
  });

  it("puts one of your messages back in the prompt to edit, and only yours", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "draft me");
    m.say("assistant-1", "assistant", "the reply");
    await m.settle();
    await openOn(m, "the reply");
    expect(hasItem(m, "Edit in composer")).toBe(false);
    await m.view.user.keyboard("{Escape}");
    await openOn(m, "draft me");
    await choose(m, "Edit in composer");
    expect(selectDraft(m.client.get(), "s1")).toBe("draft me");
  });

  it("retries by sending the request again, from either side of the exchange", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "explain monads");
    m.say("assistant-1", "assistant", "a monad is a burrito");
    await m.settle();
    await openOn(m, "a monad is a burrito");
    await choose(m, "Retry from here");
    expect(m.calls["session.send"]).toEqual(["explain monads"]);
  });

  it("the retry key resends the last request, and not while a run is going", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "explain monads");
    m.say("assistant-1", "assistant", "a monad is a burrito");
    await m.settle();
    expect(await m.actions.run("message.retryLast")).toMatchObject({ ok: true });
    expect(m.calls["session.send"]).toEqual(["explain monads"]);
    m.emit({ type: "run.started", sessionId: "s1", seq: m.nextSeq(), runId: "r1" });
    await m.settle();
    expect(await m.actions.run("message.retryLast")).toEqual({
      ok: false,
      reason: "A run is in progress.",
    });
    expect(m.calls["session.send"]).toEqual(["explain monads"]);
  });

  it("forks from the message the bubble ends at", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "question");
    await m.settle();
    await openOn(m, "question");
    await choose(m, "Fork from here");
    expect(m.calls["session.fork"]).toEqual(["user-1"]);
  });

  it("leaves out what the runtime cannot do", async () => {
    const m = await mountMenu({ without: ["session.fork", "session.send"] });
    m.say("user-1", "user", "question");
    await m.settle();
    await openOn(m, "question");
    expect(hasItem(m, "Fork from here")).toBe(false);
    expect(hasItem(m, "Retry from here")).toBe(false);
    expect(hasItem(m, "Copy text")).toBe(true);
  });

  it("says in the transcript why an item failed", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "question");
    await m.settle();
    m.actions.provide({
      id: "session.send",
      title: "send",
      run: () => ({ ok: false, reason: "not connected" }),
    });
    await openOn(m, "question");
    await choose(m, "Retry from here");
    expect(m.view.frame()).toContain("Retry from here: not connected");
  });
});

describe("pins", () => {
  it("pins a message, offers to unpin it, and lists it under /pins", async () => {
    const m = await mountMenu();
    m.say("assistant-1", "assistant", "remember this answer");
    await m.settle();
    await openOn(m, "remember this answer");
    await choose(m, "Pin message");
    expect(m.calls["toast.show"]).toEqual(["Pinned. /pins lists pinned messages."]);
    await openOn(m, "remember this answer");
    expect(hasItem(m, "Unpin message")).toBe(true);
    await m.view.user.keyboard("{Escape}");
    await m.actions.run("pins.open");
    await m.settle();
    expect(m.view.frame()).toContain("Pinned messages");
    // Once in the transcript and once in the pinned list.
    expect(m.view.frame().split("remember this answer").length - 1).toBeGreaterThanOrEqual(2);
  });
});

describe("the settings", () => {
  it("opens nothing and says why while context menus are off", async () => {
    const m = await mountMenu({ settings: { contextMenu: { enabled: false } } });
    m.say("user-1", "user", "question");
    await m.settle();
    await m.view.user.hover(m.view.getByText("question"));
    const result = await m.actions.run("contextmenu.open");
    await m.settle();
    expect(result).toEqual({ ok: false, reason: "Context menus are turned off in the settings" });
    expect(m.view.queryByRole("menu")).toBeNull();
    m.config.set(configWith({}));
    m.say("assistant-1", "assistant", "elsewhere");
    await m.settle();
    // The reply's mark shares its text run, hence the partial match.
    // The pointer leaves the message and comes back, as it would after the setting is changed.
    await m.view.user.hover(m.view.getByText("elsewhere", { exact: false }));
    await m.view.user.hover(m.view.getByText("question"));
    expect(await m.actions.run("contextmenu.open")).toEqual({ ok: true });
    await m.settle();
    expect(hasItem(m, "Quote in composer")).toBe(true);
  });

  it("leaves out the items the hidden list names and redraws when it changes", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "question");
    await m.settle();
    await openOn(m, "question");
    expect(hasItem(m, "Quote in composer")).toBe(true);
    m.config.set(configWith({ contextMenu: { hiddenItems: "message.quote, message.pin" } }));
    await m.settle();
    expect(hasItem(m, "Quote in composer")).toBe(false);
    expect(hasItem(m, "Pin message")).toBe(false);
    expect(hasItem(m, "Copy text")).toBe(true);
  });

  it("takes every label from the settings and drops an item whose label is empty", async () => {
    const m = await mountMenu({
      settings: { contextMenu: { messageCopyText: "Duplicate", messageCopyMarkdown: "" } },
    });
    m.say("user-1", "user", "question");
    await m.settle();
    await openOn(m, "question");
    expect(hasItem(m, "Duplicate")).toBe(true);
    expect(hasItem(m, "Copy text")).toBe(false);
    expect(hasItem(m, "Copy as Markdown")).toBe(false);
  });

  it("tells the person what to do when nothing is hovered or focused", async () => {
    const m = await mountMenu();
    await m.settle();
    expect(await m.actions.run("contextmenu.open")).toEqual({
      ok: false,
      reason: "Point at a message or focus a card, then open the menu",
    });
  });
});

describe("links, files and code blocks of a message", () => {
  const body = [
    "See https://example.com/docs and src/app.ts:7 (not src/missing.ts).",
    "",
    "```ts",
    "export const a = 1;",
    "```",
  ].join("\n");

  async function mountWithBody(settings: Record<string, Record<string, unknown>> = {}) {
    const workspace = workspaceWith({ "src/app.ts": "export {};\n" });
    const m = await mountMenu({ workspace, settings, rows: 50 });
    m.say("assistant-1", "assistant", body);
    await m.settle();
    return { m, workspace };
  }

  it("adds open, copy and attach items for the link, the existing file and the block", async () => {
    const { m } = await mountWithBody();
    await openOn(m, "See");
    expect(hasItem(m, "Open https://example.com/docs")).toBe(true);
    expect(hasItem(m, "Copy link https://example.com/docs")).toBe(true);
    expect(hasItem(m, "Open src/app.ts")).toBe(true);
    expect(hasItem(m, "Attach src/app.ts")).toBe(true);
    expect(hasItem(m, "Open src/missing.ts")).toBe(false);
    expect(hasItem(m, "Copy ts block 1")).toBe(true);
    expect(hasItem(m, "Save ts block 1 to file…")).toBe(true);
    expect(hasItem(m, "Open ts block 1 in editor")).toBe(true);
  });

  it("offers no editor item when no editor pane is installed", async () => {
    const workspace = workspaceWith({ "src/app.ts": "export {};\n" });
    const m = await mountMenu({ workspace, rows: 50, without: ["panes.nvim.open"] });
    m.say("assistant-1", "assistant", body);
    await m.settle();
    await openOn(m, "See");
    expect(hasItem(m, "Open src/app.ts")).toBe(false);
    expect(hasItem(m, "Open ts block 1 in editor")).toBe(false);
    expect(hasItem(m, "Attach src/app.ts")).toBe(true);
    expect(hasItem(m, "Copy ts block 1")).toBe(true);
  });

  it("copies exactly the code of the block, the path, and the link", async () => {
    const { m } = await mountWithBody();
    await openOn(m, "See");
    await choose(m, "Copy ts block 1");
    await openOn(m, "See");
    await choose(m, "Copy path src/app.ts");
    await openOn(m, "See");
    await choose(m, "Copy link https://example.com/docs");
    expect(m.copied).toEqual(["export const a = 1;", "src/app.ts", "https://example.com/docs"]);
  });

  it("opens the file in the editor pane at the line the message names, and attaches it as a mention", async () => {
    const { m } = await mountWithBody();
    await openOn(m, "See");
    await choose(m, "Open src/app.ts");
    expect(m.calls["panes.nvim.open"]).toEqual(["src/app.ts:7"]);
    m.client.setDraft("s1", "look at");
    await openOn(m, "See");
    await choose(m, "Attach src/app.ts");
    expect(selectDraft(m.client.get(), "s1")).toBe("look at @src/app.ts ");
  });

  it("limits each kind of item by its setting", async () => {
    const { m } = await mountWithBody({
      contextMenu: { maxLinks: 0, maxPaths: 0, maxCodeBlocks: 0 },
    });
    await openOn(m, "See");
    expect(hasItem(m, "Copy text")).toBe(true);
    expect(hasItem(m, "Open https://example.com/docs")).toBe(false);
    expect(hasItem(m, "Open src/app.ts")).toBe(false);
    expect(hasItem(m, "Copy ts block 1")).toBe(false);
  });
});

describe("items added through the registry", () => {
  it("shows an item another feature registers, runs it with the message, and drops it when removed", async () => {
    const m = await mountMenu();
    m.say("user-1", "user", "question");
    await m.settle();
    const seen: string[] = [];
    const remove = contextMenus.registry.register<{ ids: string[] }>({
      id: "demo.share",
      target: "message",
      label: () => "Share…",
      run: (target) => void seen.push(target.payload.ids.join()),
    });
    await openOn(m, "question");
    await choose(m, "Share…");
    expect(seen).toEqual(["user-1"]);
    remove();
    await openOn(m, "question");
    expect(hasItem(m, "Share…")).toBe(false);
    expect(hasItem(m, "Copy text")).toBe(true);
  });
});
