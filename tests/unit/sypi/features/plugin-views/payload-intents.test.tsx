import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import {
  readSink,
  copySink,
  type ClipboardText,
} from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  copySink.current = undefined;
  readSink.current = undefined;
  await unmount?.();
  unmount = undefined;
});

const LONG = `${"const line = 1;\n".repeat(60)}end`;
const ROOT: PublicClientNode = {
  kind: "group",
  nodeId: "root",
  label: "Notes",
  children: [
    { kind: "text", nodeId: "payload:note", text: LONG },
    { kind: "button", nodeId: "client:insert:payload:note", label: "Insert note" },
    { kind: "button", nodeId: "client:copy:payload:note", label: "Copy note" },
    { kind: "button", nodeId: "client:copy:payload:gone", label: "Copy gone" },
    { kind: "button", nodeId: "client:clipboard:grab", label: "Grab clipboard" },
    { kind: "button", nodeId: "client:selection:grab", label: "Grab selection" },
    { kind: "button", nodeId: "client:run:grab now", label: "Run grab" },
    { kind: "button", nodeId: "client:run:missing", label: "Run missing" },
  ],
};

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root: ROOT, packageId: "notes" })] });
  const release = holdBack(fake);
  const grabbed: string[] = [];
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    settings,
    columns: 100,
    rows: 40,
    before: ({ actions }) => {
      actions.register({
        id: "plugin.command.notes.grab",
        title: "grab",
        palette: false,
        run: (argument) => void grabbed.push(argument ?? ""),
      });
    },
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return { m, grabbed };
}
type Mounted = Awaited<ReturnType<typeof mount>>["m"];
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
const draftOf = (m: Mounted) => {
  const state = m.client.get();
  return selectDraft(state, state.activeSessionId ?? "");
};
const reads: string[] = [];
const clipboardHolds = (text: string | undefined): void => {
  reads.length = 0;
  readSink.current = async (target): Promise<ClipboardText> => {
    reads.push(target);
    return text === undefined ? { ok: false, reason: "no access" } : { ok: true, text };
  };
};

describe("long texts a view holds for its buttons", () => {
  it("insert and copy the whole text, and are not drawn", async () => {
    const { m } = await mount();
    const copied: string[] = [];
    copySink.current = (text) => void copied.push(text);
    expect(m.view.frame()).not.toContain("const line = 1;");
    await press(m, /^Insert note$/u);
    expect(draftOf(m)).toBe(`${LONG} `);
    await press(m, /^Copy note$/u);
    expect(copied).toEqual([LONG]);
  });

  it("refuse a text the view does not hold, and one over the byte limit setting", async () => {
    const { m } = await mount({ pluginViews: { maxPayloadBytes: 256 } });
    const copied: string[] = [];
    copySink.current = (text) => void copied.push(text);
    await press(m, /^Copy gone$/u);
    await press(m, /^Copy note$/u);
    expect(copied).toEqual([]);
    expect(m.view.frame()).toContain("That request is not available here");
  });

  it("are ignored when the setting allows none", async () => {
    const { m } = await mount({ pluginViews: { maxPayloads: 0 } });
    await press(m, /^Insert note$/u);
    expect(draftOf(m)).toBe("");
  });
});

describe("a package button that asks for the clipboard or the selection", () => {
  it("asks first: the first press says so and the second hands the text to the package's command", async () => {
    const { m, grabbed } = await mount();
    clipboardHolds("copied words");
    await press(m, /^Grab clipboard$/u);
    expect(grabbed).toEqual([]);
    expect(reads).toEqual([]);
    expect(m.view.frame()).toContain("asks to read your clipboard");
    await press(m, /^Grab clipboard$/u);
    expect(grabbed).toEqual(["copied words"]);
    expect(reads).toEqual(["clipboard"]);
    await press(m, /^Grab clipboard$/u);
    expect(grabbed).toEqual(["copied words"]);
  });

  it("pressing another button between the two presses withdraws the consent", async () => {
    const { m, grabbed } = await mount();
    clipboardHolds("x");
    await press(m, /^Grab clipboard$/u);
    await press(m, /^Grab selection$/u);
    await press(m, /^Grab clipboard$/u);
    expect(grabbed).toEqual([]);
  });

  it("reads the primary selection for a selection button, with no question when the setting allows it", async () => {
    const { m, grabbed } = await mount({ pluginViews: { selectionRead: "allow" } });
    clipboardHolds("picked");
    await press(m, /^Grab selection$/u);
    expect(grabbed).toEqual(["picked"]);
    expect(reads).toEqual(["primary"]);
  });

  it("never reads while the setting is never, and says why the terminal gave nothing", async () => {
    const never = await mount({ pluginViews: { clipboardRead: "never" } });
    clipboardHolds("secret");
    await press(never.m, /^Grab clipboard$/u);
    expect(never.grabbed).toEqual([]);
    expect(reads).toEqual([]);
    expect(never.m.view.frame()).toContain("turned off");
    await unmount?.();
    const failing = await mount({ pluginViews: { clipboardRead: "allow" } });
    clipboardHolds(undefined);
    await press(failing.m, /^Grab clipboard$/u);
    expect(failing.grabbed).toEqual([]);
    expect(failing.m.view.frame()).toContain("no access");
  });
});

describe("a package button that runs the package's own command", () => {
  it("runs it at once with the rest of the id as its argument, without touching the draft", async () => {
    const { m, grabbed } = await mount();
    await press(m, /^Run grab$/u);
    expect(grabbed).toEqual(["now"]);
    expect(draftOf(m)).toBe("");
  });

  it("refuses a command the package does not have", async () => {
    const { m, grabbed } = await mount();
    await press(m, /^Run missing$/u);
    expect(grabbed).toEqual([]);
    expect(m.view.frame()).toContain("That request is not available here");
  });
});
