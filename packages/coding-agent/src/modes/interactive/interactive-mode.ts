/**
 * Interactive mode for the coding agent.
 * Handles TUI rendering and user interaction, delegating business logic to AgentSession.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { Api, AssistantMessage, ImageContent, Message, Model } from "@synthryn/sypi-ai/compat";
import {
  type AutocompleteProvider,
  type EditorDraftSnapshot,
  type EditorComponent,
  type KeyId,
  type MarkdownTheme,
  type Component,
  type OverlayHandle,
  Container,
  Loader,
  matchesKey,
  ProcessTerminal,
  Spacer,
  setKeybindings,
  Text,
  TruncatedText,
  TUI,
  ViewportLayout,
} from "@synthryn/sypi-tui";
import chalk from "chalk";
import {
  APP_NAME,
  APP_TITLE,
  CONFIG_DIR_NAME,
  getAgentDir,
  STAR_REPO_URL,
  VERSION,
} from "../../config.ts";
import {
  type AgentSession,
  type AgentSessionEvent,
  parseSkillBlock,
} from "../../core/agent-session.ts";
import { UpdateNotice } from "./components/update-notice.ts";
import { StarInvite, starInviteStatePath } from "../../core/star-invite.ts";
import { openBrowser } from "../../utils/open-browser.ts";
import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import {
  CACHE_TTL_MS,
  type CacheMiss,
  collectCacheMisses,
  detectCacheMiss,
  getLastPromptCacheActivity,
} from "../../core/cache-stats.ts";
import type {
  AutocompleteProviderFactory,
  EditorFactory,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionRunner,
  ExtensionUIContext,
  ExtensionUIDialogOptions,
  ExtensionWidgetOptions,
  ProjectTrustContext,
  WorkingIndicatorOptions,
} from "../../core/extensions/index.ts";
import {
  FooterDataProvider,
  type NativeSelectionStatusProvider,
  type ReadonlyFooterDataProvider,
  type ToolResolutionStatusProvider,
} from "../../core/footer-data-provider.ts";
import { configureHttpDispatcher } from "../../core/http-dispatcher.ts";
import { KeybindingsManager } from "../../core/keybindings.ts";
import { reportCrashAndExit } from "../../core/telemetry-wiring.ts";
import { HerdrAgentReporter } from "../../core/herdr.ts";
import { checkTmuxKeyboardSetup } from "../../core/tmux.ts";
import { UserAttentionTracker } from "../../core/user-attention.ts";
import { expandFileMentions } from "../../cli/file-processor.ts";
import { createCompactionSummaryMessage } from "../../core/messages.ts";
import { execCommand } from "../../core/exec.ts";
import { findExactModelReferenceMatch } from "../../core/model-resolver.ts";
import { isRuntimeProfileEnabled, RuntimeProfiler } from "../../core/runtime-profiler.ts";
import {
  formatMissingSessionCwdPrompt,
  type MissingSessionCwdError,
} from "../../core/session-cwd.ts";
import { formatPromptCacheAuditWarning } from "../../core/prompt-cache-audit.ts";
import {
  type SessionEntry,
  type SessionManager,
  sessionEntryToContextMessages,
} from "../../core/session-manager.ts";
import type { TruncationResult } from "../../core/tools/truncate.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../../core/trust-manager.ts";
import {
  CORE_USAGE_PROVIDER_IDS,
  createRuntimeUsageSnapshotReader,
} from "../../core/usage-runtime.ts";
import { usageProviderSummary } from "../../core/usage-surface.ts";
import { readLocalUsageHistory } from "../../core/local-usage-history.ts";
import {
  listProfileNames,
  setActiveProfile,
  type EffectiveProfileOptions,
} from "../../core/profile.ts";
import {
  mountFramedOverlay,
  runBoard,
  type OverlayFactory,
  type OverlayHost,
  type OverlayHostOptions,
} from "../../core/tui/overlay.ts";
import { readActiveGoal } from "../../core/session-usage.ts";
import type { SessionMode } from "../../core/session-mode.ts";
import { FooterSlot } from "../../core/tui/footer-slot.ts";
import { createStatuslineLiveHooks, type HudAction } from "../../core/tui/statusline/controller.ts";
import { formatTokens } from "../../core/tui/statusline/hud-render.ts";
import type { StatuslineLiveHooks } from "../../core/statusline-live-hooks.ts";
import { readClipboardText } from "../../utils/clipboard.ts";
import { extensionForImageMimeType, readClipboardImage } from "../../utils/clipboard-image.ts";
import { killTrackedDetachedChildren } from "../../utils/shell.ts";
import { ensureTool } from "../../utils/tools-manager.ts";
import { preloadSyPiLogo } from "./assets/sypi-logo.ts";
import { createInteractiveAutocompleteProvider } from "./autocomplete-provider.ts";
import { expandComposerContexts, type ComposerContextResolver } from "./composer-context.ts";
import { createComposerContextResolver } from "./composer-context-runtime.ts";
import {
  discoverComposerShellCommands,
  type ComposerShellCommand,
} from "./composer-project-commands.ts";
import {
  composerHelpItems,
  composerHistoryPalette,
  openComposerQuickPalette,
  quickControlItems,
} from "./composer-quick-actions.ts";
import { composerSettingValue } from "./composer-setting-values.ts";
import { CommandHandlers } from "./command-handlers.ts";
import {
  cancelInteractiveCustomSurfaces,
  showInteractiveCustomSurface,
  type InteractiveCustomSurfaceFactory,
  type InteractiveCustomSurfaceHost,
  type InteractiveCustomSurfaceOptions,
} from "./interactive-custom-surface.ts";
import { InteractiveExtensionDialogs } from "./interactive-extension-dialogs.ts";
import { showInteractiveSettings, type InteractiveSettingsHost } from "./interactive-settings.ts";
import {
  resumeInteractiveSession,
  showInteractiveSessionSelector,
  showInteractiveTreeSelector,
  showInteractiveUserMessageSelector,
  type InteractiveSessionNavigationHost,
} from "./interactive-session-navigation.ts";
import { routeInteractiveSubmit } from "./interactive-submit-router.ts";
import {
  AssistantMessageComponent,
  splitAssistantToolTimeline,
} from "./components/assistant-message.ts";
import { StreamingRenderGate } from "./components/streaming-render-gate.ts";
import { BashExecutionComponent } from "./components/bash-execution.ts";
import { BranchSummaryMessageComponent } from "./components/branch-summary-message.ts";
import { CompactionSummaryMessageComponent } from "./components/compaction-summary-message.ts";
import { ComposerEditor } from "./components/composer-editor.ts";
import { CustomEntryComponent } from "./components/custom-entry.ts";
import { CustomMessageComponent } from "./components/custom-message.ts";
import { LOADER_MOTION, MotionRuntime } from "./motion-runtime.ts";
import { isDeadTerminalError } from "./terminal-error.ts";
import { runFirstRunSetup } from "./first-run-setup-runner.ts";
import { HomeSurfaceComponent, type HomeSurfaceAction } from "./components/home-surface.ts";
import { keyDisplayText, keyText } from "./components/keybinding-hints.ts";
import { ModelSelectorComponent } from "./components/model-selector.ts";
import { NewSessionComponent } from "./components/new-session-surface.ts";
import { pickSessionHint } from "./components/session-hints.ts";
import {
  collectResourceDiagnostics,
  replaceResourceDiagnostics,
} from "./components/resource-diagnostics.ts";
import { NotificationCenter, type NotificationLevel } from "./components/notification-center.ts";
import { StatusNoticesComponent } from "./components/status-notices.ts";
import { PendingQueueHintsComponent } from "./components/pending-queue-hints.ts";
import { PresentationProfileSelectorComponent } from "./components/presentation-profile-selector.ts";
import { ReloadProgressComponent } from "./components/reload-progress.ts";
import { SkillInvocationMessageComponent } from "./components/skill-invocation-message.ts";
import {
  StartupDiagnosticsInboxComponent,
  type StartupDiagnostic,
} from "./components/startup-diagnostics-inbox.ts";
import {
  BranchSummaryStatusIndicator,
  CompactionStatusIndicator,
  IdleStatus,
  RetryStatusIndicator,
  type StatusIndicator,
  WorkingStatusIndicator,
} from "./components/status-indicator.ts";
import { ToolExecutionComponent } from "./components/tool-execution.ts";
import { createUsageHistoryBoard, usageHistoryLegend } from "./components/usage-history-board.ts";
import {
  claimToolCallOwner,
  createToolCallPresentation,
  matchesToolCallPresentation,
  updateToolCallPresentation,
  type ToolCallPresentation,
  type ToolCallPresentationUpdate,
} from "./components/tool-call-presentation.ts";
import { TrustSelectorComponent } from "./components/trust-selector.ts";
import { TranscriptComponent, type TranscriptOutcome } from "./components/transcript.ts";
import { UserMessageComponent } from "./components/user-message.ts";
import { editInExternalEditor } from "./external-editor.ts";
import { isUnknownModel, LoginFlow } from "./login-flow.ts";
import {
  appendTranscriptLateResult,
  appendTranscriptAfter,
  appendTranscriptLive,
  completeTranscriptLateResult,
  finalizeTranscript,
  interruptTranscriptLive,
  isExpandable,
} from "./interactive-transcript.ts";
import {
  getAvailableThemesWithPaths,
  getEditorTheme,
  getMarkdownTheme,
  getThemeByName,
  onThemeChange,
  setRegisteredThemes,
  stopThemeWatcher,
  Theme,
  theme,
} from "./theme/theme.ts";
import { InteractiveThemeController } from "./theme/theme-controller.ts";
import { paintTerminalCanvas, terminalCanvasBackgroundColor } from "./theme/terminal-canvas.ts";
import {
  PresentationProfileController,
  PresentationProfileStore,
  type PresentationPalette,
} from "./theme/presentation-profile.ts";

// Re-export keeps existing settings-seam consumers on this module.
export { createSettingsStatuslineSeam } from "./components/settings-seams.ts";

const PRESENTATION_PALETTE: PresentationPalette = {
  focus: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  selection: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  success: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  warning: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  error: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  "diff-added": {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  "diff-removed": {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
};

type CompactionQueuedMessage = {
  /** Pinned text sent to the session; @file mentions already expanded. */
  text: string;
  /** Pre-expansion composer text; history/dequeue/restore hand this back so a
   *  resend pins mentions exactly once. */
  originalText: string;
  images: ImageContent[];
  mode: "steer" | "followUp";
};

type RenderSessionItem = AgentMessage | Extract<SessionEntry, { type: "custom" }>;

function isCustomSessionEntry(
  item: RenderSessionItem,
): item is Extract<SessionEntry, { type: "custom" }> {
  return "type" in item && item.type === "custom";
}

const ANTHROPIC_SUBSCRIPTION_AUTH_WARNING =
  "Anthropic subscription auth is active. Third-party harness usage draws from extra usage and is billed per token, not your Claude plan limits. Manage extra usage at https://claude.ai/settings/usage. Disable this warning in /settings.";

function isAnthropicSubscriptionAuthKey(apiKey: string | undefined): boolean {
  return typeof apiKey === "string" && apiKey.startsWith("sk-ant-oat");
}

function quoteIfNeeded(value: string): string {
  if (value.length > 0 && !/[^a-zA-Z0-9_\-./~:@]/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function formatResumeCommand(sessionManager: SessionManager): string | undefined {
  if (!process.stdout.isTTY) return undefined;
  if (!sessionManager.isPersisted()) return undefined;

  const sessionFile = sessionManager.getSessionFile();
  if (!sessionFile || !fs.existsSync(sessionFile)) return undefined;

  const args = [APP_NAME];
  if (!sessionManager.usesDefaultSessionDir()) {
    args.push("--session-dir", quoteIfNeeded(sessionManager.getSessionDir()));
  }
  args.push("--session", sessionManager.getSessionId());
  return args.join(" ");
}

/**
 * Options for InteractiveMode initialization.
 */
export interface InteractiveModeOptions {
  /** Providers that were migrated to auth.json (shows warning) */
  migratedProviders?: string[];
  /** Settled native selections supplied by the host. */
  getNativeSelectionStatuses?: NativeSelectionStatusProvider;
  /** Settled search-tool choices supplied by the host. */
  getToolResolutionStatuses?: ToolResolutionStatusProvider;
  /** Warning message if session model couldn't be restored */
  modelFallbackMessage?: string;
  /** Cwd to trust after reload if it gained a .sypi directory during this implicitly trusted session. */
  autoTrustOnReloadCwd?: string;
  /** Initial message to send on startup (can include @file content) */
  initialMessage?: string;
  /** Images to attach to the initial message */
  initialImages?: ImageContent[];
  /** Additional messages to send after the initial message */
  initialMessages?: string[];
  /** Force verbose startup (overrides quietStartup setting) */
  verbose?: boolean;
  /** Injected clock for deterministic input gesture tests. */
  now?: () => number;
  telemetry?: { record(signal: unknown): void; drain(): Promise<void> };
}

/** Composer input after @file expansion, ready to be sent to the session. */
interface PendingUserPrompt {
  text: string;
  images: ImageContent[];
}

/**
 * Expand virtual context and @file mentions into pinned composer context.
 * Returns undefined when a mention cannot be pinned; errors are shown via the
 * given callback and the caller must keep the text in the composer (no send).
 * Slash commands route through extension/command machinery, so they pass through.
 * The cwd thunk is only invoked for non-slash text that may contain mentions.
 */
async function pinFileMentions(
  text: string,
  getCwd: () => string,
  showError: (message: string) => void,
  getContextResolver: () => ComposerContextResolver,
): Promise<PendingUserPrompt | undefined> {
  if (text.startsWith("/")) {
    return { text, images: [] };
  }

  const contextExpansion = await expandComposerContexts(text, {
    resolve: (kind, argument) => getContextResolver().resolve(kind, argument),
  });
  if (!contextExpansion.ok) {
    for (const error of contextExpansion.errors) {
      showError(`context: could not attach ${error.reference}: ${error.message}`);
    }
    return undefined;
  }

  const expansion = await expandFileMentions(contextExpansion.text, { cwd: getCwd() });
  if (!expansion.ok) {
    for (const error of expansion.errors) {
      showError(`could not pin ${error.mention}: ${error.message}`);
    }
    return undefined;
  }

  return {
    text: expansion.text,
    images: [...contextExpansion.images, ...expansion.images],
  };
}

/** No-op SIGINT handler while the TUI is suspended in the background. */
function ignoreSigint(): void {}

export class InteractiveMode {
  private runtimeHost: AgentSessionRuntime;
  private ui: TUI;
  private viewport: ViewportLayout;
  private viewportLeading: Container;
  private viewportTrailing: Container;
  private loadedResourcesContainer: Container;
  private homeSurface: HomeSurfaceComponent;
  private startupDiagnosticsInbox: StartupDiagnosticsInboxComponent;
  private startupDiagnostics = new Map<string, StartupDiagnostic>();
  private readonly updateNotice = new UpdateNotice({
    isEnabled: () => this.settingsManager.getUpdateCheckEnabled(),
    onAvailable: () => this.renderStartupSurface(),
  });
  // Occasional GitHub star ask on the idle home surface. Decides synchronously
  // from a tiny JSON read at first home render; no network anywhere.
  private readonly starInvite = new StarInvite({
    cachePath: starInviteStatePath(getAgentDir()),
    offline: process.env["SYPI_OFFLINE"] !== undefined,
    isEnabled: () => this.settingsManager.getShowStarInvite(),
    notice: {
      text: `star sypi on github · ${STAR_REPO_URL} · s open · d dismiss`,
      url: STAR_REPO_URL,
    },
  });
  private chatContainer: TranscriptComponent;
  private pendingMessagesContainer: Container;
  private statusContainer: Container;
  private defaultEditor: ComposerEditor;
  private editor: EditorComponent;
  private editorComponentFactory: EditorFactory | undefined;
  private autocompleteProvider: AutocompleteProvider | undefined;
  private autocompleteProviderWrappers: AutocompleteProviderFactory[] = [];
  private fdPath: string | undefined;
  private editorContainer: Container;
  private notificationCenter: NotificationCenter;
  private statusNotices: StatusNoticesComponent | undefined;
  private notificationOverlay: OverlayHandle | undefined;
  private footerDataProvider: FooterDataProvider;
  private statuslineHooks: StatuslineLiveHooks | undefined;
  // Stored so the same manager can be injected into custom editors, selectors, and extension UI.
  private keybindings: KeybindingsManager;
  private version: string;
  private isInitialized = false;
  private isStopped = false;
  private onInputCallback: ((input: PendingUserPrompt) => void) | undefined = undefined;
  private pendingUserInputs: PendingUserPrompt[] = [];
  private activeStatusIndicator: StatusIndicator | undefined = undefined;
  private readonly idleStatus = new IdleStatus();
  private workingMessage: string | undefined = undefined;
  private workingVisible = true;
  private workingIndicatorOptions: WorkingIndicatorOptions | undefined = undefined;
  private readonly defaultWorkingMessage = "Working...";
  private readonly defaultHiddenThinkingLabel = "Thinking...";
  private hiddenThinkingLabel = this.defaultHiddenThinkingLabel;

  private lastSigintTime = 0;
  private anthropicSubscriptionWarningShown = false;

  // Streaming message tracking
  private streamingComponent: AssistantMessageComponent | undefined = undefined;
  private streamingMessage: AssistantMessage | undefined = undefined;
  private readonly streamingRenderGate: StreamingRenderGate<AssistantMessage>;

  // Tool execution tracking: toolCallId -> component
  private pendingTools = new Map<string, ToolExecutionComponent>();
  private pendingToolFollowups = new Map<string, AssistantMessage>();
  /** Session-local ledger prevents cumulative stream snapshots from duplicating cards. */
  private toolCallPresentations = new Map<string, ToolCallPresentation>();

  // Tool output expansion state
  private toolOutputExpanded = false;

  // Thinking block visibility state
  private hideThinkingBlock = false;
  private outputPad = 1;

  // Skill commands: command name -> skill file path
  private skillCommands = new Map<string, string>();
  private shellCommandDiscoveryWarning: string | undefined;

  // Agent subscription unsubscribe function
  private unsubscribe: (() => void) | undefined = undefined;
  private agentEventQueue: Promise<void> = Promise.resolve();
  private signalCleanupHandlers: Array<() => void> = [];
  /** True while suspended via Ctrl+Z: stands the SIGINT shutdown handler down. */
  private sigintSuspended = false;

  // Track if editor is in bash mode (text starts with !)
  private isBashMode = false;

  // Track current bash execution component

  // Track pending bash components (shown in pending area, moved to chat on submit)
  private pendingBashComponents: BashExecutionComponent[] = [];

  // Auto-compaction state
  private autoCompactionEscapeHandler: (() => void) | undefined = undefined;

  // Auto-retry state
  private retryEscapeHandler: (() => void) | undefined = undefined;

  // Messages queued while compaction is running
  private compactionQueuedMessages: CompactionQueuedMessage[] = [];

  // Shutdown state
  private shutdownRequested = false;

  // Extension UI state
  private extensionDialogs: InteractiveExtensionDialogs;

  // Extension widgets (components rendered above/below the editor)
  private extensionWidgetsAbove = new Map<string, Component & { dispose?(): void }>();
  private extensionWidgetsBelow = new Map<string, Component & { dispose?(): void }>();
  private widgetContainerAbove!: Container;
  private widgetContainerBelow!: Container;

  // The one footer row at the UI root: the HUD statusline, or an extension's
  // own. Clearing an extension footer hands the row back to the statusline.
  private footerSlot = new FooterSlot<Component & { dispose?(): void }>({
    addChild: (component) => this.ui.addChild(component),
    removeChild: (component) => this.ui.removeChild(component),
    requestRender: () => this.ui.requestRender(),
  });

  // Header container that holds the built-in or custom header
  private headerContainer: Container;

  // Built-in header (logo + keybinding hints + changelog)
  private builtInHeader: Component | undefined = undefined;

  // Custom header from extension (undefined = use built-in header)
  private customHeader: (Component & { dispose?(): void }) | undefined = undefined;

  private options: InteractiveModeOptions;
  private autoTrustOnReloadCwd: string | undefined;
  private themeController: InteractiveThemeController;
  private loginFlow: LoginFlow;
  private commandHandlers: CommandHandlers;
  private readonly profiler: RuntimeProfiler;
  private readonly motion: MotionRuntime;
  private readonly now: () => number;
  private readonly userAttention = new UserAttentionTracker();
  private readonly herdrReporter = new HerdrAgentReporter();
  private herdrSessionBound = false;

  // Convenience accessors
  private get session(): AgentSession {
    return this.runtimeHost.session;
  }
  private get agent() {
    return this.session.agent;
  }
  private get sessionManager() {
    return this.session.sessionManager;
  }
  private get settingsManager() {
    return this.session.settingsManager;
  }

  constructor(runtimeHost: AgentSessionRuntime, options: InteractiveModeOptions = {}) {
    this.runtimeHost = runtimeHost;
    this.options = options;
    this.userAttention.subscribe((state) => this.herdrReporter.setAttention(state));
    this.autoTrustOnReloadCwd = options.autoTrustOnReloadCwd;
    this.runtimeHost.setBeforeSessionInvalidate(() => {
      this.resetExtensionUI();
    });
    this.runtimeHost.setRebindSession(async () => {
      await this.rebindCurrentSession({ renderBeforeBind: true });
    });
    this.version = VERSION;
    this.now = options.now ?? Date.now;
    this.motion = new MotionRuntime(this.settingsManager.getMotionLevel());
    Loader.setDefaultMotion(this.motion.loader(LOADER_MOTION));
    this.ui = new TUI(
      new ProcessTerminal(),
      this.settingsManager.getShowHardwareCursor(),
      getAgentDir(),
    );
    this.notificationCenter = new NotificationCenter(this.ui);
    this.streamingRenderGate = new StreamingRenderGate(
      (message) => this.streamingComponent?.updateContent(message),
      () => this.ui.requestRender(),
      { intervalMs: 80 },
    );
    this.profiler = new RuntimeProfiler(this.ui);
    this.ui.setClearOnShrink(this.settingsManager.getClearOnShrink());
    this.headerContainer = new Container();
    this.loadedResourcesContainer = new Container();
    this.viewportLeading = new Container();
    this.viewportLeading.addChild(this.headerContainer);
    this.viewportLeading.addChild(this.loadedResourcesContainer);
    this.homeSurface = new HomeSurfaceComponent(
      {
        version: this.version,
        profile: this.session.getActiveProfileName(),
        model: "choose model",
        skillCount: 0,
        hint: pickSessionHint(this.sessionManager.getSessionId()),
      },
      (action) => this.openHomeAction(action),
    );
    this.startupDiagnosticsInbox = new StartupDiagnosticsInboxComponent([], {
      onAction: (diagnostic) => this.openStartupDiagnostic(diagnostic),
    });
    this.chatContainer = new TranscriptComponent({
      // Notice rows never reach here: TranscriptComponent.openRow filters them.
      onOpen: ({ row }) => {
        this.ui.showOverlay(row.component, {
          fullscreen: true,
          pointerPolicy: "full",
          dismissOnEscape: true,
        });
      },
      requestRender: () => this.ui.requestRender(),
    });
    this.ui.onTextSelectionModeChange = (active) => {
      if (!active) {
        this.chatContainer.cancelClaim.settle({ kind: "keyboard", data: "" });
      }
    };
    this.pendingMessagesContainer = new Container();
    this.statusContainer = new Container();
    this.widgetContainerAbove = new Container();
    this.widgetContainerBelow = new Container();
    this.keybindings = KeybindingsManager.create();
    setKeybindings(this.keybindings);
    const editorPaddingX = this.settingsManager.getEditorPaddingX();
    const autocompleteMaxVisible = this.settingsManager.getAutocompleteMaxVisible();
    const composerHistoryLimit = this.settingsManager.getComposerHistoryLimit();
    this.defaultEditor = new ComposerEditor(this.ui, getEditorTheme(), this.keybindings, {
      paddingX: editorPaddingX,
      autocompleteMaxVisible,
      historyLimit: composerHistoryLimit,
      placeholder: this.settingsManager.getComposerPlaceholder(),
    });
    this.editor = this.defaultEditor;
    this.editorContainer = new Container();
    this.editorContainer.addChild(this.editor as Component);
    this.extensionDialogs = new InteractiveExtensionDialogs({
      ui: this.ui,
      keybindings: this.keybindings,
      editorContainer: this.editorContainer,
      getEditor: () => this.editor,
      getExternalEditorCommand: () => this.settingsManager.getExternalEditorCommand(),
      toggleToolOutputExpansion: () => this.toggleToolOutputExpansion(),
    });
    // Page keys remain a keyboard fallback for transcript scrolling. The
    // viewport leases wheel-only reporting while chat is active, while an
    // open autocomplete keeps its own navigation keys.
    this.ui.addInputListener((data) => {
      if (this.ui.getFocus() !== this.editor) return undefined;
      if (this.editor.isShowingAutocomplete?.() === true) return undefined;
      if (this.keybindings.matches(data, "app.transcript.scrollUp")) {
        this.chatContainer.setScrollOffset(this.chatContainer.scrollOffset + 10);
        return { consume: true };
      }
      if (this.keybindings.matches(data, "app.transcript.scrollDown")) {
        this.chatContainer.setScrollOffset(this.chatContainer.scrollOffset - 10);
        return { consume: true };
      }
      return undefined;
    });
    // The star-invite banner keys are consumed only while the idle home
    // surface shows the banner and the composer is empty, so 'd' and 's'
    // never steal typed text.
    this.ui.addInputListener((data) => {
      if (data !== "d" && data !== "s") return undefined;
      if (this.ui.getFocus() !== this.editor) return undefined;
      if (this.starInvite.value === undefined) return undefined;
      if (!this.loadedResourcesContainer.children.includes(this.homeSurface)) return undefined;
      if (this.editor.getText().length > 0) return undefined;
      this.homeSurface.handleInput(data);
      return { consume: true };
    });
    this.configureCancellation();
    this.footerDataProvider = new FooterDataProvider(
      this.sessionManager.getCwd(),
      options.getNativeSelectionStatuses,
      options.getToolResolutionStatuses,
    );
    const statusNotices = new StatusNoticesComponent(
      this.notificationCenter,
      this.footerDataProvider,
    );
    this.statusNotices = statusNotices;
    this.viewportTrailing = new Container();
    this.viewportTrailing.addChild(this.pendingMessagesContainer);
    this.viewportTrailing.addChild(this.statusContainer);
    this.viewportTrailing.addChild(this.widgetContainerAbove);
    this.viewportTrailing.addChild(this.editorContainer);
    this.viewportTrailing.addChild(this.widgetContainerBelow);
    this.viewport = new ViewportLayout(
      this.viewportLeading,
      this.chatContainer,
      this.viewportTrailing,
    );
    this.ui.setApplicationViewport(true);
    // Keep runtime feedback terminal-anchored so it never changes the composer
    // viewport or competes with the HUD's footer rows.
    this.notificationOverlay = this.ui.showOverlay(statusNotices, {
      anchor: "top-right",
      width: "45%",
      maxHeight: 2,
      margin: { top: 1, right: 1 },
      nonCapturing: true,
      pointerPolicy: "none",
    });

    // Load hide thinking block setting
    this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
    this.toolOutputExpanded = this.settingsManager.getToolOutputExpanded();
    this.workingVisible = this.settingsManager.getShowWorkingStatus();
    this.outputPad = this.settingsManager.getOutputPad();

    // Register themes from resource loader and initialize
    setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
    this.themeController = new InteractiveThemeController(
      this.ui,
      this.settingsManager,
      (message) => this.showError(message),
      () => {
        this.ui.setTerminalBackgroundColor(terminalCanvasBackgroundColor(theme));
        this.updateEditorBorderColor();
      },
    );
    this.ui.setLinePainter((line, width) => paintTerminalCanvas(theme, line, width));
    this.ui.setTerminalBackgroundColor(terminalCanvasBackgroundColor(theme));

    this.loginFlow = new LoginFlow({
      ui: this.ui,
      modelRuntime: () => this.session.modelRuntime,
      currentModel: () => this.session.model,
      setModel: (model) => this.session.setModel(model),
      overlay: () => this.overlayHost(),
      showStatus: (message) => this.showStatus(message),
      showError: (message) => this.showError(message),
      mountEditorSurface: (component) => {
        this.editorContainer.clear();
        this.editorContainer.addChild(component);
        this.ui.setFocus(component);
        this.ui.requestRender();
      },
      restoreEditor: () => {
        this.editorContainer.clear();
        this.editorContainer.addChild(this.editor);
        this.ui.setFocus(this.editor);
        this.ui.requestRender();
      },
      updateEditorBorderColor: () => this.updateEditorBorderColor(),
      updateAvailableProviderCount: () => this.updateAvailableProviderCount(),
      warnAboutAnthropicSubscriptionAuth: (model) =>
        this.maybeWarnAboutAnthropicSubscriptionAuth(model),
    });
    this.commandHandlers = new CommandHandlers({
      ui: this.ui,
      session: () => this.session,
      sessionManager: () => this.sessionManager,
      overlay: () => this.overlayHost(),
      chat: () => this.chatContainer,
      showStatus: (message) => this.showStatus(message),
      showError: (message) => this.showError(message),
      showWarning: (message) => this.showWarning(message),
      clearStatusIndicator: () => this.clearStatusIndicator(),
      showExtensionConfirm: (title, message) => this.showExtensionConfirm(title, message),
      showExtensionNotify: (message, type) => this.showExtensionNotify(message, type),
      promptForMissingSessionCwd: (error) => this.promptForMissingSessionCwd(error),
      handleFatalRuntimeError: (prefix, error) => this.handleFatalRuntimeError(prefix, error),
      importFromJsonl: (inputPath, cwdOverride) =>
        this.runtimeHost.importFromJsonl(inputPath, cwdOverride),
      newSession: () => this.runtimeHost.newSession(),
      resetSessionSlate: () => this.resetSessionSlate(),
      mountPendingBash: (component) => {
        this.pendingMessagesContainer.addChild(component);
        this.pendingBashComponents.push(component);
      },
    });
  }

  private configureCancellation(): void {
    this.ui.setCancelKeyMatcher((data) => this.keybindings.matches(data, "app.interrupt"));
    this.ui.registerCancelClaim(this.chatContainer.cancelClaim);
    this.ui.registerCancelClaim({
      rung: "live-operation",
      isActive: () =>
        this.session.isStreaming ||
        this.session.isBashRunning ||
        this.session.isCompacting ||
        this.retryEscapeHandler !== undefined,
      settle: () => this.abortLiveOperation(),
    });
    this.ui.registerCancelClaim({
      rung: "shell-mode",
      isActive: () => this.isBashMode,
      settle: () => this.defaultEditor.onEscape?.(),
    });
  }

  private abortLiveOperation(): void {
    if (this.session.isStreaming) this.restoreQueuedMessagesToEditor({ abort: true });
    if (this.session.isBashRunning) this.session.abortBash();
    if (this.session.isCompacting) this.session.abortCompaction();
    if (this.retryEscapeHandler !== undefined) this.session.abortRetry();
  }

  private createBaseAutocompleteProvider(): AutocompleteProvider {
    return createInteractiveAutocompleteProvider({
      getModels: () => this.session.modelRuntime.getAvailable(),
      getLoginProviderOptions: () => this.loginFlow.getLoginProviderOptions(),
      getProfileNames: () => listProfileNames(this.runtimeHost.services.agentDir),
      promptTemplates: this.session.promptTemplates,
      extensionCommands: this.session.extensionRunner.getRegisteredCommands(),
      skills: this.session.resourceLoader.getSkills().skills,
      enableSkillCommands: this.settingsManager.getEnableSkillCommands(),
      skillCommands: this.skillCommands,
      getComposerHistory: () => this.defaultEditor.getHistory(),
      getShellCommands: () => this.projectShellCommands(),
      getSettingValue: (id) =>
        composerSettingValue(id, {
          settings: this.settingsManager,
          activeProfile: this.session.getActiveProfileName(),
          model: this.session.model,
          thinkingLevel: this.session.thinkingLevel,
        }),
      cwd: this.sessionManager.getCwd(),
      fdPath: this.fdPath,
    });
  }

  private projectShellCommands(): readonly ComposerShellCommand[] {
    try {
      const commands = discoverComposerShellCommands(this.sessionManager.getCwd());
      this.shellCommandDiscoveryWarning = undefined;
      return commands;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== this.shellCommandDiscoveryWarning) {
        this.shellCommandDiscoveryWarning = message;
        this.showWarning(`shell: could not read project scripts - ${message}`);
      }
      return [];
    }
  }

  private composerContextResolver(): ComposerContextResolver {
    return createComposerContextResolver({
      cwd: () => this.sessionManager.getCwd(),
      diagnostics: () => [...this.startupDiagnostics.values()],
      messages: () => this.session.messages,
      exec: execCommand,
      readClipboardText,
      readClipboardImage,
    });
  }

  private setupAutocompleteProvider(): void {
    let provider = this.createBaseAutocompleteProvider();
    const triggerCharacters = [...(provider.triggerCharacters ?? [])];
    for (const wrapProvider of this.autocompleteProviderWrappers) {
      provider = wrapProvider(provider);
      triggerCharacters.push(...(provider.triggerCharacters ?? []));
    }
    if (triggerCharacters.length > 0) {
      provider.triggerCharacters = [...new Set(triggerCharacters)];
    }

    this.autocompleteProvider = provider;
    this.defaultEditor.setAutocompleteProvider(provider);
    if (this.editor !== this.defaultEditor) {
      this.editor.setAutocompleteProvider?.(provider);
    }
  }

  async init(): Promise<void> {
    if (this.isInitialized) return;

    this.registerSignalHandlers();

    // Both are needed: fd for autocomplete, rg for grep tool and bash commands.
    // The startup transcript owns fallback warnings after the TUI starts.
    // The gem mark may ride inside the compiled binary, so it preloads in
    // parallel for the home surface's first render.
    const [fdPath, rgPath] = await Promise.all([
      ensureTool("fd", true),
      ensureTool("rg", true),
      preloadSyPiLogo(),
    ]);
    this.fdPath = fdPath;

    this.renderWidgets(); // Initialize with default spacer
    this.ui.addChild(this.viewport);
    this.ui.setFocus(this.editor);

    this.setupKeyHandlers();
    this.setupEditorSubmitHandler();

    // Attach the autocomplete provider before the composer renders as
    // input-ready: the slash legend advertises `/ palette` at startup, and
    // slash input arriving before the provider lands used to be dropped
    // silently (requestAutocomplete early-returns without a provider).
    // bindCurrentSessionExtensions re-attaches the full provider after
    // extensions bind; the swap preserves an open or in-flight slash
    // request.
    this.setupAutocompleteProvider();

    // Start the UI before initializing extensions so session_start handlers can use interactive dialogs
    this.ui.start();
    this.isInitialized = true;
    this.updateNotice.start();
    this.showSearchFallbackWarnings(fdPath, rgPath);

    await this.themeController.applyFromSettings();

    // The home surface owns launch identity and discoverability at every
    // width. Keep one empty replacement point for extension headers.
    this.builtInHeader = new Text("", 0, 0);
    this.headerContainer.addChild(this.builtInHeader);
    this.ui.requestRender();

    // Initialize extensions first so resources are shown before messages
    await this.rebindCurrentSession();

    // Render initial messages AFTER showing loaded resources
    this.renderInitialMessages();

    // Set up theme file watcher
    onThemeChange(() => {
      this.ui.invalidate();
      this.ui.setTerminalBackgroundColor(terminalCanvasBackgroundColor(theme));
      this.updateEditorBorderColor();
      this.ui.requestRender();
    });

    // Set up git branch watcher (uses provider instead of footer)
    this.footerDataProvider.onBranchChange(() => {
      this.ui.requestRender();
    });

    // Initialize available provider count for footer display
    this.updateAvailableProviderCount();
  }

  /**
   * Update terminal title with session name and cwd.
   */
  private updateTerminalTitle(): void {
    const cwdBasename = path.basename(this.sessionManager.getCwd());
    const sessionName = this.sessionManager.getSessionName();
    if (sessionName) {
      this.ui.terminal.setTitle(`${APP_TITLE} - ${sessionName} - ${cwdBasename}`);
    } else {
      this.ui.terminal.setTitle(`${APP_TITLE} - ${cwdBasename}`);
    }
  }

  /**
   * Run the interactive mode. This is the main entry point.
   * Initializes the UI, shows warnings, processes initial messages, and starts the interactive loop.
   */
  async run(): Promise<void> {
    await this.init();
    await this.startPerformanceProfile();

    if (!process.env["SYPI_OFFLINE"]) {
      void this.session.modelRuntime
        .refresh()
        .then(() => this.updateAvailableProviderCount())
        .catch((error: unknown) => {
          this.runtimeHost.runtimeLog.recordError("model refresh", error, "warning");
        });
    }

    // Check tmux keyboard setup asynchronously
    void checkTmuxKeyboardSetup().then((warning) => {
      if (warning) {
        this.setStartupDiagnostic({
          id: "startup:tmux",
          severity: "warning",
          summary: "tmux keyboard setup needs review",
          detail: warning,
          action: { id: "settings", label: "open settings" },
        });
      }
      return undefined;
    });

    // Show startup warnings
    const {
      migratedProviders,
      modelFallbackMessage,
      initialMessage,
      initialImages,
      initialMessages,
    } = this.options;

    if (migratedProviders && migratedProviders.length > 0) {
      this.setStartupDiagnostic({
        id: "startup:migrated-credentials",
        severity: "info",
        summary: "credentials migrated",
        detail: `migrated credentials for ${migratedProviders.join(", ")}`,
        action: { id: "settings", label: "open settings" },
      });
    }

    const modelsJsonError = this.session.modelRuntime.getError();
    if (modelsJsonError) {
      this.setStartupDiagnostic({
        id: "startup:model-catalog",
        severity: "error",
        summary: "model catalog needs attention",
        detail: modelsJsonError,
        action: { id: "settings", label: "open settings" },
      });
    }

    if (modelFallbackMessage) {
      this.setStartupDiagnostic({
        id: "startup:model-fallback",
        severity: "warning",
        summary: "previous model unavailable",
        detail: modelFallbackMessage,
        action: { id: "settings", label: "open settings" },
      });
    }

    void this.maybeWarnAboutAnthropicSubscriptionAuth();

    // Process initial messages
    if (initialMessage) {
      try {
        await this.session.prompt(
          initialMessage,
          initialImages === undefined ? {} : { images: initialImages },
        );
      } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
        this.showError(errorMessage);
      }
    }

    if (initialMessages) {
      for (const message of initialMessages) {
        try {
          await this.session.prompt(message);
        } catch (error: unknown) {
          const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
          this.showError(errorMessage);
        }
      }
    }

    // Main interactive loop
    while (true) {
      const userInput = await this.getUserInput();
      try {
        await this.session.prompt(
          userInput.text,
          userInput.images.length > 0 ? { images: userInput.images } : undefined,
        );
      } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
        this.showError(errorMessage);
      }
    }
  }

  private getMarkdownThemeWithSettings(): MarkdownTheme {
    return {
      ...getMarkdownTheme(),
      codeBlockIndent: this.settingsManager.getCodeBlockIndent(),
    };
  }

  private setStartupDiagnostic(diagnostic: StartupDiagnostic): void {
    this.startupDiagnostics.set(diagnostic.id, diagnostic);
    this.renderStartupSurface();
  }

  private clearStartupDiagnostic(id: string): void {
    if (!this.startupDiagnostics.delete(id)) return;
    this.renderStartupSurface();
  }

  private renderStartupSurface(): void {
    const skills = this.session.resourceLoader.getSkills().skills;
    const model = this.session.model;
    this.homeSurface.setFacts({
      version: this.version,
      profile: this.session.getActiveProfileName(),
      model: model && !isUnknownModel(model) ? model.id : "choose model",
      skillCount: skills.length,
      hint: pickSessionHint(this.sessionManager.getSessionId()),
      diagnosticCount: this.startupDiagnostics.size,
      ...(this.updateNotice.value === undefined ? {} : { updateNotice: this.updateNotice.value }),
      ...(this.starInvite.value === undefined ? {} : { starNotice: this.starInvite.value }),
    });
    this.startupDiagnosticsInbox.setDiagnostics(Array.from(this.startupDiagnostics.values()));
    this.loadedResourcesContainer.clear();
    this.loadedResourcesContainer.addChild(this.homeSurface);
    if (this.startupDiagnostics.size > 0) {
      this.loadedResourcesContainer.addChild(new Spacer(1));
      this.loadedResourcesContainer.addChild(this.startupDiagnosticsInbox);
    }
    this.ui.requestRender();
  }

  private openStartupDiagnostic(diagnostic: StartupDiagnostic): void {
    if (diagnostic.action.id === "settings") {
      this.showSettingsSelector();
      return;
    }
    const command = diagnostic.action.id.startsWith("command:")
      ? diagnostic.action.id.slice("command:".length)
      : undefined;
    if (!command) return;
    this.editor.setText("");
    this.defaultEditor.onSubmit?.(command);
  }

  private openHomeAction(action: HomeSurfaceAction): void {
    if (action === "dismissStar") {
      this.starInvite.dismiss();
      this.renderStartupSurface();
      return;
    }
    if (action === "openStar") {
      void openBrowser(STAR_REPO_URL).catch((error: unknown) => {
        this.showError(error instanceof Error ? error.message : String(error));
      });
      return;
    }
    if (action === "settings") {
      this.showSettingsSelector();
      return;
    }
    if (action === "sessions") {
      this.showSessionSelector();
      return;
    }
    this.editor.setText("");
    this.editor.handleInput("/");
  }

  private showLoadedResources(): void {
    replaceResourceDiagnostics(collectResourceDiagnostics(this.session), this.startupDiagnostics);
    this.renderStartupSurface();
  }

  /**
   * Initialize the extension system with TUI-based UI context.
   */
  private async bindCurrentSessionExtensions(): Promise<void> {
    const uiContext = this.createExtensionUIContext();
    this.statuslineHooks = createStatuslineLiveHooks(
      {
        exec: (command, args, options) =>
          execCommand(command, args, this.sessionManager.getCwd(), options),
      },
      {
        onActivate: (action) => this.openStatuslineAction(action),
        readSessionMode: () => this.session.sessionMode,
      },
    );
    await this.session.bindExtensions({
      uiContext,
      mode: "tui",
      coreStatuslineLiveHooks: this.statuslineHooks,
      abortHandler: () => {
        this.restoreQueuedMessagesToEditor({ abort: true });
      },
      commandContextActions: {
        waitForIdle: () => this.session.waitForIdle(),
        newSession: async (options) => {
          this.clearStatusIndicator();
          try {
            return await this.runtimeHost.newSession(options);
          } catch (error: unknown) {
            return this.handleFatalRuntimeError("Failed to create session", error);
          }
        },
        fork: async (entryId, options) => {
          try {
            const result = await this.runtimeHost.fork(entryId, options);
            if (!result.cancelled) {
              this.editor.setText(result.selectedText ?? "");
              this.showStatus("Forked to new session");
            }
            return { cancelled: result.cancelled };
          } catch (error: unknown) {
            return this.handleFatalRuntimeError("Failed to fork session", error);
          }
        },
        navigateTree: async (targetId, options) => {
          const result = await this.session.navigateTree(targetId, {
            ...(options?.summarize === undefined ? {} : { summarize: options.summarize }),
            ...(options?.customInstructions === undefined
              ? {}
              : { customInstructions: options.customInstructions }),
            ...(options?.replaceInstructions === undefined
              ? {}
              : { replaceInstructions: options.replaceInstructions }),
            ...(options?.label === undefined ? {} : { label: options.label }),
          });
          if (result.cancelled) {
            return { cancelled: true };
          }

          this.chatContainer.clear();
          this.renderInitialMessages();
          if (result.editorText && !this.editor.getText().trim()) {
            this.editor.setText(result.editorText);
          }
          this.showStatus("Navigated to selected point");
          void this.flushCompactionQueue({ willRetry: false });
          return { cancelled: false };
        },
        switchSession: async (sessionPath, options) => {
          return this.handleResumeSession(sessionPath, options);
        },
        changeDirectory: async (cwd, options) => {
          await this.runtimeHost.changeDirectory(cwd, {
            ...(options?.withSession === undefined ? {} : { withSession: options.withSession }),
            projectTrustContextFactory: (targetCwd) => this.createProjectTrustContext(targetCwd),
          });
        },
        reload: async () => {
          await this.handleReloadCommand();
        },
        materializeOptionalPackage: async (receipt) => {
          await this.session.materializeOptionalPackage(receipt);
        },
      },
      shutdownHandler: () => {
        this.shutdownRequested = true;
        if (this.session.isIdle) {
          void this.shutdown();
        }
      },
      onError: (error) => {
        this.showExtensionError(error.extensionPath, error.event, error.error, error.stack);
      },
    });
    this.defaultEditor.setSessionMode(this.session.sessionMode);

    setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
    this.setupAutocompleteProvider();

    const extensionRunner = this.session.extensionRunner;
    this.setupExtensionShortcuts(extensionRunner);
    this.showLoadedResources();
  }

  private applyRuntimeSettings(): void {
    configureHttpDispatcher(this.settingsManager.getHttpIdleTimeoutMs());
    this.footerDataProvider.setCwd(this.sessionManager.getCwd());
    this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
    this.setToolsExpanded(this.settingsManager.getToolOutputExpanded());
    this.setWorkingVisible(this.settingsManager.getShowWorkingStatus());
    this.outputPad = this.settingsManager.getOutputPad();
    this.ui.setShowHardwareCursor(this.settingsManager.getShowHardwareCursor());
    const clearOnShrink = this.settingsManager.getClearOnShrink();
    this.ui.setClearOnShrink(clearOnShrink);
    if (!clearOnShrink && !this.activeStatusIndicator) {
      this.statusContainer.clear();
    }
    const editorPaddingX = this.settingsManager.getEditorPaddingX();
    const autocompleteMaxVisible = this.settingsManager.getAutocompleteMaxVisible();
    const composerHistoryLimit = this.settingsManager.getComposerHistoryLimit();
    this.defaultEditor.setPaddingX(editorPaddingX);
    this.defaultEditor.setAutocompleteMaxVisible(autocompleteMaxVisible);
    this.defaultEditor.setHistoryLimit(composerHistoryLimit);
    this.defaultEditor.setPlaceholder(this.settingsManager.getComposerPlaceholder());
    this.defaultEditor.setQueueActive(this.session.isStreaming || this.session.isCompacting);
    this.updateGoalDisplay();
    if (this.editor !== this.defaultEditor) {
      this.editor.setPaddingX?.(editorPaddingX);
      this.editor.setAutocompleteMaxVisible?.(autocompleteMaxVisible);
      this.editor.setHistoryLimit?.(composerHistoryLimit);
    }
  }

  private async rebindCurrentSession(options: { renderBeforeBind?: boolean } = {}): Promise<void> {
    const session = this.session;

    if (options.renderBeforeBind) this.notificationCenter.clear();

    this.herdrReporter.bindSession(
      {
        sessionId: session.sessionManager.getSessionId(),
        ...(session.sessionFile === undefined ? {} : { sessionPath: session.sessionFile }),
      },
      !session.isIdle,
      this.herdrSessionBound ? undefined : "startup",
    );
    this.herdrSessionBound = true;

    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.applyRuntimeSettings();

    if (options.renderBeforeBind) {
      this.renderCurrentSessionState();
      this.subscribeToAgent();
    }

    await this.bindCurrentSessionExtensions();

    if (this.session !== session) {
      return;
    }

    if (!options.renderBeforeBind) {
      this.subscribeToAgent();
    }

    this.updateAvailableProviderCount();
    this.updateEditorBorderColor();
    this.updateTerminalTitle();
  }

  private updateGoalDisplay(): void {
    const goal = readActiveGoal(this.sessionManager.getEntries());
    this.defaultEditor.setGoal(goal);
    if (this.editor !== this.defaultEditor) this.editor.setGoal?.(goal);
  }

  private async handleFatalRuntimeError(prefix: string, error: unknown): Promise<never> {
    const message = error instanceof Error ? error.message : String(error);
    const summary = `${prefix}: ${message}`;
    this.runtimeHost.runtimeLog.recordError("fatal runtime", error, "error", summary);
    stopThemeWatcher();
    await this.finishPerformanceProfile();
    this.stop();
    process.stderr.write(`sypi: ${summary}\n`);
    process.exit(1);
  }

  private async startPerformanceProfile(): Promise<void> {
    if (!isRuntimeProfileEnabled()) return;
    try {
      await this.profiler.start();
    } catch (error: unknown) {
      this.runtimeHost.runtimeLog.recordError(
        "performance",
        error,
        "warning",
        "profile failed to start",
      );
    }
  }

  private async finishPerformanceProfile(): Promise<void> {
    if (!this.profiler.active) return;
    try {
      const result = await this.profiler.stop();
      this.runtimeHost.runtimeLog.record({
        level: "info",
        source: "performance",
        message: "report saved",
        detail: result.report.reportPath,
      });
    } catch (error: unknown) {
      this.runtimeHost.runtimeLog.recordError("performance", error, "warning", "report failed");
    }
  }

  private renderCurrentSessionState(): void {
    this.loadedResourcesContainer.clear();
    this.chatContainer.clear();
    this.pendingMessagesContainer.clear();
    this.compactionQueuedMessages = [];
    this.streamingRenderGate.clear();
    this.streamingComponent = undefined;
    this.streamingMessage = undefined;
    this.pendingTools.clear();
    this.renderInitialMessages();
  }

  // Full slate wipe: the fresh session gets exactly ONE brand surface. The
  // home surface, streamed rows, and pending messages of the old session
  // all go — otherwise the gem would duplicate and land mid-content
  // instead of centered on the wiped surface.
  private resetSessionSlate(): void {
    this.loadedResourcesContainer.clear();
    this.pendingMessagesContainer.clear();
    this.chatContainer.clear();
    this.compactionQueuedMessages = [];
    this.streamingRenderGate.clear();
    this.streamingComponent = undefined;
    this.streamingMessage = undefined;
    this.pendingTools.clear();
    this.chatContainer.addChild(
      new NewSessionComponent(pickSessionHint(this.sessionManager.getSessionId())),
    );
    this.ui.requestRender();
  }

  /**
   * Set up keyboard shortcuts registered by extensions.
   */
  private setupExtensionShortcuts(extensionRunner: ExtensionRunner): void {
    const shortcuts = extensionRunner.getShortcuts(this.keybindings.getEffectiveConfig());
    if (shortcuts.size === 0) return;

    // Create a context for shortcut handlers
    const createContext = (): ExtensionContext => extensionRunner.createContext();

    // Set up the extension shortcut handler on the default editor
    this.defaultEditor.onExtensionShortcut = (data: string) => {
      for (const [shortcutStr, shortcut] of shortcuts) {
        // Cast to KeyId - extension shortcuts use the same format
        if (matchesKey(data, shortcutStr as KeyId)) {
          // Run handler async, don't block input
          Promise.resolve(shortcut.handler(createContext())).catch((err) => {
            this.showError(
              `Shortcut handler error: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
          return true;
        }
      }
      return false;
    };
  }

  /**
   * Set extension status text in the footer.
   */
  private setExtensionStatus(key: string, text: string | undefined): void {
    this.footerDataProvider.setExtensionStatus(key, text);
    this.ui.requestRender();
  }

  private showStatusIndicator(indicator: StatusIndicator): void {
    this.activeStatusIndicator?.dispose();
    this.activeStatusIndicator = indicator;
    this.statusContainer.clear();
    this.statusContainer.addChild(indicator);
  }

  private clearStatusIndicator(kind?: StatusIndicator["kind"]): void {
    if (kind && this.activeStatusIndicator?.kind !== kind) {
      return;
    }
    const hadActiveStatusIndicator = this.activeStatusIndicator !== undefined;
    this.activeStatusIndicator?.dispose();
    this.activeStatusIndicator = undefined;
    this.statusContainer.clear();
    if (hadActiveStatusIndicator && this.ui.getClearOnShrink()) {
      this.statusContainer.addChild(this.idleStatus);
    }
  }

  setWorkingVisible(visible: boolean): void {
    this.workingVisible = visible;
    if (!visible) {
      this.clearStatusIndicator("working");
      this.ui.requestRender();
      return;
    }
    if (this.session.isStreaming && this.activeStatusIndicator?.kind !== "working") {
      this.showStatusIndicator(
        new WorkingStatusIndicator(
          this.ui,
          this.workingMessage ?? this.defaultWorkingMessage,
          this.workingIndicatorOptions,
          this.motion,
        ),
      );
    }
    this.ui.requestRender();
  }

  private setWorkingIndicator(options?: WorkingIndicatorOptions): void {
    this.workingIndicatorOptions = options;
    if (this.activeStatusIndicator?.kind === "working") {
      this.activeStatusIndicator.setIndicator(options);
    }
    this.ui.requestRender();
  }

  private setHiddenThinkingLabel(label?: string): void {
    this.hiddenThinkingLabel = label ?? this.defaultHiddenThinkingLabel;
    for (const child of this.chatContainer.children) {
      if (child instanceof AssistantMessageComponent) {
        child.setHiddenThinkingLabel(this.hiddenThinkingLabel);
      }
    }
    if (this.streamingComponent) {
      this.streamingComponent.setHiddenThinkingLabel(this.hiddenThinkingLabel);
    }
    this.ui.requestRender();
  }

  /**
   * Set an extension widget (string array or custom component).
   */
  private setExtensionWidget(
    key: string,
    content: string[] | ((tui: TUI, thm: Theme) => Component & { dispose?(): void }) | undefined,
    options?: ExtensionWidgetOptions,
  ): void {
    const placement = options?.placement ?? "aboveEditor";
    const removeExisting = (map: Map<string, Component & { dispose?(): void }>) => {
      const existing = map.get(key);
      if (existing?.dispose) existing.dispose();
      map.delete(key);
    };

    removeExisting(this.extensionWidgetsAbove);
    removeExisting(this.extensionWidgetsBelow);

    if (content === undefined) {
      this.renderWidgets();
      return;
    }

    let component: Component & { dispose?(): void };

    if (Array.isArray(content)) {
      // Wrap string array in a Container with Text components
      const container = new Container();
      for (const line of content.slice(0, InteractiveMode.MAX_WIDGET_LINES)) {
        container.addChild(new Text(line, 1, 0));
      }
      if (content.length > InteractiveMode.MAX_WIDGET_LINES) {
        container.addChild(new Text(theme.fg("muted", "... (widget truncated)"), 1, 0));
      }
      component = container;
    } else {
      // Factory function - create component
      component = content(this.ui, theme);
    }

    const targetMap =
      placement === "belowEditor" ? this.extensionWidgetsBelow : this.extensionWidgetsAbove;
    targetMap.set(key, component);
    this.renderWidgets();
  }

  private clearExtensionWidgets(): void {
    for (const widget of this.extensionWidgetsAbove.values()) {
      widget.dispose?.();
    }
    for (const widget of this.extensionWidgetsBelow.values()) {
      widget.dispose?.();
    }
    this.extensionWidgetsAbove.clear();
    this.extensionWidgetsBelow.clear();
    this.renderWidgets();
  }

  private resetExtensionUI(): void {
    this.cancelCustomSurfaceMounts();
    if (this.extensionDialogs !== undefined) {
      this.extensionDialogs.reset();
    } else {
      this.clearExtensionTerminalInputListeners();
    }
    this.clearExtensionFooter();
    this.setExtensionHeader(undefined);
    this.clearExtensionWidgets();
    this.footerDataProvider.clearExtensionStatuses();
    this.autocompleteProviderWrappers = [];
    this.setCustomEditorComponent(undefined);
    this.setupAutocompleteProvider();
    delete this.defaultEditor.onExtensionShortcut;
    this.updateTerminalTitle();
    this.workingMessage = undefined;
    if (this.runtimeHost === undefined) {
      this.workingVisible = true;
    } else {
      this.setWorkingVisible(this.settingsManager.getShowWorkingStatus());
    }
    this.setWorkingIndicator();
    if (this.activeStatusIndicator?.kind === "working") {
      this.activeStatusIndicator.setMessage(
        `${this.defaultWorkingMessage} (${keyText("app.interrupt")} to interrupt)`,
      );
    }
    this.setHiddenThinkingLabel();
  }

  // Maximum total widget lines to prevent viewport overflow
  private static readonly MAX_WIDGET_LINES = 10;

  /**
   * Render all extension widgets to the widget container.
   */
  private renderWidgets(): void {
    if (!this.widgetContainerAbove || !this.widgetContainerBelow) return;
    this.renderWidgetContainer(this.widgetContainerAbove, this.extensionWidgetsAbove, true, true);
    this.renderWidgetContainer(this.widgetContainerBelow, this.extensionWidgetsBelow, false, false);
    this.ui.requestRender();
  }

  private renderWidgetContainer(
    container: Container,
    widgets: Map<string, Component & { dispose?(): void }>,
    spacerWhenEmpty: boolean,
    leadingSpacer: boolean,
  ): void {
    container.clear();

    if (widgets.size === 0) {
      if (spacerWhenEmpty) {
        container.addChild(new Spacer(1));
      }
      return;
    }

    if (leadingSpacer) {
      container.addChild(new Spacer(1));
    }
    for (const component of widgets.values()) {
      container.addChild(component);
    }
  }

  /**
   * Mount a footer component at the UI root, or clear it. The HUD statusline
   * installs itself through this path like any other footer, and it claims the
   * row first every session, so clearing restores it rather than leaving the
   * user without a statusline — see {@link FooterSlot}.
   */
  private setExtensionFooter(
    factory:
      | ((
          tui: TUI,
          thm: Theme,
          footerData: ReadonlyFooterDataProvider,
        ) => Component & { dispose?(): void })
      | undefined,
  ): void {
    this.footerSlot.set(
      factory === undefined ? undefined : () => factory(this.ui, theme, this.footerDataProvider),
    );
  }

  /**
   * Empty the footer row outright, fallback included: the extension set is
   * being torn down, and the statusline re-registers on the next session_start
   * to become the new fallback.
   */
  private clearExtensionFooter(): void {
    this.footerSlot.reset();
  }

  /**
   * Set a custom header component, or restore the built-in header.
   */
  private setExtensionHeader(
    factory: ((tui: TUI, thm: Theme) => Component & { dispose?(): void }) | undefined,
  ): void {
    // Header may not be initialized yet if called during early initialization
    if (!this.builtInHeader) {
      return;
    }

    // Dispose existing custom header
    if (this.customHeader?.dispose) {
      this.customHeader.dispose();
    }

    // Find the index of the current header in the header container
    const currentHeader = this.customHeader || this.builtInHeader;
    const index = this.headerContainer.children.indexOf(currentHeader);

    if (factory) {
      // Create and add custom header
      this.customHeader = factory(this.ui, theme);
      if (isExpandable(this.customHeader)) {
        this.customHeader.setExpanded(this.toolOutputExpanded);
      }
      if (index !== -1) {
        this.headerContainer.children[index] = this.customHeader;
      } else {
        // If not found (e.g. builtInHeader was never added), add at the top
        this.headerContainer.children.unshift(this.customHeader);
      }
    } else {
      // Restore built-in header
      this.customHeader = undefined;
      if (isExpandable(this.builtInHeader)) {
        this.builtInHeader.setExpanded(this.toolOutputExpanded);
      }
      if (index !== -1) {
        this.headerContainer.children[index] = this.builtInHeader;
      }
    }

    this.ui.requestRender();
  }

  private addExtensionTerminalInputListener(
    handler: (data: string) => { consume?: boolean; data?: string } | undefined,
  ): () => void {
    return this.extensionDialogs.addTerminalInputListener(handler);
  }

  private clearExtensionTerminalInputListeners(): void {
    this.extensionDialogs.clearTerminalInputListeners();
  }

  /**
   * Create the ExtensionUIContext for extensions.
   */
  private createProjectTrustContext(cwd: string): ProjectTrustContext {
    const ui = this.createExtensionUIContext();
    return {
      cwd,
      mode: "tui",
      hasUI: true,
      ui: {
        select: (title, options, opts) => ui.select(title, options, opts),
        confirm: (title, message, opts) => ui.confirm(title, message, opts),
        input: (title, placeholder, opts) => ui.input(title, placeholder, opts),
        notify: (message, type) => ui.notify(message, type),
      },
    };
  }

  private profileOptions(): EffectiveProfileOptions {
    return {
      cwd: this.runtimeHost.services.cwd,
      agentDir: this.runtimeHost.services.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    };
  }

  private withUserAttention<T>(message: string, operation: () => Promise<T>): Promise<T> {
    if (this.session.isIdle) return operation();
    return this.userAttention.during(message, operation);
  }

  private createExtensionUIContext(): ExtensionUIContext {
    const readUsageSnapshot = createRuntimeUsageSnapshotReader({
      agentDir: this.runtimeHost.services.agentDir,
      modelRuntime: this.runtimeHost.services.modelRuntime,
      profile: this.profileOptions(),
    });
    const boardHost: OverlayHost = {
      custom: <T>(
        factory: OverlayFactory<T>,
        options?: OverlayHostOptions & { overlay?: boolean },
      ) =>
        this.withUserAttention("sypi: waiting for input", () =>
          this.showExtensionCustom<T>(factory, options),
        ),
    };
    return {
      select: (title, options, opts) =>
        this.withUserAttention("sypi: waiting for selection", () =>
          this.showExtensionSelector(title, options, opts),
        ),
      confirm: (title, message, opts) =>
        this.withUserAttention("sypi: waiting for confirmation", () =>
          this.showExtensionConfirm(title, message, opts),
        ),
      input: (title, placeholder, opts) =>
        this.withUserAttention("sypi: waiting for input", () =>
          this.showExtensionInput(title, placeholder, opts),
        ),
      notify: (message, type) => this.showExtensionNotify(message, type),
      onTerminalInput: (handler) => this.addExtensionTerminalInputListener(handler),
      setStatus: (key, text) => this.setExtensionStatus(key, text),
      setWorkingMessage: (message) => {
        this.workingMessage = message;
        if (this.activeStatusIndicator?.kind === "working") {
          this.activeStatusIndicator.setMessage(message ?? this.defaultWorkingMessage);
        }
      },
      setWorkingVisible: (visible) => this.setWorkingVisible(visible),
      setWorkingIndicator: (options) => this.setWorkingIndicator(options),
      setHiddenThinkingLabel: (label) => this.setHiddenThinkingLabel(label),
      setWidget: (key, content, options) => this.setExtensionWidget(key, content, options),
      setFooter: (factory) => this.setExtensionFooter(factory),
      setHeader: (factory) => this.setExtensionHeader(factory),
      setTitle: (title) => this.ui.terminal.setTitle(title),
      custom: (factory, options) =>
        this.withUserAttention("sypi: waiting for input", () =>
          this.showExtensionCustom(factory, options),
        ),
      runBoard: (options) =>
        runBoard({
          ...options,
          runtime: { hasUI: true, mode: "tui" },
          host: boardHost,
        }),
      readUsageSnapshot,
      pasteToEditor: (text) => this.editor.handleInput(`\x1b[200~${text}\x1b[201~`),
      setEditorText: (text) => this.editor.setText(text),
      getEditorText: () => this.editor.getExpandedText?.() ?? this.editor.getText(),
      editor: (title, prefill) =>
        this.withUserAttention("sypi: waiting for editor", () =>
          this.showExtensionEditor(title, prefill),
        ),
      addAutocompleteProvider: (factory) => {
        this.autocompleteProviderWrappers.push(factory);
        this.setupAutocompleteProvider();
      },
      setEditorComponent: (factory) => this.setCustomEditorComponent(factory),
      getEditorComponent: () => this.editorComponentFactory,
      get theme() {
        return theme;
      },
      getAllThemes: () => getAvailableThemesWithPaths(),
      getTheme: (name) => getThemeByName(name),
      setTheme: (themeOrName) => {
        if (themeOrName instanceof Theme) {
          return this.themeController.setThemeInstance(themeOrName);
        }
        const result = this.themeController.setThemeName(themeOrName);
        if (result.success) {
          if (this.settingsManager.getTheme() !== themeOrName) {
            this.settingsManager.setTheme(themeOrName);
          }
        }
        return result;
      },
      getToolsExpanded: () => this.toolOutputExpanded,
      setToolsExpanded: (expanded) => this.setToolsExpanded(expanded),
    };
  }

  private showExtensionSelector(
    title: string,
    options: string[],
    opts?: ExtensionUIDialogOptions,
  ): Promise<string | undefined> {
    return this.extensionDialogs.showSelector(title, options, opts);
  }

  private async showExtensionConfirm(
    title: string,
    message: string,
    opts?: ExtensionUIDialogOptions,
  ): Promise<boolean> {
    return this.extensionDialogs.showConfirm(title, message, opts);
  }

  private async promptForMissingSessionCwd(
    error: MissingSessionCwdError,
  ): Promise<string | undefined> {
    const confirmed = await this.showExtensionConfirm(
      "Session cwd not found",
      formatMissingSessionCwdPrompt(error.issue),
    );
    return confirmed ? error.issue.fallbackCwd : undefined;
  }

  private showExtensionInput(
    title: string,
    placeholder?: string,
    opts?: ExtensionUIDialogOptions,
  ): Promise<string | undefined> {
    return this.extensionDialogs.showInput(title, placeholder, opts);
  }

  private showExtensionEditor(title: string, prefill?: string): Promise<string | undefined> {
    return this.extensionDialogs.showEditor(title, prefill);
  }

  /**
   * Set a custom editor component from an extension.
   * Pass undefined to restore the default editor.
   */
  private setCustomEditorComponent(factory: EditorFactory | undefined): void {
    const previousEditor = this.editor;
    const draft = this.captureEditorDraft(previousEditor);
    let nextEditor: EditorComponent;

    try {
      if (factory) {
        nextEditor = factory(this.ui, getEditorTheme(), this.keybindings);
        this.configureReplacementEditor(nextEditor, draft);
      } else {
        this.restoreEditorDraft(this.defaultEditor, draft);
        nextEditor = this.defaultEditor;
      }
    } catch (error) {
      this.showWarning(
        error instanceof Error ? error.message : "composer: editor replacement failed",
      );
      return;
    }

    this.editorComponentFactory = factory;
    this.editor = nextEditor;
    this.editorContainer.clear();
    this.editorContainer.addChild(nextEditor as Component);
    this.ui.setFocus(nextEditor as Component);
    // A replacement restores only the draft text; re-surface an open slash
    // palette so the swap never drops it silently mid-interaction.
    if (
      previousEditor.isShowingAutocomplete?.() === true &&
      typeof nextEditor.retriggerAutocomplete === "function"
    ) {
      nextEditor.retriggerAutocomplete();
    }
    if (previousEditor !== nextEditor) previousEditor.dispose?.();
    this.ui.requestRender();
  }

  private captureEditorDraft(editor: EditorComponent): EditorDraftSnapshot {
    const snapshot = editor.captureDraftSnapshot?.();
    if (snapshot !== undefined) return snapshot;
    const text = editor.getText();
    return Object.freeze({
      text,
      expandedText: editor.getExpandedText?.() ?? text,
      cursor: Object.freeze({ line: 0, col: text.length }),
      pasteReferences: Object.freeze([]),
    });
  }

  private restoreEditorDraft(editor: EditorComponent, snapshot: EditorDraftSnapshot): void {
    const onChange = editor.onChange;
    delete editor.onChange;
    try {
      if (editor.restoreDraftSnapshot) {
        editor.restoreDraftSnapshot(snapshot);
      } else {
        editor.setText(snapshot.expandedText);
      }
    } finally {
      if (onChange === undefined) delete editor.onChange;
      else editor.onChange = onChange;
    }
  }

  private configureReplacementEditor(editor: EditorComponent, draft: EditorDraftSnapshot): void {
    this.restoreEditorDraft(editor, draft);
    const onSubmit = this.defaultEditor.onSubmit;
    if (onSubmit === undefined) delete editor.onSubmit;
    else editor.onSubmit = onSubmit;
    const onChange = this.defaultEditor.onChange;
    if (onChange === undefined) delete editor.onChange;
    else editor.onChange = onChange;
    if (editor.borderColor !== undefined) editor.borderColor = this.defaultEditor.borderColor;
    editor.setGoal?.(readActiveGoal(this.sessionManager.getEntries()));
    editor.setPaddingX?.(this.defaultEditor.getPaddingX());
    editor.setAutocompleteMaxVisible?.(this.defaultEditor.getAutocompleteMaxVisible());
    editor.setHistoryLimit?.(this.defaultEditor.getHistoryLimit());
    if (this.autocompleteProvider) editor.setAutocompleteProvider?.(this.autocompleteProvider);

    const customEditor = editor as unknown as Record<string, unknown>;
    if (!("actionHandlers" in customEditor) || !(customEditor["actionHandlers"] instanceof Map))
      return;
    if (!customEditor["onEscape"]) customEditor["onEscape"] = () => this.defaultEditor.onEscape?.();
    if (!customEditor["onCtrlD"]) customEditor["onCtrlD"] = () => this.defaultEditor.onCtrlD?.();
    if (!customEditor["onPasteImage"])
      customEditor["onPasteImage"] = () => this.defaultEditor.onPasteImage?.();
    if (!customEditor["onExtensionShortcut"]) {
      customEditor["onExtensionShortcut"] = (data: string) =>
        this.defaultEditor.onExtensionShortcut?.(data);
    }
    for (const [action, handler] of this.defaultEditor.actionHandlers) {
      (customEditor["actionHandlers"] as Map<string, () => void>).set(action, handler);
    }
  }

  /**
   * Show a notification for extensions.
   */
  private showExtensionNotify(message: string, type?: "info" | "warning" | "error"): void {
    this.publishNotice(type ?? "info", "extension", message);
  }

  private cancelCustomSurfaceMounts(): void {
    cancelInteractiveCustomSurfaces(this as unknown as InteractiveCustomSurfaceHost);
  }

  /** Show a custom component with keyboard focus. Overlay mode renders on top of existing content. */
  private showExtensionCustom<T>(
    factory: InteractiveCustomSurfaceFactory<T>,
    options?: InteractiveCustomSurfaceOptions,
  ): Promise<T> {
    return showInteractiveCustomSurface(
      this as unknown as InteractiveCustomSurfaceHost,
      factory,
      options,
    );
  }

  /**
   * Show an extension error in the UI.
   */
  private showExtensionError(
    extensionPath: string,
    event: string,
    error: string,
    stack?: string,
  ): void {
    const detail = stack === undefined ? extensionPath : `${extensionPath}\n${stack}`;
    this.publishNotice("error", `extension:${event}`, `extension: ${error}`, detail);
  }

  private setupKeyHandlers(): void {
    // Set up handlers on defaultEditor - they use this.editor for text access
    // so they work correctly regardless of which editor is active
    this.defaultEditor.onEscape = () => {
      if (this.session.isStreaming) {
        this.restoreQueuedMessagesToEditor({ abort: true });
      } else if (this.session.isBashRunning) {
        this.session.abortBash();
      } else if (this.isBashMode) {
        this.editor.setText("");
        this.isBashMode = false;
        this.updateEditorBorderColor();
      }
    };

    // Register app action handlers
    this.defaultEditor.onAction("app.clear", () => this.handleCtrlC());
    this.defaultEditor.onCtrlD = () => this.handleCtrlD();
    this.defaultEditor.onAction("app.suspend", () => this.handleCtrlZ());
    this.defaultEditor.onAction("app.thinking.cycle", () => this.cycleThinkingLevel());
    this.defaultEditor.onAction("app.planMode", () => this.cycleSessionMode());
    this.defaultEditor.onAction("app.model.cycleForward", () => void this.cycleModel("forward"));
    this.defaultEditor.onAction("app.model.cycleBackward", () => void this.cycleModel("backward"));

    // Global debug handler on TUI (works regardless of focus)
    this.ui.onDebug = () => this.commandHandlers.handleDebugCommand();
    this.defaultEditor.onAction("app.model.select", () => this.showModelSelector());
    this.defaultEditor.onAction("app.thinking.toggle", () => this.toggleThinkingBlockVisibility());
    this.defaultEditor.onAction("app.composer.help", () => this.showComposerHelp());
    this.defaultEditor.onAction("app.composer.controls", () => this.showQuickControls());
    this.defaultEditor.onAction("app.history.search", () => this.showHistorySearch());
    this.defaultEditor.onAction("app.editor.external", () => void this.handleOpenExternalEditor());
    this.defaultEditor.onAction(
      "app.message.copy",
      () => void this.commandHandlers.handleCopyCommand(),
    );
    this.defaultEditor.onAction("app.message.followUp", () => void this.handleFollowUp());
    this.defaultEditor.onAction("app.message.dequeue", () => this.handleDequeue());
    this.defaultEditor.onAction("app.message.discardQueued", () => this.handleDiscardQueued());
    this.defaultEditor.onAction(
      "app.session.new",
      () => void this.commandHandlers.handleClearCommand(),
    );
    this.defaultEditor.onAction("app.session.tree", () => this.showHistoryAction("tree"));
    this.defaultEditor.onAction("app.session.fork", () => this.showHistoryAction("fork"));
    this.defaultEditor.onAction("app.session.resume", () => this.showSessionSelector());

    this.defaultEditor.onChange = (text: string) => {
      const wasBashMode = this.isBashMode;
      this.isBashMode = text.trimStart().startsWith("!");
      if (wasBashMode !== this.isBashMode) {
        this.updateEditorBorderColor();
      }
    };

    // Handle clipboard paste (triggered on Ctrl+V). Images are attached by path;
    // otherwise, paste plain text from the system clipboard.
    this.defaultEditor.onPasteImage = () => {
      void this.handleClipboardPaste();
    };
  }

  private async handleClipboardPaste(): Promise<void> {
    try {
      const image = await readClipboardImage();
      if (image) {
        const tmpDir = os.tmpdir();
        const ext = extensionForImageMimeType(image.mimeType) ?? "png";
        const fileName = `sypi-clipboard-${crypto.randomUUID()}.${ext}`;
        const filePath = path.join(tmpDir, fileName);
        fs.writeFileSync(filePath, Buffer.from(image.bytes));

        this.editor.insertTextAtCursor?.(filePath);
        this.ui.requestRender();
        return;
      }

      const text = await readClipboardText();
      if (text) {
        this.editor.insertTextAtCursor?.(text);
        this.ui.requestRender();
      }
    } catch {
      // Silently ignore clipboard errors (may not have permission, etc.)
    }
  }

  private setupEditorSubmitHandler(): void {
    this.defaultEditor.onSubmit = (text): void => {
      void this.routeEditorSubmit(text).catch((error: unknown) =>
        this.showError(error instanceof Error ? error.message : String(error)),
      );
    };
  }

  private routeEditorSubmit(text: string): Promise<void> {
    return routeInteractiveSubmit(
      {
        editor: this.editor,
        commandHandlers: this.commandHandlers,
        isBashRunning: () => this.session.isBashRunning,
        isCompacting: () => this.session.isCompacting,
        isExtensionCommand: (input) => this.isExtensionCommand(input),
        isStreaming: () => this.session.isStreaming,
        confirmPromptCacheIdle: () => this.confirmPromptCacheIdle(),
        pinFileMentions: (input) =>
          pinFileMentions(
            input,
            () => this.sessionManager.getCwd(),
            (message) => this.showError(message),
            () => this.composerContextResolver(),
          ),
        queueCompactionMessage: (prompt, originalText, mode) =>
          this.queueCompactionMessage(prompt, originalText, mode),
        queueInput: (prompt) => {
          if (this.onInputCallback) {
            this.onInputCallback(prompt);
          } else {
            this.pendingUserInputs.push(prompt);
          }
        },
        requestRender: () => this.ui.requestRender(),
        sendPrompt: (input, options) => this.session.prompt(input, options),
        setBashMode: (value) => {
          this.isBashMode = value;
        },
        showOAuthSelector: () => {
          void this.loginFlow.showOAuthSelector("logout");
        },
        flushPendingBashComponents: () => this.flushPendingBashComponents(),
        handleLoginCommand: (providerRef) => this.loginFlow.handleLoginCommand(providerRef),
        handleModelCommand: (searchTerm) => this.handleModelCommand(searchTerm),
        handleProfileCommand: (profileName) => this.handleProfileCommand(profileName),
        handleReloadCommand: () => this.handleReloadCommand(),
        handleThemeCommand: (themeName) => this.handleThemeCommand(themeName),
        handleLocalUsageCommand: () => this.handleLocalUsageCommand(),
        handleProviderUsageCommand: (providerRef) => this.handleProviderUsageCommand(providerRef),
        hasExtensionCommand: (name) => this.session.extensionRunner.getCommand(name) !== undefined,
        recordBuiltinCommand: (name) =>
          this.options.telemetry?.record({ kind: "command", name, count: 1 }),
        showPresentationProfileSelector: () => this.showPresentationProfileSelector(),
        showSessionSelector: () => this.showSessionSelector(),
        showSettingsSelector: (initialSection) => this.showSettingsSelector(initialSection),
        showStatus: (message) => this.showStatus(message),
        showTrustSelector: () => this.showTrustSelector(),
        showUserMessageSelector: () => this.showUserMessageSelector(),
        showTreeSelector: () => this.showTreeSelector(),
        showWarning: (message) => this.showWarning(message),
        shutdown: () => this.shutdown(),
        updateEditorBorderColor: () => this.updateEditorBorderColor(),
        updatePendingMessagesDisplay: () => this.updatePendingMessagesDisplay(),
      },
      text,
    );
  }

  private subscribeToAgent(): void {
    this.unsubscribe = this.session.subscribe((event) => {
      this.enqueueAgentEvent(event);
    });
  }

  private enqueueAgentEvent(event: AgentSessionEvent): void {
    this.agentEventQueue = this.agentEventQueue
      .then(() => this.handleEvent(event))
      .catch((error: unknown) => {
        this.uncaughtCrash(
          error instanceof Error ? error : new Error(String(error), { cause: error }),
        );
      });
  }

  private findToolCallPresentation(
    callId: string,
  ): { readonly key: string; readonly value: ToolCallPresentation } | undefined {
    for (const [key, value] of this.toolCallPresentations) {
      if (matchesToolCallPresentation(value, { callId })) return { key, value };
    }
    return undefined;
  }

  /** Claim the one visual owner for a call before creating its component. */
  private claimToolCallPresentation(
    callId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): boolean {
    const ownerId = `tool-execution:${callId}`;
    const existing = this.findToolCallPresentation(callId);
    if (existing !== undefined) {
      if (existing.value.phase === "completed" || existing.value.phase === "error") return false;
      return claimToolCallOwner(existing.value, ownerId).shouldRender;
    }

    this.toolCallPresentations.set(
      callId,
      createToolCallPresentation({
        presentationId: `tool:${callId}`,
        callId,
        toolName,
        ownerId,
        arguments: args,
      }),
    );
    return true;
  }

  private updateToolCallPresentation(
    callId: string,
    update: ToolCallPresentationUpdate<unknown>,
  ): void {
    const existing = this.findToolCallPresentation(callId);
    if (existing === undefined) return;
    const next = updateToolCallPresentation(existing.value, update);
    if (next !== existing.value) this.toolCallPresentations.set(existing.key, next);
  }

  private async handleEvent(event: AgentSessionEvent): Promise<void> {
    if (!this.isInitialized) {
      await this.init();
    }

    switch (event.type) {
      case "agent_start":
        this.herdrReporter.setAgentActive(true);
        this.defaultEditor.setQueueActive?.(true);
        this.pendingTools.clear();
        this.pendingToolFollowups.clear();
        this.toolCallPresentations.clear();
        if (this.settingsManager.getShowTerminalProgress()) {
          this.ui.terminal.setProgress(true);
        }
        // Restore main escape handler if retry handler is still active
        // (retry success event fires later, but we need main handler now)
        if (this.retryEscapeHandler) {
          this.defaultEditor.onEscape = this.retryEscapeHandler;
          this.retryEscapeHandler = undefined;
        }
        if (this.workingVisible) {
          this.showStatusIndicator(
            new WorkingStatusIndicator(
              this.ui,
              this.workingMessage ?? this.defaultWorkingMessage,
              this.workingIndicatorOptions,
              this.motion,
            ),
          );
        } else {
          this.clearStatusIndicator();
        }
        this.ui.requestRender();
        break;

      case "queue_update":
        this.updatePendingMessagesDisplay();
        this.ui.requestRender();
        break;

      case "prompt_cache_audit": {
        const { summary } = event;
        if (event.notify) {
          this.showWarning(formatPromptCacheAuditWarning(summary));
        }
        this.ui.requestRender();
        break;
      }

      case "entry_appended":
        if (event.entry.type === "custom") {
          this.addCustomEntryToChat(event.entry);
          this.updateGoalDisplay();
          this.ui.requestRender();
        }
        break;

      case "session_info_changed":
        this.updateTerminalTitle();
        this.ui.requestRender();
        break;

      case "thinking_level_changed":
        this.updateEditorBorderColor();
        break;

      case "message_start":
        if (event.message.role === "custom") {
          this.addMessageToChat(event.message);
          this.ui.requestRender();
        } else if (event.message.role === "user") {
          this.addMessageToChat(event.message);
          this.updatePendingMessagesDisplay();
          this.ui.requestRender();
        } else if (event.message.role === "assistant") {
          this.streamingRenderGate.clear();
          this.streamingComponent = new AssistantMessageComponent(
            undefined,
            this.hideThinkingBlock,
            this.getMarkdownThemeWithSettings(),
            this.hiddenThinkingLabel,
            this.outputPad,
          );
          this.streamingComponent.setStreaming(true);
          this.streamingMessage = event.message;
          appendTranscriptLive(this.chatContainer, this.streamingComponent);
          this.streamingRenderGate.flush(
            splitAssistantToolTimeline(this.streamingMessage).beforeTools,
          );
          this.ui.requestRender();
        }
        break;

      case "message_update":
        if (this.streamingComponent && event.message.role === "assistant") {
          this.streamingMessage = event.message;
          const timeline = splitAssistantToolTimeline(this.streamingMessage);
          this.streamingRenderGate.enqueue(timeline.beforeTools);

          for (const content of this.streamingMessage.content) {
            if (content.type === "toolCall") {
              const followup = timeline.afterToolCalls.get(content.id);
              if (followup !== undefined) this.pendingToolFollowups.set(content.id, followup);
              if (!this.pendingTools.has(content.id)) {
                if (!this.claimToolCallPresentation(content.id, content.name, content.arguments)) {
                  continue;
                }
                const component = new ToolExecutionComponent(
                  content.name,
                  content.id,
                  content.arguments,
                  {
                    showImages: this.settingsManager.getShowImages(),
                    imageWidthCells: this.settingsManager.getImageWidthCells(),
                  },
                  this.session.getToolDefinition(content.name),
                  this.ui,
                  this.sessionManager.getCwd(),
                );
                component.setExpanded(this.toolOutputExpanded);
                appendTranscriptLive(this.chatContainer, component);
                this.pendingTools.set(content.id, component);
              } else {
                const component = this.pendingTools.get(content.id);
                if (component) {
                  component.updateArgs(content.arguments);
                }
              }
              this.updateToolCallPresentation(content.id, {
                type: "arguments",
                arguments: content.arguments,
              });
            }
          }
          this.ui.requestRender();
        }
        break;

      case "message_end":
        if (event.message.role === "user") break;
        if (this.streamingComponent && event.message.role === "assistant") {
          this.streamingMessage = event.message;
          let errorMessage: string | undefined;
          if (this.streamingMessage.stopReason === "aborted") {
            const retryAttempt = this.session.retryAttempt;
            errorMessage =
              retryAttempt > 0
                ? `Aborted after ${retryAttempt} retry attempt${retryAttempt > 1 ? "s" : ""}`
                : "Operation aborted";
            this.streamingMessage.errorMessage = errorMessage;
          }
          const timeline = splitAssistantToolTimeline(this.streamingMessage);
          this.streamingComponent.setStreaming(false);
          this.streamingRenderGate.flush(timeline.beforeTools);
          const outcome: TranscriptOutcome =
            this.streamingMessage.stopReason === "aborted"
              ? "interrupted"
              : this.streamingMessage.stopReason === "error"
                ? "failed"
                : "complete";
          finalizeTranscript(this.chatContainer, this.streamingComponent, outcome);

          if (
            this.streamingMessage.stopReason === "aborted" ||
            this.streamingMessage.stopReason === "error"
          ) {
            if (!errorMessage) {
              errorMessage = this.streamingMessage.errorMessage || "Error";
            }
            for (const [toolCallId, component] of this.pendingTools.entries()) {
              component.updateResult({
                content: [{ type: "text", text: errorMessage }],
                isError: true,
              });
              this.updateToolCallPresentation(toolCallId, {
                type: "error",
                result: { content: [{ type: "text", text: errorMessage }] },
              });
            }
            this.pendingTools.clear();
            this.pendingToolFollowups.clear();
          } else {
            // Args are now complete - trigger diff computation for edit tools
            for (const [, component] of this.pendingTools.entries()) {
              component.setArgsComplete();
            }
            this.maybeShowCacheMissNotice(this.streamingMessage);
          }
          this.streamingComponent = undefined;
          this.streamingMessage = undefined;
        }
        this.ui.requestRender();
        break;

      case "bash_execution_update":
        // The bash execution callback handles TUI output rendering.
        break;

      case "tool_execution_start": {
        let component = this.pendingTools.get(event.toolCallId);
        if (!component) {
          if (!this.claimToolCallPresentation(event.toolCallId, event.toolName, event.args)) {
            break;
          }
          component = new ToolExecutionComponent(
            event.toolName,
            event.toolCallId,
            event.args,
            {
              showImages: this.settingsManager.getShowImages(),
              imageWidthCells: this.settingsManager.getImageWidthCells(),
            },
            this.session.getToolDefinition(event.toolName),
            this.ui,
            this.sessionManager.getCwd(),
          );
          component.setExpanded(this.toolOutputExpanded);
          appendTranscriptLive(this.chatContainer, component);
          this.pendingTools.set(event.toolCallId, component);
        }
        this.updateToolCallPresentation(event.toolCallId, {
          type: "execution-started",
          arguments: event.args,
        });
        component.markExecutionStarted();
        this.ui.requestRender();
        break;
      }

      case "tool_execution_update": {
        const component = this.pendingTools.get(event.toolCallId);
        if (component) {
          component.updateResult({ ...event.partialResult, isError: false }, true);
          this.updateToolCallPresentation(event.toolCallId, {
            type: "partial-result",
            result: event.partialResult,
          });
          this.ui.requestRender();
        }
        break;
      }

      case "tool_execution_end": {
        const component = this.pendingTools.get(event.toolCallId);
        if (component) {
          component.updateResult({ ...event.result, isError: event.isError });
          this.updateToolCallPresentation(event.toolCallId, {
            type: event.isError ? "error" : "completed",
            result: event.result,
          });
          completeTranscriptLateResult(
            this.chatContainer,
            component,
            event.isError ? "failed" : "complete",
          );
          const followup = this.pendingToolFollowups.get(event.toolCallId);
          if (followup !== undefined) {
            const followupComponent = new AssistantMessageComponent(
              followup,
              this.hideThinkingBlock,
              this.getMarkdownThemeWithSettings(),
              this.hiddenThinkingLabel,
              this.outputPad,
            );
            appendTranscriptAfter(this.chatContainer, component, followupComponent);
            this.pendingToolFollowups.delete(event.toolCallId);
          }
          this.pendingTools.delete(event.toolCallId);
          this.ui.requestRender();
        }
        break;
      }

      case "agent_end":
        this.pendingToolFollowups.clear();
        this.streamingRenderGate.clear();
        if (this.settingsManager.getShowTerminalProgress()) {
          this.ui.terminal.setProgress(false);
        }
        this.clearStatusIndicator("working");
        if (this.streamingComponent) {
          this.chatContainer.removeChild(this.streamingComponent);
          this.streamingComponent = undefined;
          this.streamingMessage = undefined;
        }
        interruptTranscriptLive(this.chatContainer);
        this.pendingTools.clear();

        this.ui.requestRender();
        break;

      case "agent_settled":
        this.herdrReporter.setAgentActive(false);
        this.defaultEditor.setQueueActive?.(false);
        await this.checkShutdownRequested();
        break;

      case "compaction_start": {
        this.herdrReporter.setAgentActive(true);
        this.defaultEditor.setQueueActive?.(true);
        if (this.settingsManager.getShowTerminalProgress()) {
          this.ui.terminal.setProgress(true);
        }
        // Keep editor active; submissions are queued during compaction.
        this.autoCompactionEscapeHandler = this.defaultEditor.onEscape;
        this.defaultEditor.onEscape = () => {
          this.session.abortCompaction();
        };
        this.showStatusIndicator(new CompactionStatusIndicator(this.ui, event.reason, this.motion));
        this.ui.requestRender();
        break;
      }

      case "compaction_promotion": {
        this.showStatus(
          `compaction: promoted ${event.previousModel.provider}/${event.previousModel.id} to ${event.model.provider}/${event.model.id}; context kept`,
        );
        break;
      }

      case "compaction_end": {
        this.defaultEditor.setQueueActive?.(this.session?.isStreaming ?? false);
        if (this.settingsManager.getShowTerminalProgress()) {
          this.ui.terminal.setProgress(false);
        }
        if (this.autoCompactionEscapeHandler) {
          this.defaultEditor.onEscape = this.autoCompactionEscapeHandler;
          this.autoCompactionEscapeHandler = undefined;
        }
        this.clearStatusIndicator("compaction");
        if (event.aborted) {
          if (event.reason === "manual") {
            this.showError("Compaction cancelled");
          } else {
            this.showStatus("Auto-compaction cancelled");
          }
        } else if (event.result) {
          // Keep rendered transcript intact; compaction only replaces model context.
          this.addMessageToChat(
            createCompactionSummaryMessage(
              event.result.summary,
              event.result.tokensBefore,
              new Date().toISOString(),
            ),
          );
          this.showStatus(
            "compaction: context replaced; previous prompt-cache prefix no longer applies",
          );
        } else if (event.errorMessage) {
          if (event.reason === "manual") {
            this.showError(event.errorMessage);
          } else {
            this.publishNotice("error", "compaction", event.errorMessage);
          }
        }
        void this.flushCompactionQueue({ willRetry: event.willRetry });
        this.herdrReporter.setAgentActive(!this.session.isIdle);
        this.ui.requestRender();
        // A shutdown requested during compaction is deferred until the session
        // is idle again; a compaction with no agent run around it settles here
        // and nowhere else.
        await this.checkShutdownRequested();
        break;
      }

      case "auto_retry_start": {
        // Set up escape to abort retry
        this.retryEscapeHandler = this.defaultEditor.onEscape;
        this.defaultEditor.onEscape = () => {
          this.session.abortRetry();
        };
        this.showStatusIndicator(
          new RetryStatusIndicator(
            this.ui,
            event.attempt,
            event.maxAttempts,
            event.delayMs,
            this.motion,
          ),
        );
        this.ui.requestRender();
        break;
      }

      case "auto_retry_end": {
        // Restore escape handler
        if (this.retryEscapeHandler) {
          this.defaultEditor.onEscape = this.retryEscapeHandler;
          this.retryEscapeHandler = undefined;
        }
        this.clearStatusIndicator("retry");
        // Show error only on final failure (success shows normal response)
        if (!event.success) {
          this.showError(
            `Retry failed after ${event.attempt} attempts: ${event.finalError || "Unknown error"}`,
          );
        }
        this.ui.requestRender();
        break;
      }

      case "summarization_retry_scheduled": {
        this.showError(event.errorMessage);
        this.showStatusIndicator(
          new RetryStatusIndicator(
            this.ui,
            event.attempt,
            event.maxAttempts,
            event.delayMs,
            this.motion,
          ),
        );
        this.ui.requestRender();
        break;
      }

      case "summarization_retry_attempt_start": {
        this.clearStatusIndicator("retry");
        if (event.source === "branchSummary") {
          this.showStatusIndicator(new BranchSummaryStatusIndicator(this.ui, this.motion));
        } else {
          this.showStatusIndicator(
            new CompactionStatusIndicator(this.ui, event.reason, this.motion),
          );
        }
        this.ui.requestRender();
        break;
      }

      case "summarization_retry_finished": {
        this.clearStatusIndicator("retry");
        this.ui.requestRender();
        break;
      }
    }
  }

  /** Extract text content from a user message */
  private getUserMessageText(message: Message): string {
    if (message.role !== "user") return "";
    const textBlocks =
      typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : message.content.filter((c: { type: string }) => c.type === "text");
    return textBlocks.map((c) => (c as { text: string }).text).join("");
  }

  private publishNotice(
    level: NotificationLevel,
    source: string,
    message: string,
    detail?: string,
  ): void {
    this.runtimeHost.runtimeLog.record({
      level,
      source,
      message,
      ...(detail === undefined ? {} : { detail }),
    });
    this.notificationCenter.publish(level, message);
  }

  private showStatus(message: string): void {
    this.publishNotice("info", "interactive", message);
  }

  private addCustomEntryToChat(entry: Extract<SessionEntry, { type: "custom" }>): void {
    const renderer = this.session.extensionRunner.getEntryRenderer(entry.customType);
    if (!renderer) {
      return;
    }
    const component = new CustomEntryComponent(entry, renderer);
    component.setExpanded(this.toolOutputExpanded);
    if (!component.hasContent()) {
      return;
    }

    appendTranscriptLateResult(this.chatContainer, this.streamingComponent, component);
  }

  private addMessageToChat(message: AgentMessage, options?: { populateHistory?: boolean }): void {
    switch (message.role) {
      case "bashExecution": {
        const component = new BashExecutionComponent(
          message.command,
          this.ui,
          message.excludeFromContext,
        );
        if (message.output) {
          component.appendOutput(message.output);
        }
        component.setComplete(
          message.exitCode,
          message.cancelled,
          message.truncated ? ({ truncated: true } as TruncationResult) : undefined,
          message.fullOutputPath,
        );
        this.chatContainer.addChild(component);
        break;
      }
      case "custom": {
        if (message.display) {
          const renderer = this.session.extensionRunner.getMessageRenderer(message.customType);
          const component = new CustomMessageComponent(
            message,
            renderer,
            this.getMarkdownThemeWithSettings(),
            this.outputPad,
          );
          component.setExpanded(this.toolOutputExpanded);
          this.chatContainer.addChild(component);
        }
        break;
      }
      case "compactionSummary": {
        this.chatContainer.addChild(new Spacer(1));
        const component = new CompactionSummaryMessageComponent(
          message,
          this.getMarkdownThemeWithSettings(),
        );
        component.setExpanded(this.toolOutputExpanded);
        this.chatContainer.addChild(component);
        break;
      }
      case "branchSummary": {
        this.chatContainer.addChild(new Spacer(1));
        const component = new BranchSummaryMessageComponent(
          message,
          this.getMarkdownThemeWithSettings(),
        );
        component.setExpanded(this.toolOutputExpanded);
        this.chatContainer.addChild(component);
        break;
      }
      case "user": {
        const textContent = this.getUserMessageText(message);
        if (textContent) {
          if (this.chatContainer.children.length > 0) {
            this.chatContainer.addChild(new Spacer(1));
          }
          const skillBlock = parseSkillBlock(textContent);
          if (skillBlock) {
            // Render skill block (collapsible)
            const component = new SkillInvocationMessageComponent(
              skillBlock,
              this.getMarkdownThemeWithSettings(),
            );
            component.setExpanded(this.toolOutputExpanded);
            this.chatContainer.addChild(component);
            // Render user message separately if present
            if (skillBlock.userMessage) {
              this.chatContainer.addChild(new Spacer(1));
              const userComponent = new UserMessageComponent(
                skillBlock.userMessage,
                this.getMarkdownThemeWithSettings(),
                this.outputPad,
              );
              this.chatContainer.addChild(userComponent);
            }
          } else {
            const userComponent = new UserMessageComponent(
              textContent,
              this.getMarkdownThemeWithSettings(),
              this.outputPad,
            );
            this.chatContainer.addChild(userComponent);
          }
          if (options?.populateHistory) {
            this.editor.addToHistory?.(textContent);
          }
        }
        break;
      }
      case "assistant": {
        const assistantComponent = new AssistantMessageComponent(
          message,
          this.hideThinkingBlock,
          this.getMarkdownThemeWithSettings(),
          this.hiddenThinkingLabel,
          this.outputPad,
        );
        this.chatContainer.addChild(assistantComponent);
        break;
      }
      case "toolResult": {
        // Tool results are rendered inline with tool calls, handled separately
        break;
      }
      default: {
        message satisfies never;
      }
    }
  }

  private renderSessionItems(
    items: readonly RenderSessionItem[],
    options: { updateChrome?: boolean; populateHistory?: boolean } = {},
  ): void {
    this.pendingTools.clear();
    this.pendingToolFollowups.clear();
    this.toolCallPresentations.clear();
    const renderedPendingTools = new Map<string, ToolExecutionComponent>();
    const pendingToolFollowups = new Map<string, AssistantMessage>();
    // Cache-miss notices are not persisted; re-derive them from the full entry
    // list and re-inject them after the assistant messages that paid for them.
    const cacheMisses = this.settingsManager.getShowCacheMissNotices()
      ? collectCacheMisses(this.sessionManager.getEntries(), this.session.modelRuntime)
      : new Map<AssistantMessage, CacheMiss>();

    if (options.updateChrome) {
      this.updateEditorBorderColor();
    }

    for (const item of items) {
      if (isCustomSessionEntry(item)) {
        this.addCustomEntryToChat(item);
        continue;
      }

      const message = item;
      // Assistant messages need special handling for tool calls
      if (message.role === "assistant") {
        const timeline = splitAssistantToolTimeline(message);
        this.addMessageToChat(timeline.beforeTools);
        // Render tool call components
        for (const content of message.content) {
          if (content.type === "toolCall") {
            if (!this.claimToolCallPresentation(content.id, content.name, content.arguments)) {
              continue;
            }
            const followup = timeline.afterToolCalls.get(content.id);
            if (followup !== undefined) pendingToolFollowups.set(content.id, followup);
            const component = new ToolExecutionComponent(
              content.name,
              content.id,
              content.arguments,
              {
                showImages: this.settingsManager.getShowImages(),
                imageWidthCells: this.settingsManager.getImageWidthCells(),
              },
              this.session.getToolDefinition(content.name),
              this.ui,
              this.sessionManager.getCwd(),
            );
            component.setExpanded(this.toolOutputExpanded);
            this.chatContainer.addChild(component);

            if (message.stopReason === "aborted" || message.stopReason === "error") {
              let errorMessage: string;
              if (message.stopReason === "aborted") {
                const retryAttempt = this.session.retryAttempt;
                errorMessage =
                  retryAttempt > 0
                    ? `Aborted after ${retryAttempt} retry attempt${retryAttempt > 1 ? "s" : ""}`
                    : "Operation aborted";
              } else {
                errorMessage = message.errorMessage || "Error";
              }
              component.updateResult({
                content: [{ type: "text", text: errorMessage }],
                isError: true,
              });
              this.updateToolCallPresentation(content.id, {
                type: "error",
                result: { content: [{ type: "text", text: errorMessage }] },
              });
            } else {
              renderedPendingTools.set(content.id, component);
            }
          }
        }
        if (message.stopReason !== "aborted" && message.stopReason !== "error") {
          const miss = cacheMisses.get(message);
          if (miss) this.addCacheMissNotice(miss);
        }
      } else if (message.role === "toolResult") {
        // Match tool results to pending tool components
        const component = renderedPendingTools.get(message.toolCallId);
        if (component) {
          component.updateResult(message);
          this.updateToolCallPresentation(message.toolCallId, {
            type: message.isError ? "error" : "completed",
            result: message,
          });
          renderedPendingTools.delete(message.toolCallId);
        }
        const followup = pendingToolFollowups.get(message.toolCallId);
        if (followup !== undefined) {
          this.addMessageToChat(followup);
          pendingToolFollowups.delete(message.toolCallId);
        }
      } else {
        // All other messages use standard rendering
        this.addMessageToChat(message, options);
      }
    }

    for (const [toolCallId, component] of renderedPendingTools) {
      this.pendingTools.set(toolCallId, component);
    }
    this.ui.requestRender();
  }

  /**
   * Render session entries to chat. Used for initial load and rebuild after compaction.
   * @param entries Compaction-aware session entries to render
   * @param options.updateChrome Refresh the editor border for the current model
   * @param options.populateHistory Add user messages to editor history
   */
  private renderSessionEntries(
    entries: SessionEntry[],
    options: { updateChrome?: boolean; populateHistory?: boolean } = {},
  ): void {
    const items = entries.flatMap((entry): RenderSessionItem[] => {
      if (entry.type === "custom") {
        return [entry];
      }
      return sessionEntryToContextMessages(entry);
    });
    this.renderSessionItems(items, options);
  }

  /**
   * Show a transcript notice when a completed assistant message paid for a
   * significant cache miss. Only states observable facts: the miss itself,
   * a model switch, or an idle gap past the cache TTL.
   */
  private maybeShowCacheMissNotice(message: AssistantMessage): void {
    if (!this.settingsManager.getShowCacheMissNotices()) return;

    // Entries don't contain `message` yet: message_end fires before persistence.
    const miss = detectCacheMiss(
      this.sessionManager.getEntries(),
      message,
      this.session.modelRuntime,
    );
    if (miss) this.addCacheMissNotice(miss);
  }

  private addCacheMissNotice(miss: CacheMiss): void {
    if (miss.missedTokens < 20_000 && miss.missedCost < 0.1) return;

    const cost = miss.missedCost >= 0.01 ? ` (~$${miss.missedCost.toFixed(2)})` : "";
    const reBilled = `${formatTokens(miss.missedTokens)} tokens re-billed${cost}`;
    let label = "Cache miss";
    if (miss.modelChanged) {
      label = "Cache miss after model switch";
    } else if (miss.idleMs >= CACHE_TTL_MS) {
      label = `Cache miss after ${Math.round(miss.idleMs / 60_000)}m idle`;
    }
    const text = theme.fg("warning", `${label}: ${reBilled}`);
    this.chatContainer.addChild(new Spacer(1));
    this.chatContainer.addChild(new Text(text, 1, 0));
  }

  renderInitialMessages(): void {
    const entries = this.sessionManager.buildContextEntries();
    this.renderSessionEntries(entries, {
      updateChrome: true,
      populateHistory: true,
    });
    this.renderProjectTrustWarningIfNeeded();

    // Show compaction info if session was compacted
    const allEntries = this.sessionManager.getEntries();
    const compactionCount = allEntries.filter((e) => e.type === "compaction").length;
    if (compactionCount > 0) {
      const times = compactionCount === 1 ? "1 time" : `${compactionCount} times`;
      this.showStatus(`Session compacted ${times}`);
    }
  }

  private renderProjectTrustWarningIfNeeded(): void {
    if (
      this.settingsManager.isProjectTrusted() ||
      !hasTrustRequiringProjectResources(this.sessionManager.getCwd())
    ) {
      return;
    }

    if (this.chatContainer.children.length > 0) {
      this.chatContainer.addChild(new Spacer(1));
    }
    this.chatContainer.addChild(
      new Text(
        theme.fg(
          "warning",
          `This project is not trusted. Project ${CONFIG_DIR_NAME} resources and packages are ignored. Use /trust to save a trust decision, then restart sypi.`,
        ),
        1,
        0,
      ),
    );
  }

  async getUserInput(): Promise<PendingUserPrompt> {
    const queuedInput = this.pendingUserInputs.shift();
    if (queuedInput !== undefined) {
      return queuedInput;
    }

    return new Promise((resolve) => {
      this.onInputCallback = (input: PendingUserPrompt) => {
        this.onInputCallback = undefined;
        resolve(input);
      };
    });
  }

  private rebuildChatFromMessages(): void {
    this.chatContainer.clear();
    this.renderSessionEntries(this.sessionManager.buildContextEntries());
  }

  private handleCtrlC(): void {
    const now = this.now();
    if (now - this.lastSigintTime < 500) {
      void this.shutdown();
    } else {
      this.clearEditor();
      this.lastSigintTime = now;
    }
  }

  private handleCtrlD(): void {
    // Only called when editor is empty (enforced by CustomEditor)
    void this.shutdown();
  }

  private isShuttingDown = false;

  /**
   * Gracefully shutdown the agent.
   * An interactive exit stops the TUI before emitting shutdown events, so
   * extension UI cleanup cannot repaint the final frame while the process is
   * exiting. A signal-triggered exit reverses that order on purpose: extension
   * teardown must not be skipped when a dying terminal fails the restore writes.
   */
  private async shutdown(options?: { fromSignal?: boolean }): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    // Keep signal handlers registered until terminal cleanup has completed.
    // `signal-exit` checks the listener list during the same SIGTERM/SIGHUP
    // dispatch and re-sends the signal if only its own listeners remain.

    if (options?.fromSignal) {
      // Signal-triggered shutdown (SIGTERM/SIGHUP). Emit extension cleanup
      // (session_shutdown) BEFORE touching the terminal. Extension teardown
      // such as removing sockets does not write to the tty, so it must not be
      // skipped if a later terminal-restore write fails on a dead or stalled
      // terminal. If the terminal is gone, the restore writes below emit EIO,
      // which the stdout/stderr error handler turns into emergencyTerminalExit;
      // the render loop is already idle, so this cannot hot-spin (see #4144).
      await this.runtimeHost.dispose();
      await this.herdrReporter.dispose();
      this.themeController.disableAutoSync();
      await this.ui.terminal.drainInput(1000);
      await this.finishPerformanceProfile();
      this.stop();
      process.exit(0);
    }

    // Interactive exit (Ctrl+D, Ctrl+C, /exit, extension shutdown()). Stop the
    // TUI before emitting shutdown events so extension UI cleanup cannot repaint
    // the final frame while the process is exiting.
    // Drain any in-flight Kitty key release events before stopping.
    // This prevents escape sequences from leaking to the parent shell over slow SSH.
    this.themeController.disableAutoSync();
    await this.ui.terminal.drainInput(1000);

    await this.finishPerformanceProfile();
    this.stop();
    await this.runtimeHost.dispose();
    await this.herdrReporter.dispose();

    const resumeCommand = formatResumeCommand(this.sessionManager);
    if (resumeCommand) {
      process.stdout.write(`${chalk.dim("to resume this session:")} ${resumeCommand}\n`);
    }

    process.exit(0);
  }

  private emergencyTerminalExit(): never {
    this.isShuttingDown = true;
    this.unregisterSignalHandlers();
    killTrackedDetachedChildren();
    // The terminal is gone. Do not run normal shutdown because TUI and
    // extension cleanup can write restore sequences and re-trigger EIO.
    process.exit(129);
  }

  /** Last-resort handler for uncaught exceptions: restore the terminal (raw mode), report the crash, then exit. */
  private uncaughtCrash(error: Error): void {
    if (this.isShuttingDown) process.exit(1);
    this.isShuttingDown = true;
    this.runtimeHost.runtimeLog.recordError("uncaught exception", error);
    try {
      this.unregisterSignalHandlers();
    } catch {}
    try {
      killTrackedDetachedChildren();
    } catch {}
    try {
      this.ui.stop();
    } catch {}
    process.stderr.write(
      `sypi exiting due to uncaughtException:\n${error.stack ?? String(error)}\n`,
    );
    reportCrashAndExit(this.options.telemetry, error);
  }

  /**
   * Check if shutdown was requested and perform shutdown if so.
   */
  private async checkShutdownRequested(): Promise<void> {
    if (!this.shutdownRequested) return;
    await this.shutdown();
  }

  private registerSignalHandlers(): void {
    this.unregisterSignalHandlers();

    // SIGINT (external `kill -INT`, or a terminal Ctrl+C when raw mode is
    // not active) must restore the terminal too: without a handler the
    // process dies instantly with kitty keyboard + mouse tracking still
    // armed, and the shell decodes keystrokes as CSI-u/SGR garbage.
    const signals: NodeJS.Signals[] = ["SIGTERM", "SIGINT"];
    if (process.platform !== "win32") {
      signals.push("SIGHUP");
    }

    for (const signal of signals) {
      const handler = () => {
        // While suspended via Ctrl+Z the ignoreSigint listener is attached, but
        // Node still runs every listener: this shutdown handler must stand down
        // too or a terminal Ctrl+C kills the backgrounded process.
        if (signal === "SIGINT" && this.sigintSuspended) return;
        // SIGHUP no longer hard-exits: graceful shutdown emits session_shutdown
        // first, then attempts terminal restore. A genuinely dead terminal
        // surfaces as an EIO on the restore writes, which the stdout/stderr
        // error handler converts into emergencyTerminalExit (see #4144, #5080).
        killTrackedDetachedChildren();
        void this.shutdown({ fromSignal: true });
      };
      process.prependListener(signal, handler);
      this.signalCleanupHandlers.push(() => process.off(signal, handler));
    }

    const terminalErrorHandler = (error: Error) => {
      if (isDeadTerminalError(error)) {
        this.emergencyTerminalExit();
      }
      throw error;
    };
    process.stdout.on("error", terminalErrorHandler);
    process.stderr.on("error", terminalErrorHandler);
    this.signalCleanupHandlers.push(() => process.stdout.off("error", terminalErrorHandler));
    this.signalCleanupHandlers.push(() => process.stderr.off("error", terminalErrorHandler));

    // Restore the terminal before the process dies on any uncaught throw.
    // Without this, an unhandled exception from extension code (or anywhere
    // in SyPi) leaves the terminal in raw mode with no cursor.
    const uncaughtExceptionHandler = (error: Error) => this.uncaughtCrash(error);
    process.prependListener("uncaughtException", uncaughtExceptionHandler);
    this.signalCleanupHandlers.push(() =>
      process.off("uncaughtException", uncaughtExceptionHandler),
    );
  }

  private unregisterSignalHandlers(): void {
    for (const cleanup of this.signalCleanupHandlers) {
      cleanup();
    }
    this.signalCleanupHandlers = [];
  }

  private handleCtrlZ(): void {
    if (process.platform === "win32") {
      this.showStatus("suspend to background is not supported on Windows");
      return;
    }

    // Keep the event loop alive while suspended. Without this, stopping the TUI
    // can leave Node with no ref'ed handles, causing the process to exit on fg
    // before the SIGCONT handler gets a chance to restore the terminal.
    const suspendKeepAlive = setInterval(() => {}, 2 ** 30);

    // Ignore SIGINT while suspended so Ctrl+C in the terminal does not
    // kill the backgrounded process. The handler is removed on resume.
    // sigintSuspended also gates the registered SIGINT shutdown handler,
    // which would otherwise still run and exit the process.
    this.sigintSuspended = true;
    process.on("SIGINT", ignoreSigint);

    // Set up handler to restore TUI when resumed
    const onSigcont = (): void => {
      clearInterval(suspendKeepAlive);
      process.removeListener("SIGINT", ignoreSigint);
      this.sigintSuspended = false;
      this.ui.start();
      this.ui.requestRender(true);
    };
    process.once("SIGCONT", onSigcont);

    try {
      // Stop the TUI (restore terminal to normal mode)
      this.ui.stop();

      // Send SIGTSTP to process group (pid=0 means all processes in group)
      process.kill(0, "SIGTSTP");
    } catch (error) {
      clearInterval(suspendKeepAlive);
      process.removeListener("SIGINT", ignoreSigint);
      // Suspend never happened, so SIGCONT never fires; a stale once()
      // handler would double-start the UI on a later resume.
      process.removeListener("SIGCONT", onSigcont);
      this.sigintSuspended = false;
      throw error;
    }
  }

  private async handleFollowUp(): Promise<void> {
    const text = (this.editor.getExpandedText?.() ?? this.editor.getText()).trim();
    if (!text) return;

    // Queue input during compaction (extension commands execute immediately)
    if (this.session.isCompacting) {
      if (this.isExtensionCommand(text)) {
        this.editor.addToHistory?.(text);
        this.editor.setText("");
        await this.session.prompt(text);
        return;
      }
      // Pin @file mentions before queueing so the flushed message carries the
      // same expansion and images a direct send would.
      const pinned = await pinFileMentions(
        text,
        () => this.sessionManager.getCwd(),
        (message) => this.showError(message),
        () => this.composerContextResolver(),
      );
      if (pinned === undefined) {
        this.editor.setText(text);
        return;
      }
      this.queueCompactionMessage(pinned, text, "followUp");
      return;
    }

    // Alt+Enter queues a follow-up message (waits until agent finishes)
    // This handles extension commands (execute immediately), prompt template expansion, and queueing
    if (this.session.isStreaming) {
      const pinned = await pinFileMentions(
        text,
        () => this.sessionManager.getCwd(),
        (message) => this.showError(message),
        () => this.composerContextResolver(),
      );
      if (pinned === undefined) {
        this.editor.setText(text);
        return;
      }
      this.editor.addToHistory?.(text);
      this.editor.setText("");
      await this.session.prompt(pinned.text, {
        streamingBehavior: "followUp",
        ...(pinned.images.length > 0 ? { images: pinned.images } : {}),
      });
      this.updatePendingMessagesDisplay();
      this.ui.requestRender();
    }
    // If not streaming, Alt+Enter acts like regular Enter (trigger onSubmit)
    else if (this.editor.onSubmit) {
      this.editor.setText("");
      this.editor.onSubmit(text);
    }
  }

  private handleDequeue(): void {
    const queued = this.takeLatestQueuedMessage();
    if (queued === undefined) {
      this.showStatus("queue: nothing to edit");
      return;
    }
    const currentText = this.editor.getText();
    this.editor.setText([queued.text, currentText].filter((text) => text.trim()).join("\n\n"));
    this.updatePendingMessagesDisplay();
    this.showStatus(`queue: editing newest ${queued.mode === "followUp" ? "follow-up" : "steer"}`);
  }

  private handleDiscardQueued(): void {
    const queued = this.takeLatestQueuedMessage();
    if (queued === undefined) {
      this.showStatus("queue: nothing to remove");
      return;
    }
    this.updatePendingMessagesDisplay();
    this.showStatus(`queue: removed newest ${queued.mode === "followUp" ? "follow-up" : "steer"}`);
  }

  private updateEditorBorderColor(): void {
    if (this.isBashMode) {
      this.editor.borderColor = theme.getBashModeBorderColor();
    } else {
      const level = this.session.thinkingLevel || "off";
      this.editor.borderColor = theme.getThinkingBorderColor(level);
    }
    this.ui.requestRender();
  }

  private cycleThinkingLevel(): void {
    const newLevel = this.session.cycleThinkingLevel();
    if (newLevel === undefined) {
      this.showStatus("Current model does not support thinking");
    } else {
      this.updateEditorBorderColor();
      this.showStatus(`Thinking level: ${newLevel}`);
    }
  }

  /** Shift+Tab: atomically cycle Normal -> Plan -> Auto -> Normal. */
  private cycleSessionMode(): void {
    const mode = this.session.cycleSessionMode();
    this.defaultEditor.setSessionMode(mode);
    const detail: Record<SessionMode, string> = {
      normal: "approvals ask when needed",
      plan: "edits and side-effectful commands are blocked",
      auto: "ordinary approvals run without asking",
    };
    this.showStatus(`sypi mode: ${mode} - ${detail[mode]}`);
    this.ui.requestRender();
  }

  private async cycleModel(direction: "forward" | "backward"): Promise<void> {
    try {
      const availableModels = await this.session.modelRuntime.getAvailable();
      if (availableModels.length <= 1) {
        this.showStatus("Only one model available");
        return;
      }

      const currentModel = this.session.model;
      let currentIndex = availableModels.findIndex(
        (model) => model.provider === currentModel?.provider && model.id === currentModel?.id,
      );
      if (currentIndex === -1) currentIndex = 0;
      const nextIndex =
        direction === "forward"
          ? (currentIndex + 1) % availableModels.length
          : (currentIndex - 1 + availableModels.length) % availableModels.length;
      const nextModel = availableModels[nextIndex];
      if (nextModel !== undefined && !(await this.confirmPromptCacheModelChange(nextModel))) {
        return;
      }

      const result = await this.session.cycleModel(direction);
      if (result === undefined) {
        this.showStatus("Only one model available");
      } else {
        this.updateEditorBorderColor();
        const thinkingStr =
          result.model.reasoning && result.thinkingLevel !== "off"
            ? ` (thinking: ${result.thinkingLevel})`
            : "";
        this.showStatus(`Switched to ${result.model.name || result.model.id}${thinkingStr}`);
        void this.maybeWarnAboutAnthropicSubscriptionAuth(result.model);
      }
    } catch (error) {
      this.showError(error instanceof Error ? error.message : String(error));
    }
  }

  private promptCacheActivity() {
    return getLastPromptCacheActivity(this.sessionManager.buildContextEntries());
  }

  private async confirmPromptCacheModelChange(nextModel?: Model<Api>): Promise<boolean> {
    const currentModel = this.session.model;
    const activity = this.promptCacheActivity();
    if (currentModel === undefined || activity === undefined) return true;
    if (activity.modelKey !== `${currentModel.provider}/${currentModel.id}`) return true;
    if (
      nextModel !== undefined &&
      nextModel.provider === currentModel.provider &&
      nextModel.id === currentModel.id
    ) {
      return true;
    }

    const nextLabel =
      nextModel === undefined ? "another model" : `${nextModel.provider}/${nextModel.id}`;
    const message =
      nextModel === undefined
        ? "switching models may discard the active prompt cache; continue?"
        : `switching from ${currentModel.provider}/${currentModel.id} to ${nextLabel} may discard the active prompt cache; continue?`;
    return this.showExtensionConfirm("prompt cache", message);
  }

  private async confirmPromptCacheIdle(): Promise<boolean> {
    const currentModel = this.session.model;
    const activity = this.promptCacheActivity();
    if (currentModel === undefined || activity === undefined) return true;
    if (activity.modelKey !== `${currentModel.provider}/${currentModel.id}`) return true;

    const idleMs = Math.max(0, this.now() - activity.timestamp);
    if (idleMs < CACHE_TTL_MS) return true;

    const idleMinutes = Math.max(1, Math.round(idleMs / 60_000));
    return this.showExtensionConfirm(
      "prompt cache",
      `the prompt cache may have expired after ${idleMinutes}m idle; continue?`,
    );
  }

  private toggleToolOutputExpansion(): void {
    this.setToolsExpanded(!this.toolOutputExpanded);
  }

  setToolsExpanded(expanded: boolean): void {
    this.toolOutputExpanded = expanded;
    const activeHeader = this.customHeader ?? this.builtInHeader;
    if (isExpandable(activeHeader)) {
      activeHeader.setExpanded(expanded);
    }
    for (const container of [this.loadedResourcesContainer, this.chatContainer]) {
      for (const child of container.children) {
        if (isExpandable(child)) {
          child.setExpanded(expanded);
        }
      }
    }
    this.showStatus(`tool output: ${expanded ? "expanded" : "collapsed"}`);
  }

  private toggleThinkingBlockVisibility(): void {
    this.hideThinkingBlock = !this.hideThinkingBlock;
    this.settingsManager.setHideThinkingBlock(this.hideThinkingBlock);
    this.streamingRenderGate.clear();

    // Rebuild chat from session messages
    this.chatContainer.clear();
    this.rebuildChatFromMessages();

    // If streaming, re-add the streaming component with updated visibility and re-render
    if (this.streamingComponent && this.streamingMessage) {
      this.streamingComponent.setHideThinkingBlock(this.hideThinkingBlock);
      this.streamingComponent.updateContent(this.streamingMessage);
      this.chatContainer.addChild(this.streamingComponent);
    }

    this.showStatus(`Thinking blocks: ${this.hideThinkingBlock ? "hidden" : "visible"}`);
  }

  private async handleOpenExternalEditor(): Promise<void> {
    const editorCmd = this.settingsManager.getExternalEditorCommand();
    const content = this.editor.getExpandedText?.() ?? this.editor.getText();
    this.ui.stop();
    try {
      const result = await editInExternalEditor({
        command: editorCmd,
        content,
      });
      if (result.status === "complete") {
        this.editor.setText(result.content);
      } else if (result.error !== undefined) {
        this.showError(result.error);
      }
    } finally {
      this.ui.start();
      this.ui.requestRender(true);
    }
  }

  clearEditor(): void {
    this.editor.setText("");
    this.ui.requestRender();
  }

  showError(errorMessage: string): void {
    this.publishNotice("error", "interactive", errorMessage);
  }

  showWarning(warningMessage: string): void {
    this.publishNotice("warning", "interactive", warningMessage);
  }

  private showSearchFallbackWarnings(fdPath: string | undefined, rgPath: string | undefined): void {
    if (!fdPath) {
      this.setStartupDiagnostic({
        id: "startup:fd",
        severity: "warning",
        summary: "file search fallback is active",
        detail: "fd is unavailable; autocomplete uses its built-in fallback",
        action: { id: "command:/doctor", label: "run doctor" },
      });
    }
    if (!rgPath) {
      this.setStartupDiagnostic({
        id: "startup:rg",
        severity: "warning",
        summary: "search fallback is active",
        detail: "ripgrep is unavailable; search uses its built-in fallback",
        action: { id: "command:/doctor", label: "run doctor" },
      });
    }
  }

  /**
   * Get all queued messages (read-only).
   * Combines session queue and compaction queue.
   */
  private getAllQueuedMessages(): { steering: string[]; followUp: string[] } {
    return {
      steering: [
        ...this.session.getSteeringMessages(),
        ...this.compactionQueuedMessages
          .filter((msg) => msg.mode === "steer")
          .map((msg) => msg.originalText),
      ],
      followUp: [
        ...this.session.getFollowUpMessages(),
        ...this.compactionQueuedMessages
          .filter((msg) => msg.mode === "followUp")
          .map((msg) => msg.originalText),
      ],
    };
  }

  /**
   * Clear all queued messages and return their contents.
   * Clears both session queue and compaction queue.
   */
  private clearAllQueues(): { steering: string[]; followUp: string[] } {
    const { steering, followUp } = this.session.clearQueue();
    const compactionSteering = this.compactionQueuedMessages
      .filter((msg) => msg.mode === "steer")
      .map((msg) => msg.originalText);
    const compactionFollowUp = this.compactionQueuedMessages
      .filter((msg) => msg.mode === "followUp")
      .map((msg) => msg.originalText);
    this.compactionQueuedMessages = [];
    return {
      steering: [...steering, ...compactionSteering],
      followUp: [...followUp, ...compactionFollowUp],
    };
  }

  private updatePendingMessagesDisplay(): void {
    this.pendingMessagesContainer.clear();
    const { steering: steeringMessages, followUp: followUpMessages } = this.getAllQueuedMessages();
    if (steeringMessages.length > 0 || followUpMessages.length > 0) {
      this.pendingMessagesContainer.addChild(new Spacer(1));
      for (const message of steeringMessages) {
        const text = theme.fg("dim", `Steering: ${message}`);
        this.pendingMessagesContainer.addChild(new TruncatedText(text, 1, 0));
      }
      for (const message of followUpMessages) {
        const text = theme.fg("dim", `Follow-up: ${message}`);
        this.pendingMessagesContainer.addChild(new TruncatedText(text, 1, 0));
      }
      const dequeueHint = keyDisplayText("app.message.dequeue");
      const discardHint = keyDisplayText("app.message.discardQueued");
      this.pendingMessagesContainer.addChild(
        new PendingQueueHintsComponent({
          editLabel: `${dequeueHint} edit newest`,
          removeLabel: `${discardHint} remove newest`,
          onEdit: () => this.handleDequeue(),
          onRemove: () => this.handleDiscardQueued(),
        }),
      );
    }
  }

  private takeLatestQueuedMessage(): { mode: "steer" | "followUp"; text: string } | undefined {
    const compacting = this.compactionQueuedMessages.pop();
    if (compacting !== undefined) return { mode: compacting.mode, text: compacting.originalText };
    const queued = this.session.removeLastQueuedMessage();
    if (queued === undefined) return undefined;
    return { mode: queued.lane, text: queued.text };
  }

  private restoreQueuedMessagesToEditor(options?: {
    abort?: boolean;
    currentText?: string;
  }): number {
    const { steering, followUp } = this.clearAllQueues();
    const allQueued = [...steering, ...followUp];
    if (allQueued.length === 0) {
      this.updatePendingMessagesDisplay();
      if (options?.abort) {
        this.agent.abort();
      }
      return 0;
    }
    const queuedText = allQueued.join("\n\n");
    const currentText = options?.currentText ?? this.editor.getText();
    const combinedText = [queuedText, currentText].filter((t) => t.trim()).join("\n\n");
    this.editor.setText(combinedText);
    this.updatePendingMessagesDisplay();
    if (options?.abort) {
      this.agent.abort();
    }
    return allQueued.length;
  }

  private queueCompactionMessage(
    prompt: PendingUserPrompt,
    originalText: string,
    mode: "steer" | "followUp",
  ): void {
    this.compactionQueuedMessages.push({
      text: prompt.text,
      originalText,
      images: prompt.images,
      mode,
    });
    this.editor.addToHistory?.(originalText);
    this.editor.setText("");
    this.updatePendingMessagesDisplay();
    this.showStatus("Queued message for after compaction");
  }

  private isExtensionCommand(text: string): boolean {
    if (!text.startsWith("/")) return false;

    const extensionRunner = this.session.extensionRunner;

    const spaceIndex = text.indexOf(" ");
    const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
    return !!extensionRunner.getCommand(commandName);
  }

  private async flushCompactionQueue(options?: { willRetry?: boolean }): Promise<void> {
    if (this.compactionQueuedMessages.length === 0) {
      return;
    }

    const queuedMessages = [...this.compactionQueuedMessages];
    this.compactionQueuedMessages = [];
    this.updatePendingMessagesDisplay();

    // Messages not yet successfully handed to the session, in queue order.
    // Failure recovery restores exactly these: never a pre-command that
    // already executed, and never a message the session already queued.
    const undispatched = [...queuedMessages];
    const markDispatched = (message: CompactionQueuedMessage): void => {
      const index = undispatched.indexOf(message);
      if (index !== -1) undispatched.splice(index, 1);
    };

    // The first prompt settles asynchronously; if it fails while the dispatch
    // loop below is still running, defer the restore until the loop settles so
    // restored messages are not also sent by the remaining iterations.
    let dispatchSettled = false;
    let deferredError: unknown;
    let hasDeferredError = false;

    const restoreQueue = (error: unknown) => {
      if (!dispatchSettled) {
        deferredError = error;
        hasDeferredError = true;
        return;
      }
      const restored = undispatched.splice(0);
      // Prepend so messages queued while the flush was running survive after.
      this.compactionQueuedMessages = [...restored, ...this.compactionQueuedMessages];
      this.updatePendingMessagesDisplay();
      this.showError(
        `Failed to send queued message${restored.length > 1 ? "s" : ""}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    };

    try {
      if (options?.willRetry) {
        // When retry is pending, queue messages for the retry turn
        for (const message of queuedMessages) {
          if (this.isExtensionCommand(message.text)) {
            await this.session.prompt(message.text);
          } else if (message.mode === "followUp") {
            await this.session.followUp(message.text, message.images);
          } else {
            await this.session.steer(message.text, message.images);
          }
          markDispatched(message);
        }
        this.updatePendingMessagesDisplay();
        return;
      }

      // Find first non-extension-command message to use as prompt
      const firstPromptIndex = queuedMessages.findIndex(
        (message) => !this.isExtensionCommand(message.text),
      );
      if (firstPromptIndex === -1) {
        // All extension commands - execute them all
        for (const message of queuedMessages) {
          await this.session.prompt(message.text);
          markDispatched(message);
        }
        return;
      }

      // Execute any extension commands before the first prompt
      const preCommands = queuedMessages.slice(0, firstPromptIndex);
      const firstPrompt = queuedMessages[firstPromptIndex];
      const rest = queuedMessages.slice(firstPromptIndex + 1);
      if (firstPrompt === undefined) return;

      for (const message of preCommands) {
        await this.session.prompt(message.text);
        markDispatched(message);
      }

      // Start a prompt when idle, or queue it into a run still finishing
      // compaction. Handed off now; re-added to the restore set only if its
      // turn later fails.
      markDispatched(firstPrompt);
      const promptPromise = this.session
        .prompt(firstPrompt.text, {
          streamingBehavior: firstPrompt.mode,
          ...(firstPrompt.images.length > 0 ? { images: firstPrompt.images } : {}),
        })
        .catch((error) => {
          undispatched.unshift(firstPrompt);
          restoreQueue(error);
        });

      // Queue remaining messages
      for (const message of rest) {
        if (this.isExtensionCommand(message.text)) {
          await this.session.prompt(message.text);
        } else if (message.mode === "followUp") {
          await this.session.followUp(message.text, message.images);
        } else {
          await this.session.steer(message.text, message.images);
        }
        markDispatched(message);
      }
      this.updatePendingMessagesDisplay();
      void promptPromise;
    } catch (error) {
      dispatchSettled = true;
      restoreQueue(error);
      return;
    }
    dispatchSettled = true;
    if (hasDeferredError) {
      hasDeferredError = false;
      restoreQueue(deferredError);
    }
  }

  /** Move pending bash components from pending area to chat */
  private flushPendingBashComponents(): void {
    for (const component of this.pendingBashComponents) {
      this.pendingMessagesContainer.removeChild(component);
      this.chatContainer.addChild(component);
    }
    this.pendingBashComponents = [];
  }

  /**
   * A host adapter for the shared framed-overlay machinery. Builtin modal
   * commands (model, login) mount through the same custom-surface lifecycle as
   * extension boards, so focus restore and cleanup stay uniform.
   */
  private overlayHost(): OverlayHost {
    return {
      custom: <T>(
        factory: OverlayFactory<T>,
        options?: OverlayHostOptions & { overlay?: boolean },
      ) => this.showExtensionCustom<T>(factory, options),
      notify: (message, level) => this.showExtensionNotify(message, level),
    };
  }

  /**
   * Shows a selector component in place of the editor.
   * @param create Factory that receives a `done` callback and returns the component and focus target
   */
  private showSelector(
    create: (done: () => void) => { component: Component; focus: Component },
  ): void {
    const done = () => {
      this.editorContainer.clear();
      this.editorContainer.addChild(this.editor);
      this.ui.setFocus(this.editor);
    };
    const { component, focus } = create(done);
    this.editorContainer.clear();
    this.editorContainer.addChild(component);
    this.ui.setFocus(focus);
    this.ui.requestRender();
  }

  private openStatuslineAction(action: HudAction): void {
    switch (action) {
      case "model":
        this.showModelSelector();
        return;
      case "effort":
        void this.commandHandlers.handleEffortCommand("");
        return;
      case "profile":
        this.showSettingsSelector("profiles");
        return;
      case "plan":
        this.cycleSessionMode();
        return;
      case "context":
        this.showSettingsSelector("context");
        return;
      case "usage":
        this.showSettingsSelector("usage");
    }
  }

  private openComposerPrefix(prefix: string): void {
    this.editor.setText(prefix);
    this.defaultEditor.retriggerAutocomplete();
    this.ui.requestRender();
  }

  private showComposerHelp(): void {
    openComposerQuickPalette({
      host: this.overlayHost(),
      title: "composer help",
      prompt: "search a shortcut, then open it",
      emptyLabel: "no composer shortcuts match",
      items: composerHelpItems(),
      onSelect: (item) => {
        if (item.value === "controls") {
          this.showQuickControls();
        } else if (item.value === "history") {
          this.showHistorySearch();
        } else {
          this.openComposerPrefix(item.value);
        }
      },
      onError: (error) => this.showError(error instanceof Error ? error.message : String(error)),
    });
  }

  private showQuickControls(): void {
    const model = this.session.model;
    openComposerQuickPalette({
      host: this.overlayHost(),
      title: "quick controls",
      prompt: "search a live control",
      emptyLabel: "no controls match",
      items: quickControlItems({
        model: model === undefined ? "not selected" : `${model.provider}/${model.id}`,
        effort: this.session.thinkingLevel,
        plan:
          this.session.sessionMode === "plan"
            ? "plan · edits and side effects blocked"
            : this.session.sessionMode === "auto"
              ? "auto · no prompts"
              : "normal · asks",
        permissions: this.settingsManager.isProjectTrusted() ? "trusted" : "untrusted",
      }),
      onSelect: (item) => {
        switch (item.value) {
          case "model":
            this.showModelSelector();
            return;
          case "effort":
            void this.commandHandlers.handleEffortCommand("");
            return;
          case "plan":
            this.cycleSessionMode();
            return;
          case "permissions":
            this.showTrustSelector();
            return;
        }
      },
      onError: (error) => this.showError(error instanceof Error ? error.message : String(error)),
    });
  }

  private showHistorySearch(): void {
    const palette = composerHistoryPalette(this.defaultEditor.getHistory(), this.editor.getText());
    openComposerQuickPalette({
      host: this.overlayHost(),
      title: palette.title,
      prompt: "type to fuzzy-search sent input",
      emptyLabel: palette.emptyLabel,
      items: palette.items,
      onSelect: (item) => {
        this.editor.setText(item.value);
        this.ui.requestRender();
      },
      onError: (error) => this.showError(error instanceof Error ? error.message : String(error)),
    });
  }

  private showSettingsSelector(settingsDeepLink?: string): void {
    showInteractiveSettings(this as unknown as InteractiveSettingsHost, settingsDeepLink);
  }

  private async handleProfileCommand(name: string): Promise<void> {
    try {
      setActiveProfile(this.runtimeHost.services.agentDir, name);
      await this.session.reload();
      await this.themeController.applyFromSettings();
      this.showStatus(`profile: ${name}`);
    } catch (error: unknown) {
      this.showError(error instanceof Error ? error.message : String(error));
    }
  }

  private async handleThemeCommand(name: string): Promise<void> {
    const result = this.themeController.setThemeName(name, true);
    if (!result.success) return;
    try {
      this.settingsManager.setTheme(name);
      await this.settingsManager.flush();
      this.showStatus(`theme: applied ${name}`);
    } catch (error: unknown) {
      this.showError(error instanceof Error ? error.message : String(error));
    }
  }

  private async handleLocalUsageCommand(): Promise<void> {
    const history = await readLocalUsageHistory({
      agentDir: this.runtimeHost.services.agentDir,
    });
    await runBoard<void>({
      runtime: { hasUI: true, mode: "tui" },
      host: this.overlayHost(),
      factory: (tui, boardTheme, _keybindings, done) =>
        createUsageHistoryBoard({
          history,
          telemetryEnabled: this.settingsManager.getEnableTelemetry(),
          theme: boardTheme,
          done,
          requestRender: () => tui.requestRender(),
        }),
      frame: {
        title: "local usage",
        legend: usageHistoryLegend,
        pointerPolicy: "full",
        cancelValue: () => undefined,
        viewport: () => ({
          columns: process.stdout.columns,
          rows: process.stdout.rows,
        }),
      },
      dialog: async (): Promise<void> => undefined,
      headless: (): void => undefined,
    });
  }

  private async handleProviderUsageCommand(providerRef: string): Promise<void> {
    if (providerRef === "") {
      this.showSettingsSelector("usage");
      return;
    }
    const providerId = providerRef.toLowerCase();
    if (!CORE_USAGE_PROVIDER_IDS.includes(providerId as (typeof CORE_USAGE_PROVIDER_IDS)[number])) {
      this.showWarning(
        `usage: unknown provider "${providerRef}" - known providers: ${CORE_USAGE_PROVIDER_IDS.join(", ")}`,
      );
      return;
    }
    try {
      const auth = await this.runtimeHost.services.modelRuntime.checkAuth(providerId);
      if (auth === undefined) {
        this.showWarning(`usage: ${providerId} is not configured - run /login ${providerId} first`);
        return;
      }
      const usageReader = createRuntimeUsageSnapshotReader({
        agentDir: this.runtimeHost.services.agentDir,
        modelRuntime: this.runtimeHost.services.modelRuntime,
        profile: this.profileOptions(),
      });
      const snapshot = await usageReader({ refresh: true });
      const summary = usageProviderSummary(snapshot, providerId);
      this.showExtensionNotify(summary ?? `usage: no usage recorded for "${providerId}"`);
    } catch (error) {
      this.showWarning(
        `usage: could not refresh - ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private showPresentationProfileSelector(): void {
    this.showSelector((done) => {
      const selector = this.createPresentationProfileSelector(done);
      return { component: selector, focus: selector };
    });
  }

  private presentationSettingSummary(): string {
    const controller = this.createPresentationProfileController();
    try {
      const current = controller.open().current;
      return `${current.font}, ${current.motion}`;
    } finally {
      controller.dispose();
    }
  }

  private createPresentationProfileSelector(
    onDone: () => void,
  ): PresentationProfileSelectorComponent {
    const controller = this.createPresentationProfileController();
    return new PresentationProfileSelectorComponent({
      controller,
      palette: PRESENTATION_PALETTE,
      onDone: () => {
        controller.dispose();
        onDone();
      },
      onError: (error) => this.showError(error.message),
    });
  }

  private createPresentationProfileController(): PresentationProfileController {
    return new PresentationProfileController(
      new PresentationProfileStore({
        cwd: process.cwd(),
        agentDir: getAgentDir(),
        projectTrusted: this.settingsManager.isProjectTrusted(),
      }),
      {
        colorDepth: process.env["TERM"]?.includes("256color") ? "256color" : "16color",
        unicode: process.env["TERM"] !== "dumb",
        enhancedGlyphs: false,
        reducedMotion: this.motion.level !== "full",
      },
    );
  }

  private async handleModelCommand(searchTerm?: string): Promise<void> {
    if (!searchTerm) {
      this.showModelSelector();
      return;
    }

    const { model, refreshError } = await this.findExactModelMatch(searchTerm);
    if (model) {
      try {
        if (!(await this.confirmPromptCacheModelChange(model))) return;
        await this.session.setModel(model);
        this.updateEditorBorderColor();
        this.showStatus(`Model: ${model.id}`);
        void this.maybeWarnAboutAnthropicSubscriptionAuth(model);
      } catch (error) {
        this.showError(error instanceof Error ? error.message : String(error));
      }
      return;
    }

    // A refresh failure and a genuine no-match both leave `model` undefined —
    // surface the failure before the picker opens on what looks like an empty catalog.
    if (refreshError !== undefined) this.showError(refreshError);
    this.showModelSelector(searchTerm);
  }

  private async findExactModelMatch(
    searchTerm: string,
  ): Promise<{ model: Model<Api> | undefined; refreshError?: string }> {
    const { models, refreshError } = await this.getModelCandidates();
    return { model: findExactModelReferenceMatch(searchTerm, models), refreshError };
  }

  private async getModelCandidates(): Promise<{ models: Model<Api>[]; refreshError?: string }> {
    try {
      await this.session.modelRuntime.refresh();
      return { models: [...(await this.session.modelRuntime.getAvailable())] };
    } catch (error) {
      return {
        models: [],
        refreshError: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Update the footer's available provider count from the current snapshot without refreshing catalogs. */
  private updateAvailableProviderCount(): void {
    const models = this.session.modelRuntime.getAvailableSnapshot();
    const uniqueProviders = new Set(models.map((model) => model.provider));
    this.footerDataProvider.setAvailableProviderCount(uniqueProviders.size);
  }

  private async maybeWarnAboutAnthropicSubscriptionAuth(
    model: Model<Api> | undefined = this.session.model,
  ): Promise<void> {
    if (this.settingsManager.getWarnings().anthropicExtraUsage === false) {
      return;
    }
    if (this.anthropicSubscriptionWarningShown) {
      return;
    }
    if (!model || model.provider !== "anthropic") {
      return;
    }

    try {
      if ((await this.session.modelRuntime.checkAuth("anthropic"))?.type === "oauth") {
        this.anthropicSubscriptionWarningShown = true;
        this.setStartupDiagnostic({
          id: "startup:anthropic-extra-usage",
          severity: "warning",
          summary: "anthropic extra usage is active",
          detail: ANTHROPIC_SUBSCRIPTION_AUTH_WARNING,
          action: { id: "settings", label: "open settings" },
        });
        return;
      }
      const apiKey = (await this.session.modelRuntime.getAuth(model.provider))?.auth.apiKey;
      if (!isAnthropicSubscriptionAuthKey(apiKey)) {
        return;
      }
      this.anthropicSubscriptionWarningShown = true;
      this.setStartupDiagnostic({
        id: "startup:anthropic-extra-usage",
        severity: "warning",
        summary: "anthropic extra usage is active",
        detail: ANTHROPIC_SUBSCRIPTION_AUTH_WARNING,
        action: { id: "settings", label: "open settings" },
      });
    } catch {
      // Ignore auth lookup failures for warning-only checks.
    }
  }

  private maybeSaveImplicitProjectTrustAfterReload(): boolean {
    const cwd = this.sessionManager.getCwd();
    if (this.autoTrustOnReloadCwd !== cwd) {
      return false;
    }
    if (!this.settingsManager.isProjectTrusted() || !hasTrustRequiringProjectResources(cwd)) {
      return false;
    }

    const trustStore = new ProjectTrustStore(this.runtimeHost.services.agentDir);
    try {
      if (trustStore.get(cwd) !== null) {
        this.autoTrustOnReloadCwd = undefined;
        return false;
      }
      trustStore.set(cwd, true);
      this.autoTrustOnReloadCwd = undefined;
      return true;
    } catch (error) {
      this.showWarning(
        `Could not save project trust after reload: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  private showTrustSelector(): void {
    const cwd = this.sessionManager.getCwd();
    const trustStore = new ProjectTrustStore(this.runtimeHost.services.agentDir);
    const savedDecision = trustStore.getEntry(cwd);
    const controller = mountFramedOverlay<undefined>(
      this.overlayHost(),
      (_tui, _theme, _keybindings, done) =>
        new TrustSelectorComponent({
          cwd,
          savedDecision,
          projectTrusted: this.settingsManager.isProjectTrusted(),
          onSelect: (selection) => {
            trustStore.setMany(selection.updates);
            done(undefined);
            this.showStatus(
              `trust: saved ${selection.trusted ? "trusted" : "untrusted"}; restart sypi to apply`,
            );
          },
          onCancel: () => done(undefined),
        }),
      {
        title: "project trust",
        size: "normal",
        legend: () => ["↑↓/wheel move · enter/click save · esc close"],
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.showError(error instanceof Error ? error.message : String(error));
    });
  }

  private showModelSelector(initialSearchInput?: string): void {
    // Centered card modal (like the effort picker): a focused overlay over the
    // transcript rather than the anchored in-editor swap. Selection and cancel
    // settle through `done`; the framed overlay owns focus restore.
    const controller = mountFramedOverlay<undefined>(
      this.overlayHost(),
      (_tui, _theme, _keybindings, done) =>
        new ModelSelectorComponent(
          this.ui,
          this.session.model,
          this.settingsManager,
          this.session.modelRuntime,
          async (model) => {
            done(undefined);
            try {
              if (!(await this.confirmPromptCacheModelChange(model))) return false;
              await this.session.setModel(model);
              this.updateEditorBorderColor();
              this.showStatus(`Model: ${model.id}`);
              void this.maybeWarnAboutAnthropicSubscriptionAuth(model);
              return true;
            } catch (error) {
              this.showError(error instanceof Error ? error.message : String(error));
              return false;
            }
          },
          () => done(undefined),
          initialSearchInput,
          true,
        ),
      {
        title: "model",
        size: "normal",
        legend: () => [
          "↑↓/wheel move · tab/←→/click panes · enter/click select · type to filter · esc close",
        ],
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.showError(error instanceof Error ? error.message : String(error));
    });
  }

  private sessionNavigationHost(): InteractiveSessionNavigationHost {
    return {
      ui: this.ui,
      keybindings: this.keybindings,
      defaultEditor: this.defaultEditor,
      chatContainer: this.chatContainer,
      motion: this.motion,
      getEditor: () => this.editor,
      getRuntimeHost: () => this.runtimeHost,
      getSession: () => this.session,
      getSessionManager: () => this.sessionManager,
      getSettingsManager: () => this.settingsManager,
      showSelector: (create) => this.showSelector(create),
      showExtensionEditor: (title, prefill) => this.showExtensionEditor(title, prefill),
      showExtensionSelector: (title, options) => this.showExtensionSelector(title, options),
      showStatus: (message) => this.showStatus(message),
      showError: (message) => this.showError(message),
      restoreQueuedMessagesToEditor: () => this.restoreQueuedMessagesToEditor(),
      showStatusIndicator: (indicator) => this.showStatusIndicator(indicator),
      clearStatusIndicator: (kind) => this.clearStatusIndicator(kind),
      renderInitialMessages: () => this.renderInitialMessages(),
      flushCompactionQueue: (options) => this.flushCompactionQueue(options),
      shutdown: () => this.shutdown(),
      promptForMissingSessionCwd: (error) => this.promptForMissingSessionCwd(error),
      createProjectTrustContext: (cwd) => this.createProjectTrustContext(cwd),
      handleFatalRuntimeError: (prefix, error) => this.handleFatalRuntimeError(prefix, error),
    };
  }

  private showUserMessageSelector(): void {
    showInteractiveUserMessageSelector(this.sessionNavigationHost());
  }

  private showHistoryAction(action: "tree" | "fork"): void {
    if (this.session.extensionRunner.getCommand("history") === undefined) {
      if (action === "tree") this.showTreeSelector();
      else this.showUserMessageSelector();
      return;
    }
    void this.session
      .prompt(`/history ${action}`)
      .catch((error: unknown) =>
        this.showError(error instanceof Error ? error.message : String(error)),
      );
  }

  private showTreeSelector(initialSelectedId?: string): void {
    showInteractiveTreeSelector(this.sessionNavigationHost(), initialSelectedId);
  }

  private showSessionSelector(): void {
    showInteractiveSessionSelector(this.sessionNavigationHost());
  }

  private async handleResumeSession(
    sessionPath: string,
    options?: Parameters<ExtensionCommandContext["switchSession"]>[1],
  ): Promise<{ cancelled: boolean }> {
    return resumeInteractiveSession(this.sessionNavigationHost(), sessionPath, options);
  }

  private async handleReloadCommand(): Promise<void> {
    if (this.session.isStreaming) {
      this.showWarning("Wait for the current response to finish before reloading.");
      return;
    }
    if (this.session.isCompacting) {
      this.showWarning("Wait for compaction to finish before reloading.");
      return;
    }

    this.resetExtensionUI();

    const reloadProgress = new ReloadProgressComponent(this.ui, this.motion);

    const previousEditor = this.editor;
    this.editorContainer.clear();
    this.editorContainer.addChild(reloadProgress);
    this.ui.setFocus(reloadProgress);
    this.ui.requestRender(true);
    await new Promise((resolve) => process.nextTick(resolve));

    const dismissReloadProgress = (editor: Component) => {
      reloadProgress.dispose();
      this.editorContainer.clear();
      this.editorContainer.addChild(editor);
      this.ui.setFocus(editor);
      this.ui.requestRender();
    };

    let chatRestoredBeforeSessionStart = false;
    let reloadProgressDismissed = false;
    const restoreChatBeforeSessionStart = () => {
      if (chatRestoredBeforeSessionStart) {
        return;
      }
      this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
      this.setToolsExpanded(this.settingsManager.getToolOutputExpanded());
      this.outputPad = this.settingsManager.getOutputPad();
      this.rebuildChatFromMessages();
      chatRestoredBeforeSessionStart = true;
    };

    try {
      await this.session.reload({ beforeSessionStart: restoreChatBeforeSessionStart });
      restoreChatBeforeSessionStart();
      configureHttpDispatcher(this.settingsManager.getHttpIdleTimeoutMs());
      this.keybindings.reload();
      const activeHeader = this.customHeader ?? this.builtInHeader;
      if (isExpandable(activeHeader)) {
        activeHeader.setExpanded(this.toolOutputExpanded);
      }
      setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
      await this.themeController.applyFromSettings();
      const editorPaddingX = this.settingsManager.getEditorPaddingX();
      const autocompleteMaxVisible = this.settingsManager.getAutocompleteMaxVisible();
      const composerHistoryLimit = this.settingsManager.getComposerHistoryLimit();
      this.defaultEditor.setPaddingX(editorPaddingX);
      this.defaultEditor.setAutocompleteMaxVisible(autocompleteMaxVisible);
      this.defaultEditor.setHistoryLimit(composerHistoryLimit);
      this.defaultEditor.setPlaceholder(this.settingsManager.getComposerPlaceholder());
      if (this.editor !== this.defaultEditor) {
        this.editor.setPaddingX?.(editorPaddingX);
        this.editor.setAutocompleteMaxVisible?.(autocompleteMaxVisible);
        this.editor.setHistoryLimit?.(composerHistoryLimit);
      }
      this.ui.setShowHardwareCursor(this.settingsManager.getShowHardwareCursor());
      const clearOnShrink = this.settingsManager.getClearOnShrink();
      this.ui.setClearOnShrink(clearOnShrink);
      if (!clearOnShrink && !this.activeStatusIndicator) {
        this.statusContainer.clear();
      }
      this.setupAutocompleteProvider();
      this.updateGoalDisplay();
      const runner = this.session.extensionRunner;
      this.setupExtensionShortcuts(runner);
      this.showLoadedResources();
      const savedImplicitProjectTrust = this.maybeSaveImplicitProjectTrustAfterReload();
      const modelsJsonError = this.session.modelRuntime.getError();
      if (modelsJsonError) {
        this.setStartupDiagnostic({
          id: "startup:model-catalog",
          severity: "error",
          summary: "model catalog needs attention",
          detail: modelsJsonError,
          action: { id: "settings", label: "open settings" },
        });
      } else {
        this.clearStartupDiagnostic("startup:model-catalog");
      }
      this.showStatus(
        savedImplicitProjectTrust
          ? "Reloaded keybindings, extensions, skills, prompts, themes, and context files; saved project trust"
          : "Reloaded keybindings, extensions, skills, prompts, themes, and context files",
      );
      dismissReloadProgress(this.editor as Component);
      reloadProgressDismissed = true;
    } catch (error) {
      if (!reloadProgressDismissed) {
        dismissReloadProgress(previousEditor as Component);
      }
      this.showError(`Reload failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Reset the selected settings scope, then restart first-run setup in this terminal. */
  private async startFirstRunSetup(intent: "onboarding" | "defaults"): Promise<void> {
    await runFirstRunSetup(
      {
        ui: this.ui,
        runtimeHost: this.runtimeHost,
        settingsManager: this.settingsManager,
        keybindings: this.keybindings,
        session: this.session,
        themeController: this.themeController,
        showExtensionCustom: (factory, options) => this.showExtensionCustom(factory, options),
        showStatus: (message) => this.showStatus(message),
        showError: (message) => this.showError(message),
      },
      intent,
    );
  }

  stop(): void {
    if (this.isStopped) return;
    this.isStopped = true;
    void this.herdrReporter.dispose();
    if (this.settingsManager.getShowTerminalProgress()) {
      this.ui.terminal.setProgress(false);
    }
    this.cancelCustomSurfaceMounts();
    this.streamingRenderGate.clear();
    this.clearStatusIndicator();
    this.themeController.disableAutoSync();
    this.clearExtensionTerminalInputListeners();
    this.notificationOverlay?.hide();
    this.statusNotices?.dispose();
    this.footerDataProvider.dispose();
    if (this.unsubscribe) {
      this.unsubscribe();
    }
    this.ui.dispose();
    this.isInitialized = false;
    this.unregisterSignalHandlers();
  }
}
