import { afterEach, describe, expect, it } from "vitest";
import type {
  LibrarySession,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { defaultMeta } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { panesActions } from "../../../../../apps/sypi/src/client-modules/panes/actions.ts";
import { columnOf, mountShell } from "../../shell/testing.tsx";
import { focusFeature } from "../../../../../apps/sypi/src/shell/focus.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { FakeLibrary, FakeRecorded, fixture } from "../../features/library/harness.tsx";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { splitFeature } from "../../../../../apps/sypi/src/client-modules/split/index.tsx";

type Mounted = Awaited<ReturnType<typeof mountShell>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

/** A runtime whose catalogue and stored messages the test owns; `resume` records what it is asked. */
function runtime(library: FakeLibrary, resumed: string[] = []): RuntimeControl {
  const resume = (target: Pick<LibrarySession, "id" | "title">) => {
    resumed.push(target.id);
    return Promise.resolve({
      ok: true as const,
      workspace: "/work",
      profile: "Default",
      sessionId: target.id,
    });
  };
  return {
    library: { list: library.list, update: library.update, resume, recorded: library.recorded },
  } as unknown as RuntimeControl;
}

let seq = 0;
/** One session with the given messages (user, assistant, user...) as the runtime would stream them. */
function conversation(sessionId: string, title: string, ...texts: string[]): UiEvent[] {
  const events: UiEvent[] = [{ type: "session.opened", sessionId, seq: ++seq, title }];
  texts.forEach((text, at) => {
    const messageId = `${sessionId}-m${at}`;
    events.push(
      {
        type: "message.started",
        sessionId,
        seq: ++seq,
        messageId,
        role: at % 2 === 0 ? "user" : "assistant",
      },
      {
        type: "block.delta",
        sessionId,
        seq: ++seq,
        messageId,
        blockId: `${messageId}:text`,
        kind: "text",
        text,
      },
    );
  });
  return events;
}

const NO_SIDEBARS = { layout: { leftSidebarMinColumns: 400, rightSidebarMinColumns: 400 } };

async function mount(
  control: RuntimeControl,
  settings: Record<string, Record<string, unknown>> = NO_SIDEBARS,
  size = { columns: 140, rows: 30 },
) {
  mounted = await mountShell(
    [transcriptFeature, toastsFeature, focusFeature, splitFeature({ control })],
    settings,
    size,
  );
  const t = mounted;
  t.client.push(...conversation("main", "Main work", "main question", "main answer"));
  t.client.push(...conversation("other", "Other work", "other question", "other answer"));
  t.client.flush();
  t.client.switchSession("main");
  await t.settle();
  return t;
}

const idle = () => runtime(new FakeLibrary([]));

describe("split view", () => {
  it("shows another session beside the conversation, read only, and follows it live", async () => {
    const t = await mount(idle());
    await t.actions.run("split.pick", "other");
    await t.settle();
    const frame = t.view.frame();
    expect(frame).toContain("main answer");
    expect(frame).toContain("other answer");
    expect(frame).toContain("Other work");
    expect(frame).toContain("Read only");
    expect(columnOf(frame, "other answer")).toBeGreaterThan(columnOf(frame, "main answer") + 40);
    t.client.push(
      ...conversation(
        "other",
        "Other work",
        "other question",
        "other answer",
        "later",
        "streamed in",
      ),
    );
    t.client.flush();
    await t.settle();
    expect(t.view.frame()).toContain("streamed in");
  });

  it("lists the sessions it can show: held ones live, the runtime's saved ones saved", async () => {
    const library = new FakeLibrary(fixture(2));
    const t = await mount(runtime(library));
    await t.actions.run("split.toggle");
    await t.settle();
    const frame = t.view.frame();
    expect(frame).toContain("Other work");
    expect(frame).toContain("Live");
    expect(frame).toContain("Session 001");
    expect(frame).toContain("Saved");
    expect(frame).not.toContain("Main work");
  });

  it("loads a saved session from storage when the client does not hold it", async () => {
    const recorded = new FakeRecorded();
    recorded.stored["s001/"] = [
      { sequence: "1", role: "user", text: "stored question" },
      { sequence: "2", role: "assistant", text: "stored answer" },
    ];
    const t = await mount(runtime(new FakeLibrary(fixture(1), recorded)));
    await t.actions.run("split.pick", "s001");
    await t.settle();
    expect(t.view.frame()).toContain("stored answer");
    expect(t.view.frame()).toContain("Saved");
  });

  it("says so in a toast when a saved session cannot be read", async () => {
    const t = await mount(runtime(new FakeLibrary(fixture(1), new FakeRecorded())));
    const result = await t.actions.run("split.pick", "s001");
    await t.settle();
    expect(result.ok).toBe(false);
    expect(t.view.frame()).toContain("Could not load that session");
    expect(t.view.frame()).not.toContain("Read only");
  });

  it("says so in a toast when the saved sessions cannot be listed, and still offers the live ones", async () => {
    const failing = {
      library: { list: () => Promise.reject(new Error("catalogue offline")) },
    } as unknown as RuntimeControl;
    const t = await mount(failing);
    await t.actions.run("split.toggle");
    await t.settle();
    const frame = t.view.frame();
    expect(frame).toContain("Could not list saved sessions:");
    expect(frame).toContain("catalogue offline");
    expect(frame).toContain("Other work");
  });

  it("gives the pane the share the setting names, and the keys move the divider", async () => {
    const t = await mount(idle(), { ...NO_SIDEBARS, split: { share: 30 } });
    await t.actions.run("split.pick", "other");
    await t.settle();
    const narrow = columnOf(t.view.frame(), "other answer");
    t.change("split", { share: 60 });
    await t.settle();
    expect(columnOf(t.view.frame(), "other answer")).toBeLessThan(narrow - 20);
    t.change("split", { step: 10 });
    await t.actions.run("split.wider");
    await t.settle();
    const wider = columnOf(t.view.frame(), "other answer");
    expect(wider).toBeLessThan(narrow - 30);
    await t.actions.run("split.narrower");
    await t.settle();
    expect(columnOf(t.view.frame(), "other answer")).toBeGreaterThan(wider + 10);
  });

  it("holds the divider between the smallest and largest share", async () => {
    const t = await mount(idle(), {
      ...NO_SIDEBARS,
      split: { minShare: 30, maxShare: 50, step: 25 },
    });
    await t.actions.run("split.pick", "other");
    for (let press = 0; press < 3; press++) await t.actions.run("split.wider");
    await t.settle();
    const widest = columnOf(t.view.frame(), "other answer");
    expect(widest).toBeGreaterThanOrEqual(72);
    expect(widest).toBeLessThanOrEqual(78);
    for (let press = 0; press < 3; press++) await t.actions.run("split.narrower");
    await t.settle();
    expect(columnOf(t.view.frame(), "other answer")).toBeGreaterThanOrEqual(100);
  });

  it("moves with the arrow keys on the focused divider and with a drag", async () => {
    const t = await mount(idle(), { ...NO_SIDEBARS, split: { share: 40, step: 10 } });
    await t.actions.run("split.pick", "other");
    await t.settle();
    const start = columnOf(t.view.frame(), "other answer");
    const divider = t.view.getByRole("separator");
    await t.view.user.press(divider);
    await t.view.user.keyboard("{ArrowLeft}");
    await t.settle();
    const keyed = columnOf(t.view.frame(), "other answer");
    expect(keyed).toBeLessThan(start - 10);
    await t.view.user.keyboard("{ArrowRight}{ArrowRight}");
    await t.settle();
    expect(columnOf(t.view.frame(), "other answer")).toBeGreaterThan(keyed + 10);
    const from = columnOf(t.view.frame(), "other answer");
    await t.view.user.pointer({ target: t.view.getByRole("separator"), action: "down" });
    await t.view.user.pointer({ column: from - 20, row: 5, action: "move" });
    await t.view.user.pointer({ column: from - 20, row: 5, action: "up" });
    await t.settle();
    expect(columnOf(t.view.frame(), "other answer")).toBeLessThan(from - 10);
  });

  it("beside the conversation above the width the setting names, a drawer over it below", async () => {
    const t = await mount(
      idle(),
      { ...NO_SIDEBARS, split: { minColumns: 120 } },
      { columns: 100, rows: 30 },
    );
    await t.actions.run("split.pick", "other");
    await t.settle();
    // No room for two panes: the pane covers the conversation and has no divider.
    expect(t.view.frame()).toContain("other answer");
    expect(t.view.frame()).not.toContain("main answer");
    expect(t.view.queryByRole("separator")).toBeNull();
    await t.view.user.resize(130, 30);
    await t.settle();
    expect(t.view.frame()).toContain("other answer");
    expect(t.view.frame()).toContain("main answer");
    expect(t.view.getByRole("separator")).toBeDefined();
    await t.view.user.resize(100, 30);
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    expect(t.view.frame()).toContain("main answer");
    expect(t.view.frame()).not.toContain("other answer");
  });

  it("counts the room the sidebars leave, not the terminal's width", async () => {
    const t = await mount(idle(), {}, { columns: 125, rows: 30 });
    await t.actions.run("split.pick", "other");
    await t.settle();
    expect(t.view.frame()).toContain("LEFTBAR");
    expect(t.view.frame()).not.toContain("other answer");
    t.change("split", { minColumns: 60 });
    await t.settle();
    expect(t.view.frame()).toContain("other answer");
  });

  it("closes from its own button and from the toggle, and yields to focus mode", async () => {
    const t = await mount(idle());
    await t.actions.run("split.pick", "other");
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    expect(t.view.frame()).not.toContain("other answer");
    // The toggle brings back the session it showed.
    await t.actions.run("split.toggle");
    await t.settle();
    expect(t.view.frame()).toContain("other answer");
    await t.actions.run("split.toggle");
    await t.settle();
    expect(t.view.frame()).not.toContain("other answer");
  });

  it("continues the pane's session and puts the one it replaces in the pane", async () => {
    const resumed: string[] = [];
    const t = await mount(runtime(new FakeLibrary([]), resumed));
    await t.actions.run("split.pick", "other");
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Continue here" }));
    expect(resumed).toEqual(["other"]);
    expect(t.client.get().activeSessionId).toBe("other");
    await t.settle();
    const frame = t.view.frame();
    expect(columnOf(frame, "main answer")).toBeGreaterThan(columnOf(frame, "other answer"));
  });

  it("yields to focus mode and comes back with it", async () => {
    const t = await mount(idle());
    await t.actions.run("split.pick", "other");
    await t.settle();
    await t.actions.run("focus.toggle");
    await t.settle();
    expect(t.view.frame()).not.toContain("other answer");
    await t.actions.run("focus.toggle");
    await t.settle();
    expect(t.view.frame()).toContain("other answer");
  });

  it("is bound to the keys the settings name", () => {
    const { keys } = testConfig();
    const chords = (change: Partial<typeof keys>) =>
      Object.fromEntries(
        [...defaultMeta({ ...keys, ...change }), ...panesActions({ ...keys, ...change })].map(
          (a) => [a.id, a.keys],
        ),
      );
    expect(chords({})["split.toggle"]).toEqual(["alt+s"]);
    const custom = chords({ split: "alt+9", splitWider: "alt+0", focus: "alt+8" });
    expect(custom["split.toggle"]).toEqual(["alt+9"]);
    expect(custom["split.wider"]).toEqual(["alt+0"]);
    expect(custom["focus.toggle"]).toEqual(["alt+8"]);
  });
});
