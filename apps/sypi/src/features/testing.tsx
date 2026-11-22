import type { ReactElement } from "react";
import { ThemeProvider } from "sytui";
import { render } from "sytui/testing";
import { createActionRegistry } from "../actions/registry.ts";
import type { SypiConfig } from "../config/schema.ts";
import { createSlotRegistry } from "../slots/registry.ts";
import { Slot, SlotsProvider } from "../slots/slot.tsx";
import { createAppStore } from "../state/app-state.ts";
import { createClientStore } from "../state/client-store.ts";
import { createStore, useStore } from "../state/store.ts";
import { testConfig } from "../testing/settings.ts";
import { EnvironmentProvider } from "../theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../theme/css.ts";
import { applyOverrides, buildCatalog } from "../theme/registry.ts";
import { BUILTIN_THEMES } from "../theme/themes/builtin.ts";
import type { UiEvent } from "../state/events.ts";
import type { Feature } from "./feature.ts";

type Values = Record<string, Record<string, unknown>>;

const catalog = buildCatalog(BUILTIN_THEMES);

/** Installs one feature into fresh stores and draws the named slots, top to bottom. */
export async function mountFeature(
  feature: Feature,
  slotIds: readonly string[],
  options: { readonly settings?: Values; readonly columns?: number } = {},
) {
  const config = createStore<SypiConfig>(testConfig(options.settings));
  const slots = createSlotRegistry();
  const client = createClientStore({ schedule: () => () => undefined });
  const app = createAppStore({
    themeId: config.get().theme.id,
    runtime: { profile: "Default", workspace: "/work/project" },
  });
  const actions = createActionRegistry();
  feature.install({ slots, client, app, config, actions });
  const base = catalog.get(config.get().theme.id);
  if (base === undefined) throw new Error("theme missing");
  const theme = applyOverrides(base, {});

  function Harness(): ReactElement {
    const current = useStore(config, (value) => value);
    return (
      <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
        <SlotsProvider value={slots}>
          <EnvironmentProvider value={{ theme, config: current, actions, graphics: false }}>
            <div className="flex flex-col h-full w-full bg-canvas text-ink">
              {slotIds.map((id) => (
                <Slot key={id} id={id} />
              ))}
            </div>
          </EnvironmentProvider>
        </SlotsProvider>
      </ThemeProvider>
    );
  }
  const view = await render(<Harness />, {
    columns: options.columns ?? 100,
    rows: 24,
    tailwind: { theme: tailwindThemeCss(theme) },
  });
  /** Pushes events and applies them now. */
  const emit = (...events: UiEvent[]) => {
    client.push(...events);
    client.flush();
  };
  /** Resolves once a render that sees every store update made so far has been drawn. */
  const settle = () => view.rerender(<Harness />);
  return { view, slots, client, app, config, actions, emit, settle };
}

export const configWith = (values: Values): SypiConfig => testConfig(values);
