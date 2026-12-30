import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Profiler, type ReactElement } from "react";
import { render } from "@synthryn/sytui/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { FEATURES } from "../../../../apps/sypi/src/features/all.ts";
import { installFeatures } from "../../../../apps/sypi/src/features/index.ts";
import { runControlFeature } from "../../../../apps/sypi/src/features/run-control/index.ts";
import {
  settingsFeature,
  SETTINGS_OPEN,
} from "../../../../apps/sypi/src/features/settings/index.tsx";
import { fixtureSession } from "../../../../apps/sypi/src/runtime/fixture.ts";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { eventually } from "../../../helpers/eventually.ts";

const catalog = buildCatalog(builtinThemes());
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanups.splice(0).toReversed()) await step();
  // A frame still queued on the fake clock would stall every later draw.
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/**
 * The whole client and its settings page, counting every React commit. The settings files are
 * watched every 50 ms, so a watcher that repaints when nothing changed shows. `turn` plays the
 * `tools` fixture's scripted turn to its end.
 */
async function mountCounted(turn: boolean) {
  // The newline hint follows the terminal.
  vi.stubEnv("TERM_PROGRAM", "ghostty");
  vi.stubEnv("TMUX", "");
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
    // The status line repaints on each new minute: start on one, so none falls in the window.
    now: new Date(2026, 0, 1, 12, 0),
  });
  const root = mkdtempSync(join(tmpdir(), "sypi-idle-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  const settings = new Settings({
    registry: SETTINGS,
    home,
    workspace: join(root, "work"),
    pollMs: 50,
  });
  settings.start();
  const config = testConfig({});
  const configStore = createStore(config);
  const client = createClientStore();
  const store = createAppStore({ themeId: config.theme.id, runtime: undefined });
  const actions = createActionRegistry();
  const slots = createSlotRegistry();
  const session = turn ? fixtureSession("tools", "/work", client, { autoApproveMs: 1 }) : undefined;
  const runControl =
    session === undefined
      ? undefined
      : runControlFeature({ client, control: session.control, config: configStore });
  registerDefaultActions(actions, {
    store,
    catalog,
    exit: () => undefined,
    ...(runControl === undefined ? {} : { handlers: runControl.run.handlers }),
  });
  const undo = installFeatures({ slots, client, app: store, config: configStore, actions }, [
    ...FEATURES,
    settingsFeature({ settings, catalog }),
    ...(runControl === undefined ? [] : [runControl.feature]),
  ]);
  const theme = catalog.get(config.theme.id);
  if (theme === undefined) throw new Error("theme missing");
  let commits = 0;
  const app: ReactElement = (
    <Profiler id="app" onRender={() => (commits += 1)}>
      <App store={store} catalog={catalog} config={configStore} actions={actions} slots={slots} />
    </Profiler>
  );
  const view = await render(app, {
    columns: 120,
    rows: 40,
    tailwind: { theme: tailwindThemeCss(theme) },
  });
  cleanups.push(async () => {
    undo();
    await session?.close();
    client.dispose();
    await view.unmount();
    settings.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { view, actions, commits: () => commits };
}

/** Plays the screen's own clock until it shows what is asked for. */
async function play(ready: () => boolean): Promise<void> {
  while (!ready()) await vi.advanceTimersByTimeAsync(20);
}

/**
 * Resolves after 45 seconds of the screen's own clock without a commit. A file read that a slow
 * machine finishes late may still draw once, which starts the 45 seconds again; a screen that
 * keeps repainting never gets there.
 */
async function drawsNothing(t: Awaited<ReturnType<typeof mountCounted>>): Promise<void> {
  await eventually(async () => {
    const before = t.commits();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(t.commits() - before).toBe(0);
  });
}

describe("an idle screen draws nothing", () => {
  it("on Home", async () => {
    const t = await mountCounted(false);
    expect(t.view.frame()).toContain("Shift+Enter newline");
    await drawsNothing(t);
  });

  it("on Settings", async () => {
    const t = await mountCounted(false);
    await t.actions.run(SETTINGS_OPEN);
    await play(() => t.view.frame().includes("Search settings"));
    await drawsNothing(t);
    expect(t.view.frame()).toContain("Search settings");
  });

  it("in a chat whose turn has finished", async () => {
    const t = await mountCounted(true);
    await play(() => /\bidle\b/u.test(t.view.frame()));
    await drawsNothing(t);
    expect(t.view.frame()).toMatch(/\bidle\b/u);
    expect(t.view.frame()).toContain("bash pnpm test");
  });
});
