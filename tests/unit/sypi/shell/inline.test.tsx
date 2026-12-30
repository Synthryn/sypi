import { render } from "@synthryn/sytui/testing";
import { afterEach, describe, expect, it } from "vitest";
import { inlineRefusal } from "../../../../apps/sypi/src/actions/inline-refusals.ts";
import { UI_MODE_TOGGLE, uiModeFeature } from "../../../../apps/sypi/src/features/ui-mode/index.ts";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import { approvalsFeature } from "../../../../apps/sypi/src/features/approvals/index.ts";
import { FEATURES } from "../../../../apps/sypi/src/features/all.ts";
import type { Feature } from "../../../../apps/sypi/src/features/feature.ts";
import { terminalHandoffFeature } from "../../../../apps/sypi/src/features/terminal-handoff/index.tsx";
import { installFeatures } from "../../../../apps/sypi/src/features/index.ts";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import type { UiEvent } from "../../../../apps/sypi/src/state/events.ts";
import { testConfig, testSettings } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { lines } from "./testing.tsx";

const catalog = buildCatalog(builtinThemes());
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanups.splice(0).toReversed()) await step();
});

type Unsent<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

function session() {
  const client = createClientStore();
  const seq = new Map<string, number>();
  const send = (sessionId: string, ...events: Unsent<UiEvent>[]): void => {
    for (const event of events) {
      const next = (seq.get(sessionId) ?? 0) + 1;
      seq.set(sessionId, next);
      client.push({ ...event, sessionId, seq: next });
    }
    client.flush();
  };
  const say = (sessionId: string, id: string, role: "user" | "assistant", text: string): void =>
    send(
      sessionId,
      { type: "message.started", messageId: id, role },
      { type: "block.delta", messageId: id, blockId: `${id}-b`, text },
    );
  return { client, send, say };
}

async function mount(
  { client }: ReturnType<typeof session>,
  extra: readonly Feature[] = [],
  rows = 30,
  settings: Record<string, Record<string, unknown>> = {},
) {
  const config = testConfig({ ui: { mode: "inline" }, ...settings });
  const store = createAppStore({ themeId: config.theme.id, runtime: undefined });
  const actions = createActionRegistry(
    () => ({}),
    () => undefined,
    inlineRefusal,
  );
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const slots = createSlotRegistry();
  const approvals = approvalsFeature({
    client,
    control: { resolveApproval: () => undefined } as never,
    config: { get: () => config },
  });
  const undo = installFeatures(
    { slots, client, app: store, config: createStore(config), actions },
    [...FEATURES, approvals.feature, ...extra],
  );
  const theme = catalog.get(config.theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const view = await render(
    <App
      store={store}
      catalog={catalog}
      config={createStore(config)}
      actions={actions}
      slots={slots}
    />,
    {
      columns: 80,
      rows,
      tailwind: { theme: tailwindThemeCss(theme) },
      screenMode: "split-footer",
      footerHeight: "auto",
    },
  );
  let open = true;
  const close = async (): Promise<void> => {
    if (!open) return;
    open = false;
    undo();
    await view.unmount();
  };
  cleanups.push(close);
  return { view, actions, close };
}

/** Where each word stands in scrollback, one entry per occurrence, top first. */
const written = (rows: readonly string[], words: readonly string[]): string[] =>
  rows.flatMap((row) => words.filter((word) => row.includes(word)));

const WORDS = ["ALPHA", "BRAVO", "CHARLIE", "DELTA", "ECHO"];

describe("inline mode", () => {
  it("writes each finished message to scrollback once, in order, and keeps a live reply below", async () => {
    const s = session();
    s.say("one", "u1", "user", "ALPHA");
    s.send("one", { type: "run.started", runId: "r1" });
    s.say("one", "a1", "assistant", "BRAVO");
    s.client.switchSession("one");
    const t = await mount(s);
    await eventually(() => expect(written(t.view.scrollback(), WORDS)).toEqual(["ALPHA"]));
    await eventually(() => expect(t.view.frame()).toContain("BRAVO"));
    s.send("one", { type: "block.delta", messageId: "a1", blockId: "a1-b", text: " CHARLIE" });
    s.send("one", { type: "run.finished", runId: "r1", status: "done" });
    s.say("one", "u2", "user", "DELTA");
    await eventually(() =>
      expect(written(t.view.scrollback(), WORDS)).toEqual(["ALPHA", "BRAVO", "CHARLIE", "DELTA"]),
    );
    expect(t.view.frame()).not.toContain("BRAVO");
  });

  it("shows a pending approval in the footer and keeps its call out of scrollback", async () => {
    const s = session();
    s.say("one", "u1", "user", "ALPHA");
    s.send("one", { type: "run.started", runId: "r1" });
    s.say("one", "a1", "assistant", "BRAVO");
    s.send(
      "one",
      { type: "toolcall.started", messageId: "a1", toolCallId: "c1", name: "bash", input: "ls" },
      {
        type: "approval.requested",
        approvalId: "p1",
        toolCallId: "c1",
        runId: "r1",
        prompt: "Run ls?",
      },
    );
    s.client.switchSession("one");
    const t = await mount(s);
    await eventually(() => expect(t.view.frame()).toContain("Permission needed"));
    expect(written(t.view.scrollback(), WORDS)).toEqual(["ALPHA"]);
  });

  it("keeps the old rows on a session switch and writes the new session once", async () => {
    const s = session();
    s.say("one", "u1", "user", "ALPHA");
    s.say("two", "u2", "user", "BRAVO");
    s.say("two", "u3", "user", "CHARLIE");
    s.client.switchSession("one");
    const t = await mount(s);
    await eventually(() => expect(written(t.view.scrollback(), WORDS)).toEqual(["ALPHA"]));
    s.client.switchSession("two");
    await eventually(() =>
      expect(written(t.view.scrollback(), WORDS)).toEqual(["ALPHA", "BRAVO", "CHARLIE"]),
    );
  });

  it("writes nothing twice on a return to a session, and names each change of session", async () => {
    const s = session();
    s.say("one", "u1", "user", "ALPHA");
    s.say("two", "u2", "user", "BRAVO");
    s.client.switchSession("one");
    const t = await mount(s);
    const marks = [...WORDS, "-- New session --"];
    await eventually(() => expect(written(t.view.scrollback(), marks)).toEqual(["ALPHA"]));
    s.client.switchSession("two");
    await eventually(() => expect(written(t.view.scrollback(), marks)).toContain("BRAVO"));
    s.client.switchSession("one");
    s.say("one", "u3", "user", "CHARLIE");
    await eventually(() =>
      expect(written(t.view.scrollback(), marks)).toEqual([
        "ALPHA",
        "-- New session --",
        "BRAVO",
        "-- New session --",
        "CHARLIE",
      ]),
    );
  });

  it("writes no older message of a resumed session under the newer ones", async () => {
    const s = session();
    s.say("one", "u2", "user", "BRAVO");
    s.say("one", "a2", "assistant", "CHARLIE");
    s.client.switchSession("one");
    const t = await mount(s);
    await eventually(() =>
      expect(written(t.view.scrollback(), WORDS)).toEqual(["BRAVO", "CHARLIE"]),
    );
    // The next read reaches one message further back.
    s.send(
      "one",
      { type: "message.started", messageId: "u1", role: "user", before: "u2" },
      { type: "block.delta", messageId: "u1", blockId: "u1-b", text: "ALPHA" },
    );
    s.say("one", "u3", "user", "DELTA");
    await eventually(() =>
      expect(written(t.view.scrollback(), WORDS)).toEqual(["BRAVO", "CHARLIE", "DELTA"]),
    );
    expect(t.view.frame()).not.toContain("ALPHA");
  });

  it("writes masked and hostile text as the full view would show it", async () => {
    const s = session();
    // An escape sequence, a bidi override and an invisible tag character.
    s.say("one", "u1", "user", "ALPHA \u001b]52;c;aGk=\u0007 \u202eBRAVO \u{e0041}");
    s.send("one", { type: "run.started", runId: "r1" });
    s.say("one", "a1", "assistant", "CHARLIE");
    s.send(
      "one",
      {
        type: "toolcall.started",
        messageId: "a1",
        toolCallId: "c1",
        name: "bash",
        input: JSON.stringify({
          command: "curl -H 'Authorization: Bearer sk-live-0123456789abcdef0123'",
        }),
      },
      { type: "toolcall.finished", toolCallId: "c1", ok: true },
      { type: "run.finished", runId: "r1", status: "done" },
    );
    s.client.switchSession("one");
    const t = await mount(s);
    await eventually(() => expect(t.view.scrollback().join("\n")).toContain("curl"));
    const out = t.view.scrollback().join("\n");
    expect(out).not.toContain("sk-live-0123456789");
    expect(out).not.toMatch(/[\u{1b}\u{7}\u{202e}\u{e0041}]/u); // oxlint-disable-line no-control-regex -- the bytes under test
    expect(out).toContain("U+E0041");
  });

  it("writes nothing twice when the app is left and mounted again", async () => {
    const s = session();
    s.say("one", "u1", "user", "ALPHA");
    s.client.switchSession("one");
    const first = await mount(s);
    await eventually(() => expect(written(first.view.scrollback(), WORDS)).toEqual(["ALPHA"]));
    await first.close();
    s.say("one", "u2", "user", "BRAVO");
    const second = await mount(s);
    await eventually(() => expect(written(second.view.scrollback(), WORDS)).toEqual(["BRAVO"]));
  });

  it("keeps the message box on a short terminal under a tall dock", async () => {
    const dock: Feature = {
      id: "tall-dock",
      install: ({ slots }) => {
        const added = slots.register({
          slot: "session.dock",
          owner: "tall-dock",
          op: { kind: "add" },
          render: lines("DOCK", 30),
        });
        return () => {
          if (added.ok) added.registration.dispose();
        };
      },
    };
    const s = session();
    s.say("one", "u1", "user", "ALPHA");
    s.client.switchSession("one");
    const t = await mount(s, [dock], 16);
    await eventually(() => expect(t.view.frame()).toContain("DOCK0"));
    await eventually(() => expect(t.view.frame()).toContain("Message SyPi"));
  });

  it("draws a private session in Minimal, writes nothing to scrollback and refuses /ui inline", async () => {
    const s = session();
    s.say("one", "u1", "user", "ALPHA");
    s.client.switchSession("one");
    const values = { ui: { mode: "inline" }, session: { private: true } };
    const ui = uiModeFeature({ settings: testSettings(values) });
    const t = await mount(s, [ui], 30, values);
    await eventually(() => expect(t.view.frame()).toContain("ALPHA"));
    expect(t.view.scrollback()).toEqual([]);
    expect(await t.actions.run(UI_MODE_TOGGLE, "inline")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("A private session is not written outside SyPi"),
    });
  });

  it("fits the status row to its own width, keeping its two sides apart", async () => {
    const s = session();
    // Both sides together are exactly as wide as the padded row: no cell is left between them.
    const t = await mount(s, [], 30, {
      statusline: {
        left: "theme",
        center: "",
        right: "theme",
        pluginStatus: false,
        segmentIcons: `theme=${"L".repeat(22)}`,
      },
    });
    await eventually(() => expect(t.view.frame()).toContain("Synthryn Dark"));
    expect(t.view.frame()).not.toContain("DarkL");
  });

  it("says how to see the rows a long output leaves out, in place of a button", async () => {
    const s = session();
    const output = Array.from({ length: 400 }, (_, at) => `line ${at + 1}`).join("\n");
    s.send(
      "one",
      { type: "message.started", messageId: "a1", role: "assistant" },
      { type: "toolcall.started", messageId: "a1", toolCallId: "c1", name: "bash", input: "log" },
      { type: "toolcall.output", toolCallId: "c1", text: output },
      { type: "toolcall.finished", toolCallId: "c1", ok: true },
    );
    s.client.switchSession("one");
    const t = await mount(s, [], 30, { tools: { bodyRows: 12, collapsedBash: false } });
    await eventually(() => expect(t.view.scrollback().join("\n")).toContain("line 400"));
    expect(t.view.scrollback().join("\n")).toContain("388 more, /ui minimal shows them");
    expect(t.view.scrollback().join("\n")).not.toContain("show 388");
  });

  it("refuses to write the conversation to the scrollback a second time", async () => {
    const s = session();
    s.say("one", "u1", "user", "ALPHA");
    s.client.switchSession("one");
    const copies: string[] = [];
    const handoff = terminalHandoffFeature({
      control: {},
      useHandoff: () => async (work) => work(),
      write: (text) => void copies.push(text),
    });
    const t = await mount(s, [handoff]);
    await eventually(() => expect(t.actions.get("session.scrollback")).toBeDefined());
    expect(await t.actions.run("session.scrollback")).toMatchObject({ ok: false });
    expect(copies).toEqual([]);
  });

  it("refuses full-screen actions with the way back", async () => {
    const s = session();
    const t = await mount(s);
    expect(await t.actions.run("find.open")).toMatchObject({ ok: false });
    // No second pane is drawn: opening one would hold a session nobody can see.
    expect(inlineRefusal("split.toggle")).toContain("/ui full switches back");
    expect(inlineRefusal("composer.focus")).toBeUndefined();
  });
});
