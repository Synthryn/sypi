import { useMemo, type ReactElement } from "react";
import { ThemeProvider } from "sytui";
import { render } from "sytui/testing";
import { createActionRegistry, type ActionRegistry } from "../actions/registry.ts";
import type { SypiConfig } from "../config/schema.ts";
import { createSlotRegistry, type SlotRegistry } from "../slots/registry.ts";
import { Slot, SlotsProvider } from "../slots/slot.tsx";
import { createAppStore } from "../state/app-state.ts";
import { createClientStore } from "../state/client-store.ts";
import { useStore } from "../state/store.ts";
import { createStore, type Store } from "../state/create-store.ts";
import { preloadTooltips } from "../ui/tooltips.ts";
import { testConfig } from "../testing/settings.ts";
import { EnvironmentProvider } from "../theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../theme/css.ts";
import { applyOverrides, buildCatalog } from "../theme/registry.ts";
import { builtinThemes } from "../theme/themes/builtin.ts";
import type { UiEvent } from "../state/events.ts";
import type { Feature } from "./feature.ts";

type Values = Record<string, Record<string, unknown>>;

const catalog = buildCatalog(builtinThemes());

/** Installs one feature into fresh stores and draws the named slots, top to bottom. */
export async function mountFeature(
  feature: Feature,
  slotIds: readonly string[],
  options: {
    readonly settings?: Values;
    readonly columns?: number;
    readonly rows?: number;
    /** Keeps a header row above and a status row below the slots, as the shell does. */
    readonly shellRows?: boolean;
    /** The directory the runtime serves; default a made-up path. */
    readonly workspace?: string;
    /** Draw as a graphics terminal does (pictures as pixels); default false. */
    readonly graphics?: boolean;
    /** Use this store (kept in step with real settings by the test) instead of a fresh one. */
    readonly config?: Store<SypiConfig>;
    /** Runs before the feature installs, to declare other surfaces. */
    readonly before?: (context: {
      readonly slots: SlotRegistry;
      readonly actions: ActionRegistry;
    }) => void;
  } = {},
) {
  const config = options.config ?? createStore<SypiConfig>(testConfig(options.settings));
  const slots = createSlotRegistry();
  const client = createClientStore({ schedule: () => () => undefined });
  const app = createAppStore({
    themeId: config.get().theme.id,
    runtime: { profile: "Default", workspace: options.workspace ?? "/work/project" },
  });
  const actions = createActionRegistry();
  options.before?.({ slots, actions });
  feature.install({ slots, client, app, config, actions });
  const base = catalog.get(config.get().theme.id);
  if (base === undefined) throw new Error("theme missing");
  const theme = applyOverrides(base, {});

  function Harness(): ReactElement {
    const current = useStore(config, (value) => value);
    // Stable like the app's own: a fresh object per render would redraw every consumer of the context.
    const environment = useMemo(
      () => ({ theme, config: current, actions, graphics: options.graphics ?? false }),
      [current],
    );
    return (
      <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
        <SlotsProvider value={slots}>
          <EnvironmentProvider value={environment}>
            <div className="flex flex-col h-full w-full bg-canvas text-ink">
              {options.shellRows === true && <span>HEADER</span>}
              {slotIds.map((id) => (
                <Slot key={id} id={id} />
              ))}
              {options.shellRows === true && <span>STATUS</span>}
            </div>
          </EnvironmentProvider>
        </SlotsProvider>
      </ThemeProvider>
    );
  }
  // The app loads the tooltip machinery before its first screen is used; a timed page open must not pay for it.
  preloadTooltips();
  const view = await render(<Harness />, {
    columns: options.columns ?? 100,
    rows: options.rows ?? 24,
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
