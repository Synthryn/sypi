import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "./index.tsx";
import { delivery, fakeViews, holdBack } from "./testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const notes = (rows: number): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Notes",
  children: [
    {
      kind: "input",
      nodeId: "body",
      label: "Body",
      value: "one",
      maxBytes: 200,
      multiline: true,
      rows,
    },
    { kind: "button", nodeId: "after", label: "After" },
  ],
});

async function mount(settings: Record<string, Record<string, unknown>> = {}, rows = 3) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root: notes(rows), kind: "form" })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    settings,
    columns: 90,
    rows: 60,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  await m.view.user.press(m.view.getByRole("textbox"));
  return { m, fake };
}

// Ctrl+Enter as a terminal with the enhanced keyboard protocol reports it.
const CTRL_ENTER = "\u001b[13;5u";
const ALT_ENTER = "\u001b[13;3u";
const lines = (m: Awaited<ReturnType<typeof mount>>["m"]) => m.view.frame().split("\n").length;

describe("a package's multi-line text field", () => {
  it("Enter starts a new line and the send key sends every line", async () => {
    const { m, fake } = await mount();
    await m.view.user.keyboard("{End}{Enter}two");
    await m.settle();
    expect(fake.actions).toEqual([]);
    await m.view.user.type(CTRL_ENTER);
    await m.settle();
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["body", { kind: "input", text: "one\ntwo" }],
    ]);
  });

  it("the send key setting picks the key", async () => {
    const { m, fake } = await mount({ pluginViews: { submitKey: "alt+enter" } });
    await m.view.user.type(CTRL_ENTER);
    await m.settle();
    expect(fake.actions).toEqual([]);
    await m.view.user.type(ALT_ENTER);
    await m.settle();
    expect(fake.actions).toHaveLength(1);
  });

  it("Ctrl+S sends in a terminal that cannot report modified Enter", async () => {
    const { m, fake } = await mount({ pluginViews: { submitKey: "ctrl+s" } });
    await m.view.user.type(CTRL_ENTER);
    await m.settle();
    expect(fake.actions).toEqual([]);
    await m.view.user.keyboard("{Control>}s{/Control}");
    await m.settle();
    expect(fake.actions.map(({ nodeId }) => nodeId)).toEqual(["body"]);
  });

  it("never leaves only the Apply button and hides the hint", async () => {
    const { m, fake } = await mount({ pluginViews: { submitKey: "never" } });
    await m.view.user.type(CTRL_ENTER);
    await m.settle();
    expect(fake.actions).toEqual([]);
    expect(m.view.frame()).not.toContain("Buttons see");
  });

  it("the hint names the chosen key and its wording is a setting", async () => {
    const { m } = await mount({ pluginViews: { textAreaHint: "go with {key}" } });
    expect(m.view.frame()).toContain("go with ctrl+enter");
  });

  it("the lines setting caps how tall the field is drawn", async () => {
    const capped = await mount({ pluginViews: { textAreaMaxRows: 4 } }, 16);
    const short = lines(capped.m);
    await unmount?.();
    const open = await mount({ pluginViews: { textAreaMaxRows: 16 } }, 16);
    expect(lines(open.m)).toBeGreaterThan(short);
  });

  it("Tab leaves the field for the next control", async () => {
    const { m, fake } = await mount();
    await m.view.user.keyboard("{Tab}{Tab}");
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(fake.actions.map(({ nodeId }) => nodeId)).toEqual(["after"]);
  });

  it("a button beside the field sends what was typed first, once", async () => {
    const { m, fake } = await mount();
    await m.view.user.keyboard("{End}{Enter}two");
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /After/u }));
    // A package that never answers the field leaves the button waiting a moment for a new view.
    await new Promise((done) => setTimeout(done, 600));
    await m.settle();
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["body", { kind: "input", text: "one\ntwo" }],
      ["after", { kind: "press" }],
    ]);
  });

  it("a package that answers the field with a new view still gets the press, on the new handle", async () => {
    const { m, fake } = await mount();
    const send = fake.views.action.bind(fake.views);
    (fake.views as { action: typeof send }).action = (request) => {
      const sent = send(request);
      if (request.nodeId === "body")
        fake.set({ deliveries: [delivery({ root: notes(3), kind: "form", revision: "2" })] });
      return sent;
    };
    await m.view.user.keyboard("{End}{Enter}two");
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /After/u }));
    await m.settle();
    expect(fake.actions.map(({ nodeId, actionId }) => [nodeId, actionId])).toEqual([
      ["body", "action-body-1"],
      ["after", "action-after-2"],
    ]);
  });
});

describe("a package's one-line field", () => {
  it("a button beside it sends what was typed first, like a multi-line field", async () => {
    const fake = fakeViews();
    const root: PublicClientNode = {
      kind: "group",
      nodeId: "root",
      label: "Pad",
      children: [
        { kind: "input", nodeId: "name", label: "Name", value: "", maxBytes: 100 },
        { kind: "button", nodeId: "save", label: "Save" },
      ],
    };
    fake.set({ deliveries: [delivery({ root, kind: "form" })] });
    const release = holdBack(fake);
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
      columns: 90,
      rows: 60,
    });
    release(m);
    unmount = () => m.view.unmount();
    await m.settle();
    await m.view.user.press(m.view.getByRole("textbox"));
    await m.view.user.keyboard("ld-pad");
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /Save/u }));
    await new Promise((done) => setTimeout(done, 600));
    await m.settle();
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["name", { kind: "input", text: "ld-pad" }],
      ["save", { kind: "press" }],
    ]);
  });
});
