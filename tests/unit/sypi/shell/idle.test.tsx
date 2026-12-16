import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Profiler, type ReactElement } from "react";
import { setTimeout as delay } from "node:timers/promises";
import { render } from "sytui/testing";
import { afterEach, describe, expect, it } from "vitest";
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

const catalog = buildCatalog(builtinThemes());
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanups.splice(0).toReversed()) await step();
});

/**
 * The whole client and its settings page, counting every React commit. The settings files are
 * watched every 50 ms, so a watcher that repaints when nothing changed shows. `turn` plays the
 * `tools` fixture's scripted turn to its end.
 */
async function mountCounted(turn: boolean) {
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

/** Commits while nothing happens: after the screen has come to rest, over a second and a half of real time. */
async function commitsAtRest(t: Awaited<ReturnType<typeof mountCounted>>): Promise<number> {
  // Let entry motion (arrival fade, hero stage, list reveal) finish first.
  await delay(1200);
  const before = t.commits();
  await delay(1500);
  return t.commits() - before;
}

async function until(
  t: Awaited<ReturnType<typeof mountCounted>>,
  ready: (frame: string) => boolean,
): Promise<void> {
  for (let waited = 0; !ready(t.view.frame()) && waited < 8000; waited += 50) await delay(50);
}

describe("an idle screen draws nothing", () => {
  it("on Home", async () => {
    const t = await mountCounted(false);
    expect(t.view.frame()).toContain("shift+enter newline");
    expect(await commitsAtRest(t)).toBe(0);
  });

  it("on Settings", async () => {
    const t = await mountCounted(false);
    await t.actions.run(SETTINGS_OPEN);
    await until(t, (frame) => /Search [\d,]+ settings/u.test(frame));
    expect(t.view.frame()).toMatch(/Search [\d,]+ settings/u);
    expect(await commitsAtRest(t)).toBe(0);
  });

  it("in a chat whose turn has finished", { timeout: 30_000 }, async () => {
    const t = await mountCounted(true);
    await until(t, (frame) => /\bidle\b/u.test(frame));
    expect(t.view.frame()).toMatch(/\bidle\b/u);
    expect(t.view.frame()).toContain("bash pnpm test");
    expect(await commitsAtRest(t)).toBe(0);
  });
});
