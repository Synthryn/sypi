import { createContext, useContext } from "react";
import type { SypiConfig } from "../config/schema.ts";
import type { ActionRegistry } from "../actions/registry.ts";
import type { Theme } from "./tokens.ts";

/** Everything a view reads: the resolved theme, the user's settings and the action registry. */
export interface ViewEnvironment {
  readonly theme: Theme;
  readonly config: SypiConfig;
  readonly actions: ActionRegistry;
  /** The terminal draws images (Kitty route); false on the cell route. */
  readonly graphics: boolean;
}

const EnvironmentContext = createContext<ViewEnvironment | null>(null);
export const EnvironmentProvider = EnvironmentContext.Provider;

export function useEnvironment(): ViewEnvironment {
  const environment = useContext(EnvironmentContext);
  if (environment === null) throw new Error("useEnvironment needs the app providers");
  return environment;
}
