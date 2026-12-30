import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import { ThemeProvider, useAction, useRenderContext } from "@synthryn/sytui";
import { keyBindings } from "./actions/defaults.ts";
import type { ActionRegistry } from "./actions/registry.ts";
import type { SypiConfig } from "./config/schema.ts";
import { createSlotRegistry, drawnAs, type SlotRegistry } from "./slots/registry.ts";
import { SlotsProvider, UiModeProvider } from "./slots/slot.tsx";
import { declareShellDefaults, Shell } from "./shell/full.tsx";
import { CliShell } from "./shell/cli.tsx";
import { InlineShell } from "./shell/inline.tsx";
import { withWindowFit } from "./shell/responsive.ts";
import { useGraphics } from "./shell/graphics.tsx";
import type { AppStore } from "./state/app-state.ts";
import { useStore } from "./state/store.ts";
import { type Store } from "./state/create-store.ts";
import { EnvironmentProvider } from "./theme/context.tsx";
import { SuspendKey } from "./suspend-key.tsx";
import { ChordHint } from "./actions/chord-hint.tsx";
import { SystemMotionProbe } from "./theme/system-motion.tsx";
import { themeVariables } from "./theme/css.ts";
import { applyAppearance } from "./theme/appearance.ts";
import { applyIconPack } from "./theme/icons/apply.ts";
import { applyOverrides, type ThemeCatalog } from "./theme/registry.ts";
import type { LiveCatalog } from "./theme/live.ts";

export interface AppProps {
  readonly store: AppStore;
  /** A `LiveCatalog` redraws the app when the themes folder changes. */
  readonly catalog: ThemeCatalog | LiveCatalog;
  /** Live: replaced whenever applied settings change. */
  readonly config: Store<SypiConfig>;
  readonly actions: ActionRegistry;
  /** Surfaces and their contributors; a fresh registry of defaults when omitted. */
  readonly slots?: SlotRegistry;
}

function KeyBinding({ id, actions }: { id: string; actions: ActionRegistry }): null {
  // A chord of a package that is off finds no action.
  useAction(id, () => void (actions.get(id) !== undefined && actions.run(id)));
  return null;
}

export function App({
  store,
  catalog,
  config: configStore,
  actions,
  slots,
}: AppProps): ReactElement {
  const config = useStore(configStore, (current) => current);
  // The shell's slots are declared once for this mount; `slots` and `store` are fixed for the app's life.
  const [slotRegistry] = useState(() => {
    const registry = slots ?? createSlotRegistry();
    declareShellDefaults(registry, store);
    return registry;
  });
  useEffect(
    () =>
      actions.register({
        id: "layout.restore",
        title: "Restore default layout",
        run: () => slotRegistry.restoreDefaultLayout(),
      }),
    [actions, slotRegistry],
  );
  const graphics = useGraphics();
  const themeId = useStore(store, (state) => state.themeId);
  // A refreshed catalog resolves fresh theme objects, so the active one changing redraws the app.
  const active = useSyncExternalStore(
    (listener) => ("subscribe" in catalog ? catalog.subscribe(listener) : () => undefined),
    () => catalog.get(themeId),
  );
  const base = active ?? catalog.themes[0];
  if (base === undefined) throw new Error("no usable theme");
  const shown = useMemo(() => {
    const themed = applyOverrides(base, { ...config.theme.overrides });
    const iconed = applyIconPack(themed, config, catalog.iconPacks);
    return applyAppearance(iconed.theme, iconed.config);
  }, [base, config, catalog]);
  const { theme } = shown;
  const inline = config.ui.mode === "inline";
  const { columns, rows } = useRenderContext().viewport;
  const windowed = useMemo(
    () => withWindowFit(shown.config, columns, rows),
    [shown.config, columns, rows],
  );
  const environment = useMemo(
    () => ({ theme, config: windowed, actions, graphics }),
    [theme, windowed, actions, graphics],
  );
  return (
    <ThemeProvider theme={themeVariables(theme, { cell: !graphics })} mode={theme.scheme}>
      <div
        data-route={graphics ? "pixel" : "cell"}
        className={inline ? "flex flex-col w-full" : "flex flex-col h-full w-full"}
      >
        <SlotsProvider value={slotRegistry}>
          {/* Zen draws every surface as Full does, inline as Minimal does. */}
          <UiModeProvider value={drawnAs(config.ui.mode)}>
            <EnvironmentProvider value={environment}>
              {keyBindings(config).map((binding) => (
                <KeyBinding key={binding.id} id={binding.id} actions={actions} />
              ))}
              <SuspendKey actions={actions} />
              <SystemMotionProbe config={configStore} />
              {inline ? (
                <InlineShell app={store} />
              ) : config.ui.mode === "minimal" ? (
                <CliShell app={store} />
              ) : (
                <Shell app={store} />
              )}
              {/* After the shell, which would otherwise paint over it. */}
              <ChordHint />
            </EnvironmentProvider>
          </UiModeProvider>
        </SlotsProvider>
      </div>
    </ThemeProvider>
  );
}
