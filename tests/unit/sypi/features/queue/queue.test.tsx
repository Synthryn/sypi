import { afterEach, describe, expect, it } from "vitest";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { registerDefaultActions } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { createQueueSource } from "../../../../../apps/sypi/src/runtime/queue.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { fakeQueuePort, queueOf, queuedRow, type TestQueue } from "../../testing/queue.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { queueFeature } from "../../../../../apps/sypi/src/features/queue/index.ts";
import { oneLine } from "../../../../../apps/sypi/src/features/queue/model.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;

async function mount(
  initial: TestQueue,
  options: { settings?: Record<string, Record<string, unknown>>; columns?: number } = {},
) {
  const runtime = fakeQueuePort(initial);
  const source = createQueueSource(runtime.port);
  source.follow(initial);
  const { feature, control } = queueFeature({ source });
  const m = await mountFeature(feature, ["stop"], {
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    columns: options.columns ?? 100,
  });
  mounted = m;
  const publish = async (next: Partial<TestQueue>) => {
    source.follow(runtime.publish(next));
    await m.settle();
  };
  const press = async (name: string | RegExp) => {
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  return { ...m, runtime, source, control, publish, press };
}

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const TWO = () => queueOf([queuedRow(0, "queued", "work"), queuedRow(1, "queued", "personal")]);

/** The frame line holding `text`: a row's state badge and its text share it. */
const rowOf = (frame: string, text: string): string =>
  frame.split("\n").find((line) => line.includes(text)) ?? "";

describe("the message queue", () => {
  it("shows the waiting messages in order, and nothing when none wait", async () => {
    const t = await mount(queueOf([]));
    expect(t.view.frame()).not.toContain("Queue");
    await t.publish({ rows: TWO().rows });
    const frame = t.view.frame();
    expect(frame).toContain("Queue \u00b7 2 items");
    expect(rowOf(frame, "Draft 1")).toContain("queued");
    expect(rowOf(frame, "Draft 2")).toContain("queued");
    expect(frame.indexOf("Draft 1")).toBeLessThan(frame.indexOf("Draft 2"));
  });

  it("removes exactly the message whose button was pressed", async () => {
    const t = await mount(TWO());
    await t.press("Remove 2");
    expect(t.runtime.log).toEqual(["remove message-1"]);
    expect(t.view.frame()).not.toContain("Queue");
    expect(t.view.frame()).not.toContain("Draft 2");
  });

  it("Edit takes the message back into the composer, ahead of what is typed, once the runtime removed it", async () => {
    const t = await mount(TWO());
    t.client.setDraft("work", "typing");
    await t.press("Edit 2");
    expect(t.runtime.log).toEqual(["remove message-1"]);
    expect(t.client.get().ui["work"]?.draft).toBe("Draft 2\ntyping");
    expect(t.view.frame()).not.toContain("Draft 2");
  });

  it("removes by keyboard: Tab moves between rows and Enter presses the focused button", async () => {
    const t = await mount(TWO());
    // The first button has focus from the start; Tab moves past Edit and Remove to the next row's.
    await t.view.user.keyboard("{Tab}{Tab}{Tab}{Enter}");
    await t.settle();
    expect(t.runtime.log).toEqual(["remove message-1"]);
    // The one message left is about to be served, so it is a turn, not a queue.
    expect(t.view.frame()).not.toContain("Queue");
    expect(t.view.frame()).not.toContain("Draft 2");
  });

  it("marks waiting rows paused after a stop until the queue is resumed", async () => {
    const t = await mount(TWO());
    expect(t.view.frame()).not.toContain("Queue paused");
    await t.publish({ pausedSessions: queueOf([], 1, ["work"]).pausedSessions });
    expect(t.view.frame()).toContain("Queue paused");
    expect(rowOf(t.view.frame(), "Draft 1")).toContain("paused");
    await t.press("Resume queue");
    expect(t.runtime.log).toEqual(["continue"]);
    expect(t.view.frame()).not.toContain("Queue paused");
    expect(rowOf(t.view.frame(), "Draft 1")).toContain("queued");
  });

  it("draws no queue for a single running turn, and no profile id on a row", async () => {
    const lone = await mount(queueOf([queuedRow(0, "running")]));
    expect(lone.view.frame()).not.toContain("Queue");
    const id = "5f28a8bf-79a5-4e95-a822-5d8ad6f31d84";
    const waiting = await mount(queueOf([queuedRow(0, "running", id), queuedRow(1, "queued", id)]));
    expect(waiting.view.frame()).toContain("Queue \u00b7 2 items");
    expect(waiting.view.frame()).not.toContain(id);
  });

  it("does not flash 'queued' for a lone message the runtime has yet to start", async () => {
    const lone = await mount(queueOf([queuedRow(0)]));
    expect(lone.view.frame()).not.toContain("queued");
    expect(lone.view.frame()).not.toContain("Queue");
    await lone.view.unmount();
    // Behind a run in another session it really waits.
    const running = queuedRow(0, "running");
    const identity = { ...running.scope.identity, sessionId: "other" };
    const other = { ...running, scope: { ...running.scope, identity } };
    const behind = await mount(queueOf([other, queuedRow(1)]));
    expect(behind.view.frame()).toContain("Queue");
  });

  it("says that a lone message waits for a run this window does not see", async () => {
    const t = await mount({ ...queueOf([queuedRow(0)]), busyElsewhere: true });
    expect(t.view.frame()).toContain("waiting for another window or folder");
    expect(rowOf(t.view.frame(), "Draft 1")).toContain("queued");
  });

  it("shows no pause after a stop with nothing queued, and the pause once a message waits", async () => {
    const t = await mount(queueOf([], 1, ["work"]));
    expect(t.view.frame()).not.toContain("Queue paused");
    expect(t.view.frame()).not.toContain("Resume queue");
    await t.publish({ rows: [queuedRow(0)] });
    expect(t.view.frame()).toContain("Queue paused");
    expect(t.view.frame()).toContain("Resume queue");
  });

  it("offers stop-and-continue only while a message runs, and asks the runtime for it", async () => {
    const t = await mount(queueOf([queuedRow(0, "running"), queuedRow(1)]));
    expect(t.view.frame()).toContain("Stop and continue queue");
    expect(t.view.frame()).not.toContain("Remove 1");
    expect(t.view.frame()).toContain("Remove 2");
    await t.press("Stop and continue queue");
    expect(t.runtime.log).toEqual(["stopAndContinue"]);
    await t.publish({ rows: [queuedRow(1)] });
    expect(t.view.frame()).not.toContain("Stop and continue queue");
  });

  it("shows suspended messages without sending anything and says why a resume was refused", async () => {
    const t = await mount(queueOf([queuedRow(0, "suspended"), queuedRow(1, "suspended")]));
    expect(rowOf(t.view.frame(), "Draft 1")).toContain("suspended");
    expect(t.runtime.log).toEqual([]);
    await t.press("Resume 2");
    expect(t.runtime.log).toEqual(["resume message-1"]);
    expect(t.view.frame()).toContain("Not done: Admitted profile was deleted");
    await t.press("Remove 2");
    expect(t.runtime.log).toEqual(["resume message-1", "remove message-1"]);
    expect(t.view.frame()).not.toContain("Draft 2");
  });

  it("shows only the count on a narrow terminal until expanded", async () => {
    const t = await mount(TWO(), { columns: 48 });
    expect(t.view.frame()).toContain("2 items");
    expect(t.view.frame()).not.toContain("Draft 2");
    await t.press("Expand queue");
    expect(t.view.frame()).toContain("Draft 2");
    await t.press("Remove 2");
    expect(t.runtime.log).toEqual(["remove message-1"]);
    // The one message left is about to be served, so the panel is gone.
    expect(t.view.frame()).not.toContain("Queue");
  });

  it("a cut-off row keeps the text on one line", () => {
    expect(oneLine("a\n\n  b   c", 20)).toBe("a b c");
    expect(oneLine("abcdefghij", 5)).toBe("abcd\u2026");
  });
});

const inSession = (
  sessionId: string,
  row: TestQueue["rows"][number],
): TestQueue["rows"][number] => ({
  ...row,
  scope: { ...row.scope, identity: { ...row.scope.identity, sessionId } },
});

describe("the queue across sessions", () => {
  it("a paused queue stays with its session: a new session starts empty and unpaused", async () => {
    const t = await mount(queueOf([queuedRow(0)], 1, ["work"]));
    t.client.switchSession("work");
    await t.settle();
    expect(t.view.frame()).toContain("Queue paused");
    expect(t.view.frame()).toContain("Draft 1");

    t.client.switchSession("fresh");
    await t.settle();
    expect(t.view.frame()).not.toContain("Queue");
    expect(t.view.frame()).not.toContain("Draft 1");

    t.client.switchSession("work");
    await t.settle();
    expect(t.view.frame()).toContain("Queue paused");
    expect(t.view.frame()).toContain("Draft 1");
  });

  it("a pause stays on the session whose turn failed, not on a new one", async () => {
    const t = await mount(queueOf([queuedRow(0)]));
    t.client.switchSession("work");
    await t.publish({ pausedSessions: queueOf([], 1, ["work"]).pausedSessions });
    expect(t.view.frame()).toContain("Queue paused");
    t.client.switchSession("fresh");
    await t.settle();
    expect(t.view.frame()).not.toContain("Queue");
  });

  it("Resume releases the session it is pressed in and leaves another session's hold", async () => {
    const sent = inSession("fresh", queuedRow(1, "queued", "work", "Sent anew"));
    const t = await mount(queueOf([queuedRow(0), sent], 1, ["work", "fresh"]));
    t.client.switchSession("fresh");
    await t.settle();
    expect(t.view.frame()).toContain("Sent anew");
    expect(t.view.frame()).not.toContain("Draft 1");
    await t.press("Resume queue");
    expect(t.runtime.log).toEqual(["continue fresh"]);
    expect(t.view.frame()).not.toContain("Queue paused");
    // Released, it is the next turn rather than a queue.
    expect(t.view.frame()).not.toContain("Sent anew");

    t.client.switchSession("work");
    await t.settle();
    expect(t.view.frame()).toContain("Queue paused");
    expect(rowOf(t.view.frame(), "Draft 1")).toContain("paused");
  });
});

describe("the minimal queue", () => {
  it("leads each row with its place and state, and the buttons follow the text", async () => {
    const t = await mount(
      queueOf([queuedRow(0, "suspended", "work", "run the migration dry run again")], 1, ["work"]),
      { settings: { ui: { mode: "minimal" } } },
    );
    const row = rowOf(t.view.frame(), "run the migration");
    expect(row).toMatch(
      /^\s*1 suspended run the migration dry run again\s{2,}\[Resume\]\s{2}\[Remove\]\s*$/u,
    );
  });
});

describe("the queue settings", () => {
  it("change the labels, the row text, its length and the collapse width as they are edited", async () => {
    const t = await mount(
      queueOf([queuedRow(0, "queued", "work", "a rather long message to cut")], 1, ["work"]),
    );
    t.config.set(
      configWith({
        queue: {
          title: "Waiting ({count})",
          pausedTitle: "On hold ({count})",
          row: "#{index} [{state}] {text}",
          statePaused: "held",
          continueLabel: "Go on",
          removeLabel: "Drop {index}",
          textMaxChars: 10,
        },
      }),
    );
    await t.settle();
    const frame = t.view.frame();
    expect(frame).toContain("On hold (1)");
    expect(frame).toContain("#1 [held] a rather \u2026");
    expect(frame).toContain("Go on");
    expect(frame).toContain("Drop");

    t.config.set(configWith({ queue: { collapseBelowColumns: 200 } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("a rather");
    expect(t.view.frame()).toContain("Expand queue");

    t.config.set(configWith({ queue: { enabled: false } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("Queue");
  });
});

function install(initial: TestQueue) {
  const runtime = fakeQueuePort(initial);
  const source = createQueueSource(runtime.port);
  source.follow(initial);
  const actions = createActionRegistry();
  const catalog = buildCatalog(builtinThemes());
  const store = createAppStore({ themeId: catalog.themes[0]?.id ?? "", runtime: undefined });
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const { feature } = queueFeature({ source });
  feature.install({
    slots: createSlotRegistry(),
    client: createClientStore({ schedule: () => () => undefined }),
    app: store,
    config: createStore(testConfig()),
    actions,
  });
  return { actions, runtime, source };
}

describe("the queue actions", () => {
  it("Shift+Escape stops and continues the queue", async () => {
    const t = install(queueOf([queuedRow(0, "running"), queuedRow(1)]));
    expect(t.actions.get("run.stopContinue")?.keys).toEqual(["shift+escape"]);
    expect(await t.actions.run("run.stopContinue")).toEqual({ ok: true });
    expect(t.runtime.log).toEqual(["stopAndContinue"]);
  });

  it("a refused stop-and-continue comes back as a refusal, not a silent success", async () => {
    const t = install(queueOf([queuedRow(0, "running")]));
    t.runtime.refuseWith("stale runtime execution");
    expect(await t.actions.run("run.stopContinue")).toEqual({
      ok: false,
      reason: "stale runtime execution",
    });
  });

  it("the palette can resume a paused queue", async () => {
    const t = install(queueOf([queuedRow(0)], 1, ["work"]));
    expect(await t.actions.run("queue.continue")).toEqual({ ok: true });
    expect(t.source.view.get().pausedSessions).toEqual([]);
  });
});
