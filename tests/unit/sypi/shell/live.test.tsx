import { render } from "@synthryn/sytui/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import { FEATURES } from "../../../../apps/sypi/src/features/all.ts";
import { installFeatures } from "../../../../apps/sypi/src/features/index.ts";
import { approvalsFeature } from "../../../../apps/sypi/src/features/approvals/index.ts";
import { runControlFeature } from "../../../../apps/sypi/src/features/run-control/index.ts";
import { fixtureSession } from "../../../../apps/sypi/src/runtime/fixture.ts";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { columnOf } from "./testing.tsx";

const catalog = buildCatalog(builtinThemes());
const cleanups: (() => Promise<void> | void)[] = [];
// Once per test, never per mount: replacing the clock drops the client's shared frame timer
// (state/frame.ts) while it still counts as armed, and nothing draws again.
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
});
afterEach(async () => {
  for (const step of cleanups.splice(0).toReversed()) await step();
  // A frame still queued on the fake clock would stall every later draw.
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

/** The whole client over the `tools` fixture, which stops at the approval until it is answered. */
async function mountLive(
  size: { columns: number; rows: number },
  settings: Record<string, Record<string, unknown>> = {},
) {
  const config = testConfig(settings);
  const configStore = createStore(config);
  const client = createClientStore();
  const store = createAppStore({
    themeId: config.theme.id,
    runtime: undefined,
    // The right panel is closed until asked for; ask only where it fits beside the conversation.
    ...(size.columns >= 100 ? { sidebars: { right: true } } : {}),
  });
  const session = fixtureSession("tools", "/work", client, { autoApproveMs: false });
  const control = session.control;
  const runControl = runControlFeature({ client, control, config: configStore });
  const approvals = approvalsFeature({ client, control });
  const actions = createActionRegistry();
  registerDefaultActions(actions, {
    store,
    catalog,
    exit: () => undefined,
    handlers: runControl.run.handlers,
  });
  const slots = createSlotRegistry();
  const undo = installFeatures({ slots, client, app: store, config: configStore, actions }, [
    ...FEATURES,
    runControl.feature,
    approvals.feature,
  ]);
  const theme = catalog.get(config.theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const view = await render(
    <App store={store} catalog={catalog} config={configStore} actions={actions} slots={slots} />,
    { ...size, tailwind: { theme: tailwindThemeCss(theme) } },
  );
  cleanups.push(async () => {
    undo();
    await session.close();
    client.dispose();
    await view.unmount();
  });
  return { view, client, configStore };
}

/** Plays the screen's own clock until it shows what is asked for. */
const play = async (ready: () => boolean): Promise<void> => {
  while (!ready()) await vi.advanceTimersByTimeAsync(20);
};

const lineOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

async function waiting(
  size: { columns: number; rows: number },
  settings: Record<string, Record<string, unknown>> = {},
) {
  const t = await mountLive(size, settings);
  await play(() => t.view.frame().includes("Permission needed"));
  // The dock glides into place.
  await vi.advanceTimersByTimeAsync(1000);
  return t;
}

describe("the live fixture through the whole shell", () => {
  it("says the run needs approval, not idle, while the fixture waits for approval", async () => {
    const t = await waiting({ columns: 120, rows: 36 });
    expect(t.view.frame()).toContain("needs approval");
    expect(t.view.frame()).not.toContain("idle");
  });

  it("at 120 columns the todos live in the sidebar and the transcript keeps its tail", async () => {
    const t = await waiting({ columns: 120, rows: 36 }, { tools: { collapsedRead: false } });
    const frame = t.view.frame();
    expect(columnOf(frame, "Todos 0/3")).toBeGreaterThan(80);
    expect(frame).toContain("\u25ba Read src/app.ts");
    expect(frame).toContain("\u25be \u2261 read");
    expect(frame).not.toContain("Jump to live");
    expect(lineOf(frame, "Permission needed")).toBeGreaterThan(lineOf(frame, "\u25be \u2261 read"));
  });

  it("todosInSidebar=false puts the stack above the composer instead", async () => {
    const t = await waiting({ columns: 120, rows: 36 }, { layout: { todosInSidebar: false } });
    const frame = t.view.frame();
    // In the conversation column, left of the right rail the todos otherwise fill.
    expect(columnOf(frame, "Todos 0/3")).toBeLessThan(80);
    expect(lineOf(frame, "Todos 0/3")).toBeLessThan(lineOf(frame, "Permission needed"));
  });

  it("at 40 columns the stack is one summary line and the approval stays reachable", async () => {
    const t = await waiting({ columns: 40, rows: 36 }, { tools: { collapsedRead: false } });
    const frame = t.view.frame();
    expect(frame).toContain("Todos 0/3");
    expect(frame).not.toContain("Change the greeting");
    expect(frame.split("\n").find((line) => line.includes("Todos 0/3"))).toContain("Read src/app");
    expect(frame).toContain("Permission needed");
    expect(frame).not.toContain("Jump to live");
    // The open read card is only its excerpt now, and the transcript still ends on its tail.
    expect(frame).toContain("show 9 more rows");
  });

  it("todoSummaryBelowColumns decides where the summary gives way to the full stack", async () => {
    const t = await waiting({ columns: 40, rows: 40 }, { layout: { todoSummaryBelowColumns: 30 } });
    expect(t.view.frame()).toContain("Change the greeting");
  });

  it("a larger minimum transcript height pushes the approval panel down", async () => {
    const small = await waiting({ columns: 60, rows: 30 }, { layout: { minTranscriptRows: 2 } });
    const large = await waiting({ columns: 60, rows: 30 }, { layout: { minTranscriptRows: 20 } });
    expect(lineOf(large.view.frame(), "Permission needed")).toBeGreaterThan(
      lineOf(small.view.frame(), "Permission needed"),
    );
  });

  it("at 80x30 the approval's answers stay on screen while its arguments scroll", async () => {
    const t = await waiting({ columns: 80, rows: 30 });
    const frame = t.view.frame();
    expect(frame).toContain("Allow once");
    expect(frame).toContain("Deny");
  });
});
