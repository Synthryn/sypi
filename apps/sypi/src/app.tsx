import { useMemo, type ReactElement } from "react";
import { ThemeProvider, useAction } from "sytui";
import { keyBindings } from "./actions/defaults.ts";
import type { ActionRegistry } from "./actions/registry.ts";
import type { SypiConfig } from "./config/schema.ts";
import { FullShell } from "./shell/full.tsx";
import { useGraphics } from "./shell/graphics.tsx";
import type { AppStore } from "./state/app-state.ts";
import { useStore } from "./state/store.ts";
import { EnvironmentProvider } from "./theme/context.tsx";
import { themeVariables } from "./theme/css.ts";
import { applyOverrides, type ThemeCatalog } from "./theme/registry.ts";

export interface AppProps {
  readonly store: AppStore;
  readonly catalog: ThemeCatalog;
  readonly config: SypiConfig;
  readonly actions: ActionRegistry;
}

function KeyBinding({ id, actions }: { id: string; actions: ActionRegistry }): null {
  useAction(id, () => void actions.run(id));
  return null;
}

/** Providers: theme scope, view environment and key bindings around the shell. */
export function App({ store, catalog, config, actions }: AppProps): ReactElement {
  const graphics = useGraphics();
  const themeId = useStore(store, (state) => state.themeId);
  const base = catalog.get(themeId) ?? catalog.themes[0];
  if (base === undefined) throw new Error("no usable theme");
  const theme = useMemo(
    () => applyOverrides(base, { ...config.theme.overrides }),
    [base, config.theme.overrides],
  );
  const environment = useMemo(
    () => ({ theme, config, actions, graphics }),
    [theme, config, actions, graphics],
  );
  return (
    <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
      <EnvironmentProvider value={environment}>
        {keyBindings(config).map((binding) => (
          <KeyBinding key={binding.id} id={binding.id} actions={actions} />
        ))}
        <FullShell store={store} />
      </EnvironmentProvider>
    </ThemeProvider>
  );
}
