import { createStore, type Store } from "./store.ts";

/** What the runtime reported when the client attached. */
export interface RuntimeStatus {
  readonly profile: string;
  readonly workspace: string;
  /** The model in use, once the runtime reports one. */
  readonly model?: string;
}

export interface AppState {
  readonly themeId: string;
  readonly runtime: RuntimeStatus | undefined;
}

export type AppStore = Store<AppState>;

export function createAppStore(initial: AppState): AppStore {
  return createStore(initial);
}
