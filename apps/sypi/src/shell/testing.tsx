import type { ReactElement } from "react";
import { render } from "sytui/testing";
import { registerDefaultActions } from "../actions/defaults.ts";
import { createActionRegistry } from "../actions/registry.ts";
import { App } from "../app.tsx";
import type { SypiConfig } from "../config/schema.ts";
import type { Feature } from "../features/feature.ts";
import { createSlotRegistry } from "../slots/registry.ts";
import { createAppStore } from "../state/app-state.ts";
import { createClientStore } from "../state/client-store.ts";
import { createStore } from "../state/create-store.ts";
import { testConfig } from "../testing/settings.ts";
import { tailwindThemeCss } from "../theme/css.ts";
import { buildCatalog } from "../theme/registry.ts";
import { builtinThemes } from "../theme/themes/builtin.ts";

const catalog = buildCatalog(builtinThemes());

/** What a surface would draw: a labelled line. */
export const label = (text: string) => (): ReactElement => <span>{text}</span>;

/** The whole app over labelled stand-ins for the surfaces, with `features` installed. */
export async function mountShell(
  features: readonly Feature[],
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns: number; rows: number } = { columns: 120, rows: 36 },
) {
  const config = testConfig(settings);
  const configStore = createStore<SypiConfig>(config);
  const app = createAppStore({
    themeId: config.theme.id,
    runtime: { profile: "Default", workspace: "/work" },
  });
  const client = createClientStore({ schedule: () => () => undefined });
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store: app, catalog, exit: () => undefined });
  const slots = createSlotRegistry();
  slots.declare("transcript", label("TRANSCRIPT"));
  slots.declare("todos", label("TODOS"));
  slots.declare("composer", label("COMPOSER"));
  slots.declare("statusline", label("STATUS"));
  slots.declare("sidebar.left", label("LEFTBAR"));
  slots.declare("sidebar.right", label("RIGHTBAR"));
  const undo = features.map((feature) =>
    feature.install({ slots, client, app, config: configStore, actions }),
  );
  const first = catalog.get(config.theme.id);
  if (first === undefined) throw new Error("theme missing");
  const element = (
    <App store={app} catalog={catalog} config={configStore} actions={actions} slots={slots} />
  );
  const view = await render(element, { ...size, tailwind: { theme: tailwindThemeCss(first) } });
  /** Lets pending store and registry updates reach the frame. */
  const settle = () => view.rerender(element);
  const change = <K extends "zen" | "split" | "toasts">(key: K, patch: Partial<SypiConfig[K]>) =>
    configStore.set((current) => ({ ...current, [key]: { ...current[key], ...patch } }));
  return {
    view,
    app,
    client,
    actions,
    slots,
    config: configStore,
    settle,
    change,
    stop: async () => {
      for (const step of undo.toReversed()) step();
      await view.unmount();
    },
  };
}

/** The column where `needle` starts on the first line containing it, or -1. */
export function columnOf(frame: string, needle: string): number {
  const line = frame.split("\n").find((text) => text.includes(needle));
  return line === undefined ? -1 : line.indexOf(needle);
}
