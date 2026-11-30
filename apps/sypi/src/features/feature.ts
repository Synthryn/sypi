import type { ActionRegistry } from "../actions/registry.ts";
import type { SypiConfig } from "../config/schema.ts";
import type { SlotRegistry } from "../slots/registry.ts";
import type { AppStore } from "../state/app-state.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { Store } from "../state/create-store.ts";

/** What a feature gets to install itself: the shared registries and stores of one client. */
export interface FeatureContext {
  readonly slots: SlotRegistry;
  /** The transcript model, fed by the runtime adapter. */
  readonly client: ClientStore;
  readonly app: AppStore;
  /** Live: replaced whenever applied settings change. */
  readonly config: Store<SypiConfig>;
  readonly actions: ActionRegistry;
}

/**
 * A built-in surface or behaviour. `install` declares its slot defaults and registers its actions;
 * the returned function undoes both.
 */
export interface Feature {
  readonly id: string;
  install(context: FeatureContext): () => void;
}
