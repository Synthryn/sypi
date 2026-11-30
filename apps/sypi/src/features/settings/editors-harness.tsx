import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "sytui/testing";
import { afterEach } from "vitest";
import { registerDefaultActions } from "../../actions/defaults.ts";
import { createActionRegistry } from "../../actions/registry.ts";
import { App } from "../../app.tsx";
import { bindSettings } from "../../config/bind.ts";
import { SETTINGS } from "../../config/definitions.ts";
import { configFrom } from "../../config/schema.ts";
import { Settings } from "../../config/settings.ts";
import { createSlotRegistry } from "../../slots/registry.ts";
import { createAppStore } from "../../state/app-state.ts";
import { createClientStore } from "../../state/client-store.ts";
import { createStore } from "../../state/create-store.ts";
import { tailwindThemeCss } from "../../theme/css.ts";
import { buildCatalog } from "../../theme/registry.ts";
import { builtinThemes } from "../../theme/themes/builtin.ts";
import { FEATURES } from "../all.ts";
import { installFeatures } from "../index.ts";
import { themeStudioFeature } from "../themes/index.tsx";
import { settingsFeature, SETTINGS_OPEN } from "./index.tsx";

const catalog = buildCatalog(builtinThemes());
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0).toReversed()) await undo();
});

export const CTRL_S = "{Control>}s{/Control}";
/** The editor tests move the profile and model segments, so the file starts with a bar that has both. */
export const SEED = '[statusline]\nleft = "runtime,profile,workspace,model"\n';
export const ALT = (key: string): string => `{Alt>}${key}{/Alt}`;
export const SHIFT = (key: string): string => `{Shift>}${key}{/Shift}`;

/**
 * The whole client (shell, shipped features, settings page) over real settings files in a
 * throwaway home, with a segment from a plugin that shows the colours the shell draws text in.
 */
export async function mountEditors(files: { global?: string } = {}, rows = 36, columns = 120) {
  const root = mkdtempSync(join(tmpdir(), "sypi-editors-"));
  const home = join(root, "home");
  const workspace = join(root, "work");
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(join(workspace, ".sypi"), { recursive: true });
  const globalFile = join(home, "config", "settings.toml");
  writeFileSync(globalFile, files.global ?? SEED);
  const settings = new Settings({ registry: SETTINGS, home, workspace, pollMs: 50 });
  const config = createStore(configFrom(settings, home));
  const client = createClientStore({ schedule: () => () => undefined });
  const app = createAppStore({
    themeId: config.get().theme.id,
    runtime: { profile: "Default", workspace: "/work/project" },
  });
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store: app, catalog, exit: () => undefined });
  const slots = createSlotRegistry();
  const undo = installFeatures({ slots, client, app, config, actions }, [
    ...FEATURES,
    themeStudioFeature({ catalog }),
    settingsFeature({ settings, catalog }),
  ]);
  slots.register({
    slot: "statusline.segment.probe",
    owner: "plugin:probe",
    op: { kind: "add" },
    render: ((data: { theme: { colors: { subtle: string; ink: string } } }) =>
      `ink=${data.theme.colors.ink} subtle=${data.theme.colors.subtle}`) as never,
  });
  const unbind = bindSettings(settings, home, { config, app });
  settings.start();
  const first = catalog.get(config.get().theme.id);
  if (first === undefined) throw new Error("theme missing");
  const tree = (
    <App store={app} catalog={catalog} config={config} actions={actions} slots={slots} />
  );
  const view = await render(tree, {
    columns,
    rows,
    tailwind: { theme: tailwindThemeCss(first) },
  });
  cleanups.push(async () => {
    undo();
    unbind();
    settings.close();
    client.dispose();
    await view.unmount();
    rmSync(root, { recursive: true, force: true });
  });
  const settle = () => view.rerender(tree);
  const keys = async (text: string): Promise<void> => {
    await view.user.keyboard(text);
    await settle();
  };
  const open = async (): Promise<void> => {
    await actions.run(SETTINGS_OPEN);
    await settle();
  };
  const saved = (): string => (existsSync(globalFile) ? readFileSync(globalFile, "utf8") : "");
  return {
    view,
    config,
    app,
    actions,
    slots,
    settings,
    settle,
    keys,
    open,
    saved,
    frame: () => view.frame(),
  };
}
