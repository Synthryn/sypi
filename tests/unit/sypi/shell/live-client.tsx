import { render } from "@synthryn/sytui/testing";
import { afterEach, beforeEach, vi } from "vitest";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import { FEATURES } from "../../../../apps/sypi/src/features/all.ts";
import { installFeatures } from "../../../../apps/sypi/src/features/index.ts";
import { askFeature } from "../../../../apps/sypi/src/features/ask/index.tsx";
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

const catalog = buildCatalog(builtinThemes());
const cleanups: (() => Promise<void> | void)[] = [];
/** Puts the calling test file on a fake clock and unmounts what each test mounted. */
export function installLiveClock(): void {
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
}

/** The whole client over the `tools` fixture, which stops at the approval until it is answered. */
export async function mountLive(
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
  const approvals = approvalsFeature({ client, control, config: configStore });
  const actions = shippedActionRegistry();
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
    askFeature({ control }),
    approvals.feature,
  ]);
  const theme = catalog.get(config.theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const element = (
    <App store={store} catalog={catalog} config={configStore} actions={actions} slots={slots} />
  );
  const view = await render(element, { ...size, tailwind: { theme: tailwindThemeCss(theme) } });
  cleanups.push(async () => {
    undo();
    await session.close();
    client.dispose();
    await view.unmount();
  });
  const settle = () => view.rerender(element);
  return {
    view,
    client,
    control,
    store,
    configStore,
    actions,
    slots,
    settle,
    approvals: approvals.approvals,
  };
}

/** Plays the screen's own clock until it shows what is asked for. */
export const play = async (ready: () => boolean): Promise<void> => {
  while (!ready()) await vi.advanceTimersByTimeAsync(20);
};

export const lineOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

/** The client once it stops at the approval, with the dock in place. */
export async function waiting(
  size: { columns: number; rows: number },
  settings: Record<string, Record<string, unknown>> = {},
) {
  const t = await mountLive(size, settings);
  await play(() => t.view.frame().includes("Permission needed"));
  // The dock glides into place.
  await vi.advanceTimersByTimeAsync(1000);
  // Native frames land on the real event loop, which the fake clock does not wait for: the last
  // one (the scroll back to the tail once the dock took its rows) may still be in flight.
  await t.settle();
  return t;
}
