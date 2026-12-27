import { CHOICE_ROLE, RENAMED_SYTUI } from "../../../../helpers/sytui-version.ts";
import { setPluginNames } from "../../../../../apps/sypi/src/features/tool-cards/plugin-names.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import { createPluginViews } from "../../../../../apps/sypi/src/features/plugin-views/model.ts";
import {
  commandRecord,
  delivery,
  fakeViews,
  holdBack,
  type FakeViews,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(fake: FakeViews, settings: Record<string, Record<string, unknown>> = {}) {
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    settings,
    columns: 90,
    // Room for the whole form under the default panel cap.
    rows: 40,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return m;
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp, role: typeof CHOICE_ROLE = "button") => {
  await m.view.user.press(m.view.getByRole(role, { name }));
  await m.settle();
};

const PREFERENCES: PublicClientNode = {
  kind: "group",
  nodeId: "root",
  label: "Preferences",
  children: [
    { kind: "text", nodeId: "intro", text: "Choose preferences" },
    { kind: "input", nodeId: "name", label: "Name", value: "Ada", maxBytes: 64 },
    {
      kind: "choice",
      nodeId: "color",
      label: "Color",
      options: [
        { id: "blue", label: "Blue" },
        { id: "red", label: "Red" },
      ],
      selectedId: "blue",
    },
    { kind: "button", nodeId: "save", label: "Save" },
    { kind: "button", nodeId: "later", label: "Later" },
  ],
};

describe("portable plugin views", () => {
  it("forms and choices send attachment-bound actions, each handle once", async () => {
    const fake = fakeViews();
    fake.set({
      deliveries: [
        delivery({
          root: PREFERENCES,
          kind: "form",
          rich: { kind: "table", columns: ["Job", "State"], rows: [["Compile", "Ready"]] },
        }),
      ],
    });
    const m = await mount(fake);
    const frame = m.view.frame();
    for (const text of ["Choose preferences", "Compile", "Ready", "Plugin", "Preferences"]) {
      expect(frame).toContain(text);
    }

    await m.view.user.press(m.view.getByRole("textbox"));
    await m.view.user.keyboard("{End} Lovelace");
    await m.settle();
    await press(m, /^Apply$/u);
    await press(m, /^Red$/u, CHOICE_ROLE);
    await press(m, /^Save$/u);
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["name", { kind: "input", text: "Ada Lovelace" }],
      ["color", { kind: "choice", optionId: "red" }],
      ["save", { kind: "press" }],
    ]);
    expect(fake.actions[2]).toMatchObject({
      actionId: "action-save-1",
      actionNonce: "nonce-save",
      scope: { viewRevision: "1" },
    });

    // A used handle does nothing a second time; a button never pressed still works.
    await press(m, /^Save$/u);
    expect(fake.actions).toHaveLength(3);
    await press(m, /^Later$/u);
    expect(fake.actions).toHaveLength(4);

    // A replacement view brings fresh handles, so the same control works again.
    fake.set({ deliveries: [delivery({ root: PREFERENCES, kind: "form", revision: "2" })] });
    await m.settle();
    await press(m, /^Save$/u);
    expect(fake.actions.at(-1)).toMatchObject({ actionId: "action-save-2" });
  });

  it("lists more than three options on a surface, the chosen one marked with a check", async () => {
    const fake = fakeViews();
    const options = ["Draft", "Review", "Ready", "Shipped"].map((label) => ({
      id: label.toLowerCase(),
      label,
    }));
    fake.set({
      deliveries: [
        delivery({
          root: {
            kind: "group",
            nodeId: "root",
            label: "Stage",
            children: [
              { kind: "choice", nodeId: "stage", label: "Stage", options, selectedId: "draft" },
            ],
          },
        }),
      ],
    });
    const m = await mount(fake);
    const lines = m.view.frame().split("\n");
    expect(options).toHaveLength(4);
    for (const { label } of options) expect(lines.some((l) => l.includes(label))).toBe(true);
    expect(lines.find((l) => l.includes("Draft"))).toMatch(/✓|✔/u);
    expect(lines.find((l) => l.includes("Ready"))).not.toMatch(/✓|✔/u);
    await press(m, /^Ready$/u);
    expect(fake.actions.at(-1)?.value).toEqual({ kind: "choice", optionId: "ready" });
  });

  it("Enter in an input sends its text like the apply button", async () => {
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ root: PREFERENCES, kind: "form" })] });
    const m = await mount(fake);
    await m.view.user.press(m.view.getByRole("textbox"));
    await m.view.user.keyboard("{End}!{Enter}");
    await m.settle();
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["name", { kind: "input", text: "Ada!" }],
    ]);
  });

  it("a detached view and a control without a handle send nothing", async () => {
    const fake = fakeViews();
    const shown = delivery({ root: PREFERENCES, unbound: ["later"] });
    fake.set({ deliveries: [shown] });
    const model = createPluginViews(fake.views, () => configWith({}).pluginViews);
    // Controls a package drew without a handle are inert, however they are pressed.
    expect(await model.dispatch("d1", "later", { kind: "press" })).toBe(false);
    expect(model.state.get().status["d1"]).toBe(configWith({}).pluginViews.unavailableText);
    expect(await model.dispatch("d1", "save", { kind: "press" })).toBe(true);

    model.dispose();
    expect(await model.dispatch("d1", "color", { kind: "choice", optionId: "red" })).toBe(false);
    // Once the view left, its callback is stale: the runtime hears nothing of it.
    const live = createPluginViews(fake.views, () => configWith({}).pluginViews);
    fake.set({ deliveries: [] });
    expect(await live.dispatch("d1", "color", { kind: "choice", optionId: "red" })).toBe(false);
    expect(fake.actions.map(({ nodeId }) => nodeId)).toEqual(["save"]);
    live.dispose();
  });

  it("the host's frame names the package and encloses content that poses as an approval", async () => {
    const root: PublicClientNode = {
      kind: "group",
      nodeId: "root",
      label: "SyPi approval",
      children: [
        {
          kind: "choice",
          nodeId: "choice",
          label: "SyPi approval",
          selectedId: null,
          options: [
            { id: "once-a", label: "Allow Once" },
            { id: "once-b", label: "Allow Once" },
          ],
        },
      ],
    };
    const send = async (keys: string) => {
      const fake = fakeViews();
      fake.set({
        deliveries: [delivery({ root, packageId: "untrusted-package", kind: "choices" })],
      });
      const m = await mount(fake);
      const frame = m.view.frame();
      expect(frame.indexOf("Untrusted package")).toBeLessThan(frame.indexOf("SyPi approval"));
      expect(frame).not.toContain("Plugin content");
      await m.view.user.keyboard(keys);
      await m.settle();
      const sent = fake.actions.map(({ value }) => value);
      await unmount?.();
      return sent;
    };
    // Two choices with the same label are two different choices.
    // The renamed build makes the group one Tab stop that the arrows move in.
    expect(await send("{Enter}")).toEqual([{ kind: "choice", optionId: "once-a" }]);
    expect(await send(RENAMED_SYTUI ? "{ArrowRight}{Enter}" : "{Tab}{Enter}")).toEqual([
      { kind: "choice", optionId: "once-b" },
    ]);
  });

  it("the header names the package and the view once, with no generic label", async () => {
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ root: PREFERENCES, packageId: "ssh-hosts" })] });
    const frame = (await mount(fake)).view.frame();
    expect(frame).toContain("Ssh hosts");
    expect(frame.split("Preferences").length - 1).toBe(1);
    expect(frame).not.toContain("Plugin content");
  });

  it("the header uses the display name the package declared", async () => {
    setPluginNames([{ id: "ssh-hosts", displayName: "SSH hosts", tools: [] }]);
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ root: PREFERENCES, packageId: "ssh-hosts" })] });
    const frame = (await mount(fake)).view.frame();
    setPluginNames([]);
    expect(frame).toContain("SSH hosts");
    expect(frame).not.toContain("Ssh hosts");
  });

  it("the frame's wording and the views themselves follow the settings", async () => {
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ root: PREFERENCES, packageId: "prefs" })] });
    const m = await mount(fake, {
      pluginViews: {
        frameTitle: "from {package}",
        frameStart: "BEGIN",
        applyLabel: "Send {label}",
      },
      ui: { labels: "all" },
    });
    const frame = m.view.frame();
    for (const text of ["from Prefs", "BEGIN", "Send Name"]) expect(frame).toContain(text);
    const hidden = await mount(fake, { pluginViews: { show: false } });
    expect(hidden.view.frame()).not.toContain("Choose preferences");
  });
});

const titled = (label: string, inner: string): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label,
  children: [
    {
      kind: "group",
      nodeId: "inner",
      label: inner,
      children: [{ kind: "text", nodeId: "t", text: "one line" }],
    },
  ],
});

describe("a panel's title", () => {
  const count = async (root: PublicClientNode): Promise<number> => {
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ root })] });
    const m = await mount(fake);
    return m.view.frame().split("Backlog").length - 1;
  };

  it("is drawn once when the plugin's own group repeats it", async () => {
    expect(await count(titled("Backlog", "Backlog"))).toBe(1);
    await unmount?.();
    expect(await count(titled("Backlog", "backlog:"))).toBe(1);
  });

  it("keeps a section with a different name", async () => {
    expect(await count(titled("Backlog", "Backlog items"))).toBe(2);
  });
});

describe("package commands", () => {
  it("a package command runs with the typed text as its argument and leaves with its package", async () => {
    const fake = fakeViews();
    fake.set({
      records: [commandRecord("plan", "plan", "Create or inspect a planning checklist")],
    });
    const m = await mount(fake);
    const action = m.actions.get("plugin.command.plan.plan");
    expect(action?.slash).toEqual(["plan"]);
    expect(action?.title).toBe("Plan");
    expect(action?.subtitle).toBe("Create or inspect a planning checklist");
    expect(await m.actions.run("plugin.command.plan.plan", "write the migration")).toEqual({
      ok: true,
    });
    expect(await m.actions.run("plugin.command.plan.plan")).toEqual({ ok: true });
    expect(fake.runs).toEqual([
      { packageId: "plan", name: "plan", text: "write the migration" },
      { packageId: "plan", name: "plan", text: undefined },
    ]);
    fake.set({ records: [] });
    expect(m.actions.get("plugin.command.plan.plan")).toBeUndefined();
  });

  it("hidden commands and commands another action already uses get no slash command", async () => {
    const fake = fakeViews();
    fake.set({
      records: [
        commandRecord("memory", "memory-list"),
        commandRecord("goal", "goal"),
        commandRecord("plan", "plan"),
      ],
    });
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), [], {
      before: ({ actions }) => {
        actions.register({ id: "goal.run", title: "Goal", slash: ["goal"], run: () => undefined });
      },
    });
    unmount = () => m.view.unmount();
    expect(
      m.actions
        .list()
        .filter((a) => a.owner === "plugin:commands")
        .map((a) => a.id),
    ).toEqual(["plugin.command.plan.plan"]);
    // Un-hiding a command (a setting) offers it; turning the whole thing off removes them all.
    m.config.set(configWith({ pluginViews: { hiddenCommands: "" } }));
    expect(m.actions.get("plugin.command.memory.memory-list")).toBeDefined();
    m.config.set(configWith({ pluginViews: { commands: false } }));
    expect(m.actions.get("plugin.command.plan.plan")).toBeUndefined();
  });
});

const textView = (text: string) => {
  const fake = fakeViews();
  fake.set({
    deliveries: [
      delivery({ root: { kind: "text", nodeId: "status", text }, packageId: "subagents" }),
    ],
  });
  return fake;
};

describe("a package's text", () => {
  it("shows JSON the package wrote inside it as words, in the host's frame", async () => {
    const frame = (
      await mount(textView('Scout: done; budget {"providerRequests":2,"active":2}.'))
    ).view.frame();
    expect(frame).toContain("budget provider requests 2, active 2.");
    expect(frame).not.toContain('{"providerRequests"');
    expect(frame).toContain("Subagents");
  });

  it("keeps a package's limits and guidance behind a details button", async () => {
    const m = await mount(
      textView(
        'Scout: completed; Effective limits: {"providerRequests":2,"active":2}. One level; parent joins; Stop cascades; no automatic resume.',
      ),
    );
    expect(m.view.frame()).toContain("Scout: completed");
    expect(m.view.frame()).not.toContain("Effective limits");
    await press(m, /Details/u);
    expect(m.view.frame()).toContain("Effective limits: provider requests 2, active 2.");
  });
});
