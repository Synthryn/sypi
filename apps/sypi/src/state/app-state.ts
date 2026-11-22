import type { SubscriptionPauseView } from "../../../../packages/protocol/src/subscription-pause.ts";
import { createStore, type Store } from "./store.ts";

/** What the runtime reported when the client attached. */
export interface RuntimeStatus {
  readonly profile: string;
  readonly workspace: string;
  /** The model in use, once the runtime reports one. */
  readonly model?: string;
}

/** How full the model's context window is, as the runtime last measured it. */
export interface ContextUsage {
  /** Whole percent of the window in use. */
  readonly percent: number;
}

export interface AppState {
  readonly themeId: string;
  readonly runtime: RuntimeStatus | undefined;
  /** Accounts the runtime holds back while a provider usage window is used up; kept by the subscription feature. */
  readonly subscription?: readonly SubscriptionPauseView[];
  /** Absent until the runtime has measured a request, or when the model's limit is unknown. */
  readonly context?: ContextUsage | undefined;
}

export type AppStore = Store<AppState>;

export function createAppStore(initial: AppState): AppStore {
  return createStore(initial);
}
