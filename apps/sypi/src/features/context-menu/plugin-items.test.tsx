import { afterEach, describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import { setPluginNames } from "../tool-cards/plugin-names.ts";
import { mountMenu, unmountMenu, workspaceWith } from "./harness.tsx";
import { setPluginMenus } from "./plugin-items.ts";

afterEach(async () => {
  setPluginMenus([]);
  setPluginNames([]);
  await unmountMenu();
});

type Mounted = Awaited<ReturnType<typeof mountMenu>>;

const REVIEW = [
  { id: "review-file", target: "path" as const, label: "Review this file", command: "review" },
  { id: "review-code", target: "code" as const, label: "Review this code", command: "review" },
  { id: "review-text", target: "message" as const, label: "Review this reply", command: "review" },
];

/** The review package is installed and its `review` command is on offer; returns what it was asked. */
function installReview(m: Mounted, enabled = true): string[] {
  const asked: string[] = [];
  setPluginNames([{ id: "review", displayName: "Code review", tools: [] }]);
  setPluginMenus([{ id: "review", enabled, menus: REVIEW }]);
  m.actions.register({
    id: "plugin.command.review.review",
    title: "review",
    palette: false,
    run: (argument) => void asked.push(argument ?? ""),
  });
  return asked;
}

async function openOn(m: Mounted, text: string): Promise<void> {
  await m.view.user.hover(m.view.getByText(text, { exact: false }));
  await m.actions.run("contextmenu.open");
  await m.settle();
}

const hasItem = (m: Mounted, name: string): boolean =>
  m.view.queryByRole("menuitem", { name }) !== null;

async function say(m: Mounted, text: string): Promise<void> {
  m.say("assistant-1", "assistant", text);
  await m.settle();
}

describe("items a package adds to the menu", () => {
  it("offers its item on a file path, under the package's name, and runs its command with the path", async () => {
    const workspace = workspaceWith({ "src/app.ts": "export {};\n" });
    const m = await mountMenu({ workspace });
    const asked = installReview(m);
    await say(m, "See src/app.ts for details.");
    await openOn(m, "See src");
    expect(hasItem(m, "Review this file")).toBe(true);
    expect(m.view.frame()).toContain("Code review");
    await m.view.user.press(m.view.getByRole("menuitem", { name: "Review this file" }));
    m.client.flush();
    await m.settle();
    expect(asked).toEqual(["src/app.ts"]);
  });

  it("gives a code block's text and a message's markdown to the command", async () => {
    const m = await mountMenu();
    const asked = installReview(m);
    await say(m, "Try this:\n\n```ts\nconst a = 1;\n```");
    await openOn(m, "Try this");
    await m.view.user.press(m.view.getByRole("menuitem", { name: "Review this code" }));
    await openOn(m, "Try this");
    await m.view.user.press(m.view.getByRole("menuitem", { name: "Review this reply" }));
    m.client.flush();
    await m.settle();
    expect(asked).toEqual(["const a = 1;", "Try this:\n\n```ts\nconst a = 1;\n```"]);
  });

  it("leaves out items of a disabled package and of a command that is not on offer", async () => {
    const m = await mountMenu();
    installReview(m, false);
    await say(m, "plain reply");
    await openOn(m, "plain reply");
    expect(hasItem(m, "Review this reply")).toBe(false);
    setPluginMenus([{ id: "review", menus: REVIEW }]);
    await m.settle();
    expect(hasItem(m, "Review this reply")).toBe(true);
    setPluginMenus([
      {
        id: "review",
        menus: [{ id: "x", target: "message", label: "Review this reply", command: "absent" }],
      },
    ]);
    await m.settle();
    expect(hasItem(m, "Review this reply")).toBe(false);
  });

  it("follows the settings: items off, no heading, a custom heading, hidden by id", async () => {
    const m = await mountMenu();
    installReview(m);
    await say(m, "plain reply");
    await openOn(m, "plain reply");
    expect(m.view.frame()).toContain("Code review");

    m.config.set(configWith({ contextMenu: { pluginHeading: "From {plugin}" } }));
    await m.settle();
    expect(m.view.frame()).toContain("From Code review");

    m.config.set(configWith({ contextMenu: { pluginHeading: "" } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("Code review");
    expect(hasItem(m, "Review this reply")).toBe(true);

    m.config.set(configWith({ contextMenu: { hiddenItems: "plugin.review.review-text" } }));
    await m.settle();
    expect(hasItem(m, "Review this reply")).toBe(false);

    m.config.set(configWith({ contextMenu: { pluginItems: false } }));
    await m.settle();
    expect(hasItem(m, "Review this reply")).toBe(false);
  });

  it("says in the transcript why the command refused", async () => {
    const m = await mountMenu();
    installReview(m);
    m.actions.provide({
      id: "plugin.command.review.review",
      title: "review",
      run: () => ({ ok: false, reason: "no reviewer is bound" }),
    });
    await say(m, "plain reply");
    await openOn(m, "plain reply");
    await m.view.user.press(m.view.getByRole("menuitem", { name: "Review this reply" }));
    m.client.flush();
    await m.settle();
    expect(m.view.frame()).toContain("Review this reply: no reviewer is bound");
  });
});
