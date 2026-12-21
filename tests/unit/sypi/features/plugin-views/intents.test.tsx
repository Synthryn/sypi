import { parseToast } from "../../../../../apps/sypi/src/features/toasts/parse.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { ClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import { parseIntent } from "../../../../../apps/sypi/src/features/plugin-views/intents.ts";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  copySink.current = undefined;
  await unmount?.();
  unmount = undefined;
});

const ROOT: PublicClientNode = {
  kind: "group",
  nodeId: "root",
  label: "Files",
  children: [
    { kind: "button", nodeId: "client:insert:@src/a.ts", label: "Attach a" },
    { kind: "button", nodeId: "client:copy:src/a.ts", label: "Copy a" },
    { kind: "button", nodeId: "client:edit:src/a.ts", label: "Edit a" },
    { kind: "button", nodeId: "client:toast:Build ready", label: "Tell me" },
    { kind: "button", nodeId: "client:connect:api", label: "Connect" },
    { kind: "button", nodeId: "client:connect:git", label: "Connect Git" },
    { kind: "button", nodeId: "plain", label: "Plain" },
  ],
};

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root: ROOT, unbound: ["client:copy:src/a.ts"] })] });
  const release = holdBack(fake);
  const opened: (string | undefined)[] = [];
  const focused: string[] = [];
  const toasts: (string | undefined)[] = [];
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    settings,
    columns: 90,
    before: ({ actions }) => {
      actions.register({
        id: "composer.focus",
        title: "Focus the composer",
        run: () => void focused.push("composer"),
      });
      actions.register({
        id: "toast.show",
        title: "Show a toast",
        run: (argument) => void toasts.push(argument),
      });
      actions.register({
        id: "panes.nvim.open",
        title: "Open Neovim",
        run: (argument) => void opened.push(argument),
      });
      actions.register({
        id: "http-setup.open",
        title: "Connect an HTTP API",
        run: () => void opened.push("connect"),
      });
      actions.register({
        id: "forge-setup.open-api",
        title: "Connect a Git API",
        run: () => void opened.push("connect git"),
      });
    },
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return { m, fake, opened, focused, toasts };
}
/** What the helpers use of a mounted feature. */
interface Screen {
  readonly view: {
    readonly user: { press(target: unknown): Promise<void> };
    getByRole(role: string, options: { name: RegExp }): unknown;
  };
  settle(): Promise<void>;
  readonly client: ClientStore;
}
const press = async (m: Screen, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
const draftOf = (m: Screen) => {
  const state = m.client.get();
  return selectDraft(state, state.activeSessionId ?? "");
};

describe("package buttons that ask the client", () => {
  it("fill the message, copy and open an editor without reaching the package", async () => {
    const { m, fake, opened, focused } = await mount();
    const copied: string[] = [];
    copySink.current = (text) => void copied.push(text);
    await press(m, /^Attach a$/u);
    await press(m, /^Attach a$/u);
    expect(draftOf(m)).toBe("@src/a.ts @src/a.ts ");
    expect(focused).toEqual(["composer", "composer"]);
    await press(m, /^Copy a$/u);
    expect(copied).toEqual(["src/a.ts"]);
    await press(m, /^Edit a$/u);
    expect(opened).toEqual(["src/a.ts"]);
    expect(m.view.frame()).toContain("Opened in the editor");
    expect(fake.actions).toEqual([]);
  });

  it("show a toast of the text they carry", async () => {
    const { m, fake, toasts } = await mount();
    await press(m, /^Tell me$/u);
    expect(toasts.map((argument) => parseToast(argument ?? ""))).toEqual([
      { text: "Build ready", from: "plugin", source: "plugin" },
    ]);
    expect(fake.actions).toEqual([]);
  });

  it("open the guided connection form for a Connect button", async () => {
    const { m, fake, opened } = await mount();
    await press(m, /^Connect$/u);
    expect(opened).toEqual(["connect"]);
    expect(fake.actions).toEqual([]);
    await press(m, /^Connect Git$/u);
    expect(opened).toEqual(["connect", "connect git"]);
  });

  it("go to the package as ordinary buttons when the setting is off", async () => {
    const { m, fake } = await mount({ pluginViews: { intents: false } });
    await press(m, /^Attach a$/u);
    expect(draftOf(m)).toBe("");
    expect(fake.actions.map(({ nodeId }) => nodeId)).toEqual(["client:insert:@src/a.ts"]);
  });

  it("read only the fixed verbs", () => {
    expect(parseIntent("client:insert:@a b")).toMatchObject({ verb: "insert", text: "@a b" });
    expect(parseIntent("client:copy:x:y")).toMatchObject({ verb: "copy", text: "x:y" });
    expect(parseIntent("client:toast:Done")).toMatchObject({ verb: "toast", text: "Done" });
    expect(parseIntent("client:attach:/data/shot.png")).toMatchObject({
      verb: "attach",
      text: "/data/shot.png",
    });
    expect(parseIntent("client:clipboard:grab")).toMatchObject({ verb: "clipboard", text: "grab" });
    expect(parseIntent("client:selection:grab")).toMatchObject({ verb: "selection", text: "grab" });
    expect(parseIntent("client:connect:api")).toMatchObject({ verb: "connect", text: "api" });
    expect(parseIntent("client:cd:/work/repo-wt/x")).toMatchObject({
      verb: "cd",
      text: "/work/repo-wt/x",
    });
    expect(parseIntent("client:send:hello")).toBeUndefined();
    expect(parseIntent("client:copy:")).toBeUndefined();
    expect(parseIntent("client:copy")).toBeUndefined();
    expect(parseIntent("save")).toBeUndefined();
  });
});

describe("code in a package's text", () => {
  it("draws a fenced block as code under the plain lines around it", async () => {
    const fake = fakeViews();
    const root: PublicClientNode = {
      kind: "group",
      nodeId: "root",
      label: "Files",
      children: [{ kind: "text", nodeId: "t", text: "src/a.ts\n```ts 1\nconst answer = 42;\n```" }],
    };
    fake.set({ deliveries: [delivery({ root })] });
    const release = holdBack(fake);
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
      columns: 90,
    });
    release(m);
    unmount = () => m.view.unmount();
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("src/a.ts");
    expect(frame).toContain("const answer = 42;");
    expect(frame).not.toContain("```");
  });
});
