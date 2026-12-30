import type { ReactElement } from "react";
import { render, type RenderOptions } from "@synthryn/sytui/testing";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import type { SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import type { Feature } from "../../../../apps/sypi/src/features/feature.ts";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore, type AppState } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";

const catalog = buildCatalog(builtinThemes());

/** What a surface would draw: a labelled line. */
export const label = (text: string) => (): ReactElement => <span>{text}</span>;

export const lines = (name: string, count: number) => (): ReactElement => (
  <div className="flex flex-col">
    {Array.from({ length: count }, (_, i) => (
      <span key={i}>{`${name}${i}`}</span>
    ))}
  </div>
);

/** The whole app over labelled stand-ins for the surfaces, with `features` installed. */
export async function mountShell(
  features: readonly Feature[],
  settings: Record<string, Record<string, unknown>> = {},
  size: Pick<RenderOptions, "columns" | "rows" | "renderer"> = { columns: 120, rows: 36 },
  /** Which sidebars were asked for; the right one is closed until it is. */
  sidebars?: AppState["sidebars"],
  /** What the entry point mounts round the app. */
  wrap: (app: ReactElement) => ReactElement = (app) => app,
) {
  const config = testConfig(settings);
  const configStore = createStore<SypiConfig>(config);
  const app = createAppStore({
    themeId: config.theme.id,
    runtime: { profile: "Default", workspace: "/work" },
    ...(sidebars === undefined ? {} : { sidebars }),
  });
  const client = createClientStore({ schedule: () => () => undefined });
  const actions = shippedActionRegistry();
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
  const element = wrap(
    <App store={app} catalog={catalog} config={configStore} actions={actions} slots={slots} />,
  );
  const view = await render(element, { ...size, tailwind: { theme: tailwindThemeCss(first) } });
  /** Lets pending store and registry updates reach the frame. */
  const settle = () => view.rerender(element);
  const change = <K extends "focus" | "split" | "toasts">(key: K, patch: Partial<SypiConfig[K]>) =>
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
