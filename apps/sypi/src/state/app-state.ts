import type { SubscriptionPauseView } from "../../../../packages/protocol/src/subscription-pause.ts";
import type { Certainty } from "../runtime/control.ts";
import { createStore, type Store } from "./create-store.ts";

/** What the runtime reported when the client attached. */
export interface RuntimeStatus {
  readonly profile: string;
  readonly workspace: string;
  /** The machine the runtime runs on, when it is not this one; the status line's host segment joins it after this machine's name. */
  readonly host?: string;
  /** The model in use, once the runtime reports one. */
  readonly model?: string;
  /** The reasoning effort the model is set to, when one is. */
  readonly effort?: string;
}

/** How full the model's context window is, as the runtime last measured it. */
interface ContextUsage {
  /** Whole percent of the window in use; `null` when it is `unavailable`. */
  readonly percent: number | null;
  /** Whether the provider reported the request's size or the runtime estimated it. */
  readonly certainty: Certainty;
}

/** Where the plan package's plan mode stands for the status line; absent while it is off. */
export type PlanPhase = "planning" | "review" | "approved";

/**
 * The landing of an empty conversation, mid-motion or at rest: `progress` is 0 on the landing
 * (artwork above a centred composer) and 1 on the conversation (composer docked). Absent when the
 * conversation is showing and nothing moves. Kept by the hero feature, read by the shell.
 */
export interface Stage {
  readonly progress: number;
  /** Width of the centred composer, in columns. */
  readonly composerWidth: number;
  /** Share of the window height left under the composer on the landing, in percent. */
  readonly belowShare: number;
  /** What sits under the composer on the landing. */
  readonly below: boolean;
  /** Rows the artwork needs above the composer; the space under the composer gives way for them. */
  readonly artRows: number;
}

export interface AppState {
  readonly themeId: string;
  readonly runtime: RuntimeStatus | undefined;
  /** The sessions a private run erases when it ends; read by the status line. Absent outside the client. */
  readonly erasedAtEnd?: readonly string[];
  /** Accounts the runtime holds back while a provider usage window is used up; kept by the subscription feature. */
  readonly subscription?: readonly SubscriptionPauseView[];
  /** Absent until the runtime has measured a request. */
  readonly context?: ContextUsage | undefined;
  /** The session whose compaction question is open; kept by the session-commands feature, read by the activity line. */
  readonly compactionAsked?: string | undefined;
  /** Prompts waiting behind the running one; kept by the queue feature, read by the activity line. */
  readonly queuedPrompts?: number | undefined;
  /** The confirmation of the latest provider sign-in, for screens that opened the sheet. */
  readonly signedIn?: string;
  /** The name of the model the person chose from the picker, for screens that opened it. */
  readonly modelChosen?: string;
  /** Segment ids the status line draws now, comma separated, so the frame does not say them twice. */
  readonly statusDrawn?: string | undefined;
  /** A pane fills the conversation area; kept by the panes feature, read by the shell. */
  readonly paneFullscreen?: boolean;
  /** Focus mode: no header, sidebars or status line, the conversation centred; kept by the focus feature, read by the shell. */
  readonly focus?: boolean;
  /**
   * Which sidebars the person asked for: absent follows the width, `false` hides one, `true`
   * shows it (as a drawer over the conversation where the width has no room beside it).
   */
  readonly sidebars?: {
    readonly left?: boolean;
    readonly right?: boolean;
    /** The right panel was opened beside the conversation: a narrower window hides it, not covers. */
    readonly rightDocked?: boolean;
  };
  /** The landing motion; see {@link Stage}. */
  readonly stage?: Stage | undefined;
  /** A plugin panel is showing above the composer; kept by the plugin-views feature, read by the shell, which gives the landing's artwork up for it. */
  readonly panelOpen?: boolean;
  /** The conversation is empty (the home screen); kept by the plugin-views feature, read by the shell, which lets the panel use the room the conversation would have. */
  readonly panelHome?: boolean;
  /** The keyboard is inside that panel; kept by the plugin-views feature, read by the shell, which then lets the panel grow. */
  readonly panelFocused?: boolean;
  /** The suggested message a package offers for the empty composer; kept by the plugin-ghost feature, read by the composer. */
  readonly composerGhost?: string;
  /** The vocabulary a package offers for completing the word being typed (shortest prefix, then words, best first); kept by the plugin-ghost feature. */
  readonly composerWords?: string;
  /** The plan package's plan mode, kept by the plan-mode feature. */
  readonly planMode?: PlanPhase | undefined;
  /** Directories the session added to its workspace; kept by the directories feature, read by the explorer and the composer's file mentions. */
  readonly directories?: readonly string[];
  /** Why some of `directories` are broad roots (the filesystem root, home, a system folder, a parent of the workspace); shown beside them in `/dirs`. */
  readonly directoryWarnings?: readonly { readonly path: string; readonly reason: string }[];
  /** Names of the MCP servers that are connected; kept by the mcp feature, announced by the minimal home screen. */
  readonly mcpConnected?: readonly string[];
  /** The vim key preset is in normal mode; kept by the key-presets feature, read by the composer. */
  readonly vimNormal?: boolean;
}

export type AppStore = Store<AppState>;

export function createAppStore(initial: AppState): AppStore {
  return createStore(initial);
}
