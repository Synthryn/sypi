import type { SubscriptionPauseView } from "../../../../packages/protocol/src/subscription-pause.ts";
import type { Certainty } from "../runtime/control.ts";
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
  /** Whole percent of the window in use; `null` when it is `unavailable`. */
  readonly percent: number | null;
  /** Whether the provider reported the request's size or the runtime estimated it. */
  readonly certainty: Certainty;
}

/** Where the plan package's plan mode stands for the status line; absent while it is off. */
export type PlanPhase = "planning" | "review" | "approved";

export interface AppState {
  readonly themeId: string;
  readonly runtime: RuntimeStatus | undefined;
  /** Accounts the runtime holds back while a provider usage window is used up; kept by the subscription feature. */
  readonly subscription?: readonly SubscriptionPauseView[];
  /** Absent until the runtime has measured a request. */
  readonly context?: ContextUsage | undefined;
  /** The confirmation of the latest provider sign-in, for screens that opened the sheet. */
  readonly signedIn?: string;
  /** A pane fills the conversation area; kept by the panes feature, read by the shell. */
  readonly paneFullscreen?: boolean;
  /** Zen mode: no header, sidebars or status line, the conversation centred; kept by the zen feature, read by the shell. */
  readonly zen?: boolean;
  /**
   * Which sidebars the person asked for: absent follows the width, `false` hides one, `true`
   * shows it (as a drawer over the conversation where the width has no room beside it).
   */
  readonly sidebars?: { readonly left?: boolean; readonly right?: boolean };
  /** The plan package's plan mode, kept by the plan-mode feature. */
  readonly planMode?: PlanPhase | undefined;
}

export type AppStore = Store<AppState>;

export function createAppStore(initial: AppState): AppStore {
  return createStore(initial);
}
