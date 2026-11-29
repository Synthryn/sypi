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
    await m.view.user.keyboard("{Control>}s{/Control}");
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
    expect(m.view.frame()).not.toContain("Tab leaves");
  });

  it("the hint names the chosen key and its wording is a setting", async () => {
    const { m } = await mount({ pluginViews: { textAreaHint: "go with {key}" } });
    expect(m.view.frame()).toContain("go with ctrl+s");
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
});
