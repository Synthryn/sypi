import { showFocus } from "../../../../helpers/sytui-version.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { eventually } from "../../../../helpers/eventually.ts";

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

  it("with the Ctrl+Enter default, Alt+Enter sends too", async () => {
    const { m, fake } = await mount();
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
    await showFocus(m.view.user);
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
    await eventually(() => expect(fake.actions).toHaveLength(2));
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
    await eventually(() => expect(fake.actions).toHaveLength(2));
    await m.settle();
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["name", { kind: "input", text: "ld-pad" }],
      ["save", { kind: "press" }],
    ]);
  });
});

describe("a form of a one-line and a multi-line field", () => {
  it("carries both values to Save when the package republishes on every change", async () => {
    const fake = fakeViews();
    let revision = 1;
    const values = { name: "", notes: "" };
    const form = (): PublicClientNode => ({
      kind: "group",
      nodeId: "root",
      label: "Pad",
      children: [
        { kind: "input", nodeId: "name", label: "Name", value: values.name, maxBytes: 100 },
        {
          kind: "input",
          nodeId: "notes",
          label: "Notes",
          value: values.notes,
          maxBytes: 1000,
          multiline: true,
          rows: 3,
        },
        { kind: "button", nodeId: "save", label: "Save" },
      ],
    });
    // A republished view is a new delivery with new handles, as the runtime makes it.
    const publish = (): void => {
      revision += 1;
      fake.set({
        deliveries: [
          delivery({
            deliveryId: `d${revision}`,
            root: form(),
            kind: "form",
            revision: String(revision),
          }),
        ],
      });
    };
    fake.set({ deliveries: [delivery({ root: form(), kind: "form" })] });
    const release = holdBack(fake);
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
      columns: 90,
      rows: 60,
    });
    release(m);
    unmount = () => m.view.unmount();
    const held: (() => void)[] = [];
    const send = fake.views.action.bind(fake.views);
    (fake.views as { action: typeof send }).action = async (request) => {
      const sent = await send(request);
      if (request.value.kind === "input") {
        if (request.nodeId === "name" || request.nodeId === "notes")
          values[request.nodeId] = request.value.text;
        held.push(publish);
      }
      return sent;
    };
    await m.settle();
    await m.view.user.press(m.view.getByText("Name"));
    await m.view.user.keyboard("ld-pad{Tab}{Tab}");
    await m.view.user.keyboard("line one");
    await m.view.user.press(m.view.getByRole("button", { name: /Save/u }));
    // Save sends the name, waits for its new view, sends the notes, waits again, then presses.
    const answer = async (): Promise<void> => {
      await eventually(() => expect(held).not.toEqual([]));
      held.shift()?.();
      await m.settle();
    };
    await answer();
    await answer();
    await eventually(() => expect(fake.actions).toHaveLength(3));
    await m.settle();
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["name", { kind: "input", text: "ld-pad" }],
      ["notes", { kind: "input", text: "line one" }],
      ["save", { kind: "press" }],
    ]);
    // Every send used the handle of the view that was current then.
    expect(fake.actions.map(({ actionId }) => actionId)).toEqual([
      "action-name-1",
      "action-notes-2",
      "action-save-3",
    ]);
  });

  it("keeps typed text when the package publishes the view again with the field unchanged", async () => {
    const fake = fakeViews();
    const root: PublicClientNode = {
      kind: "group",
      nodeId: "root",
      label: "Pad",
      children: [
        { kind: "input", nodeId: "notes", label: "Notes", value: "", maxBytes: 100 },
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
    await m.view.user.keyboard("kept");
    await m.settle();
    fake.set({ deliveries: [delivery({ deliveryId: "d2", root, kind: "form", revision: "2" })] });
    await m.settle();
    expect(m.view.frame()).toContain("kept");
    await m.view.user.press(m.view.getByRole("button", { name: /Save/u }));
    await eventually(() => expect(fake.actions).toHaveLength(2));
    await m.settle();
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["notes", { kind: "input", text: "kept" }],
      ["save", { kind: "press" }],
    ]);
  });
});
