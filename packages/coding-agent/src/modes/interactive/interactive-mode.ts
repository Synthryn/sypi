/**
 * Interactive mode for the coding agent.
 * Handles TUI rendering and user interaction, delegating business logic to AgentSession.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { AuthEvent, AuthPrompt } from "@synthryn/sypi-ai";
import type { Api, AssistantMessage, ImageContent, Message, Model } from "@synthryn/sypi-ai/compat";
import type {
  AutocompleteItem,
  AutocompleteProvider,
  EditorDraftSnapshot,
  EditorComponent,
  KeyId,
  MarkdownTheme,
  OverlayHandle,
  OverlayOptions,
  PaletteSlashCommand,
} from "@synthryn/sypi-tui";
import {
  CombinedAutocompleteProvider,
  adaptTuiEventAuthority,
  type Component,
  Container,
  fuzzyFilter,
  Loader,
  matchesKey,
  ProcessTerminal,
  Spacer,
  setKeybindings,
  Text,
  TruncatedText,
  TUI,
  visibleWidth,
  ViewportLayout,
} from "@synthryn/sypi-tui";
import chalk from "chalk";
import { spawn } from "child_process";
import {
  APP_NAME,
  APP_TITLE,
  CONFIG_DIR_NAME,
  getAgentDir,
  getAuthPath,
  getDebugLogPath,
  RELEASE_NOTES_URL,
  VERSION,
} from "../../config.ts";
import {
  type AgentSession,
  type AgentSessionEvent,
  parseSkillBlock,
} from "../../core/agent-session.ts";
import {
  type AgentSessionRuntime,
  SessionImportFileNotFoundError,
} from "../../core/agent-session-runtime.ts";
import {
  CACHE_TTL_MS,
  type CacheMiss,
  collectCacheMisses,
  computeCacheWaste,
  detectCacheMiss,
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
import { configureHttpDispatcher, formatHttpIdleTimeoutMs } from "../../core/http-dispatcher.ts";
import { type AppKeybinding, KeybindingsManager } from "../../core/keybindings.ts";
import { expandFileMentions } from "../../cli/file-processor.ts";
import { createCompactionSummaryMessage } from "../../core/messages.ts";
import { execCommand } from "../../core/exec.ts";
import {
  defaultModelPerProvider,
  findExactModelReferenceMatch,
} from "../../core/model-resolver.ts";
import type { ResourceDiagnostic } from "../../core/resource-loader.ts";
import { formatMissingSessionCwdPrompt, MissingSessionCwdError } from "../../core/session-cwd.ts";
import {
  type SessionEntry,
  SessionManager,
  sessionEntryToContextMessages,
} from "../../core/session-manager.ts";
import { PermissionRulesetStore } from "../../core/permission-ruleset-store.ts";
import {
  BUILTIN_SLASH_COMMAND_ALIASES,
  BUILTIN_SLASH_COMMANDS,
  getSlashCommandAliasNames,
  resolveBuiltinSlashCommandAlias,
} from "../../core/slash-commands.ts";
import type { SourceInfo } from "../../core/source-info.ts";
import type { TruncationResult } from "../../core/tools/truncate.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../../core/trust-manager.ts";
import { getUsageCostBreakdown } from "../../core/usage-totals.ts";
import {
  CORE_USAGE_PROVIDER_IDS,
  createRuntimeUsageSnapshotReader,
} from "../../core/usage-runtime.ts";
import { usageProviderSummary } from "../../core/usage-surface.ts";
import {
  createScopedSettingsReader,
  createScopedSettingsUpdater,
  listProfileNames,
  resolveProfileName,
  setActiveProfile,
  type EffectiveProfileOptions,
  type ScopedSettingsUpdater,
} from "../../core/profile.ts";
import {
  mountFramedOverlay,
  runBoard,
  type OverlayFactory,
  type OverlayHost,
  type OverlayHostOptions,
} from "../../core/tui/overlay.ts";
import { isPlanMode, setPlanMode } from "../../core/plan-mode.ts";
import { openSettingsWorkspace } from "../../core/tui/settings-workspace.ts";
import { createStatuslineLiveHooks } from "../../core/tui/statusline/controller.ts";
import {
  readStatuslineSettings,
  type StatuslineSettings,
} from "../../core/tui/statusline/statusline-state.ts";
import { sanitizeStatuslineOrder } from "../../core/tui/statusline/statusline-order.ts";
import type { StatuslineLiveHooks } from "../../core/statusline-live-hooks.ts";
import { copyToClipboard, readClipboardText } from "../../utils/clipboard.ts";
import { extensionForImageMimeType, readClipboardImage } from "../../utils/clipboard-image.ts";
import { parseGitUrl } from "../../utils/git.ts";
import { killTrackedDetachedChildren } from "../../utils/shell.ts";
import { ensureTool } from "../../utils/tools-manager.ts";
import { preloadSynthrynLogo } from "./assets/synthryn-logo.ts";
import { ArminComponent } from "./components/armin.ts";
import { runBuiltinReview } from "./builtin-review.ts";
import { effortArgumentCompletions, runBuiltinEffort } from "../../core/effort-command.ts";
import { AssistantMessageComponent } from "./components/assistant-message.ts";
import { BashExecutionComponent } from "./components/bash-execution.ts";
import { BranchSummaryMessageComponent } from "./components/branch-summary-message.ts";
import { CompactionSummaryMessageComponent } from "./components/compaction-summary-message.ts";
import { ComposerEditor } from "./components/composer-editor.ts";
import { CustomEntryComponent } from "./components/custom-entry.ts";
import { CustomMessageComponent } from "./components/custom-message.ts";
import { DaxnutsComponent } from "./components/daxnuts.ts";
import { LOADER_MOTION, MotionRuntime } from "./motion-runtime.ts";
import { DynamicBorder } from "./components/dynamic-border.ts";
import { ExtensionEditorComponent } from "./components/extension-editor.ts";
import { ExtensionInputComponent } from "./components/extension-input.ts";
import { ExtensionSelectorComponent } from "./components/extension-selector.ts";
import { FooterComponent, formatTokens } from "./components/footer.ts";
import { HomeSurfaceComponent, type HomeSurfaceAction } from "./components/home-surface.ts";
import { keyDisplayText, keyText } from "./components/keybinding-hints.ts";
import { LoginDialogComponent } from "./components/login-dialog.ts";
import { ModelSelectorComponent } from "./components/model-selector.ts";
import { NewSessionComponent } from "./components/new-session-surface.ts";
import {
  type AuthSelectorProvider,
  formatAuthSelectorProviderType,
  OAuthSelectorComponent,
} from "./components/oauth-selector.ts";
import { PendingQueueHintsComponent } from "./components/pending-queue-hints.ts";
import { SessionSelectorComponent } from "./components/session-selector.ts";
import { SettingsSelectorComponent, type SettingsConfig } from "./components/settings-selector.ts";
import { PresentationProfileSelectorComponent } from "./components/presentation-profile-selector.ts";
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
import { TreeSelectorComponent } from "./components/tree-selector.ts";
import { TrustSelectorComponent } from "./components/trust-selector.ts";
import { TranscriptComponent, type TranscriptOutcome } from "./components/transcript.ts";
import { UserMessageComponent } from "./components/user-message.ts";
import { UserMessageSelectorComponent } from "./components/user-message-selector.ts";
import { editInExternalEditor } from "./external-editor.ts";
import { getModelSearchText } from "./model-search.ts";
import {
  getAvailableThemes,
  getAvailableThemesWithPaths,
  getEditorTheme,
  getMarkdownTheme,
  getSelectListTheme,
  getThemeByName,
  onThemeChange,
  setRegisteredThemes,
  stopThemeWatcher,
  Theme,
  theme,
} from "./theme/theme.ts";
import { InteractiveThemeController } from "./theme/theme-controller.ts";
import {
  PresentationProfileController,
  PresentationProfileStore,
  type PresentationPalette,
} from "./theme/presentation-profile.ts";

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

/** Interface for components that can be expanded/collapsed */
interface Expandable {
  setExpanded(expanded: boolean): void;
}

function isExpandable(obj: unknown): obj is Expandable {
  return (
    typeof obj === "object" &&
    obj !== null &&
    "setExpanded" in obj &&
    typeof obj.setExpanded === "function"
  );
}

function beginTranscriptLive(container: Container, component: Component): void {
  if (container instanceof TranscriptComponent) {
    container.beginLive(component);
    return;
  }
  container.addChild(component);
}

function appendTranscriptLive(container: Container, component: Component): void {
  if (container instanceof TranscriptComponent) {
    container.appendLive(component);
    return;
  }
  container.addChild(component);
}

function finalizeTranscript(
  container: Container,
  component: Component,
  outcome: TranscriptOutcome,
): void {
  if (container instanceof TranscriptComponent) container.finalize(component, outcome);
}

function completeTranscriptLateResult(
  container: Container,
  component: Component,
  outcome: TranscriptOutcome,
): void {
  if (container instanceof TranscriptComponent) container.completeLateResult(component, outcome);
}

function interruptTranscriptLive(container: Container): void {
  if (container instanceof TranscriptComponent) container.interruptLive();
}

function appendTranscriptLateResult(
  container: Container,
  streaming: Component | undefined,
  component: Component,
): void {
  if (container instanceof TranscriptComponent) {
    container.appendLateResult(component);
    return;
  }
  if (streaming) {
    const streamingIndex = container.children.indexOf(streaming);
    if (streamingIndex >= 0) {
      container.children.splice(streamingIndex, 0, component);
      return;
    }
  }
  container.addChild(component);
}

type CompactionQueuedMessage = {
  text: string;
  images: ImageContent[];
  mode: "steer" | "followUp";
};

type CustomSurfaceSettlement = "pending" | "resolved" | "rejected";

type CustomSurfaceEditorSnapshot = {
  readonly editor: EditorComponent;
  readonly draft: EditorDraftSnapshot;
  readonly children: readonly Component[];
  readonly focus: Component;
};

type CustomSurfaceMount = {
  readonly overlay: boolean;
  readonly editorSnapshot: CustomSurfaceEditorSnapshot;
  readonly editorRestoreSnapshot: CustomSurfaceEditorSnapshot;
  readonly previousEditorSurface: CustomSurfaceMount | undefined;
  readonly resolve: (result: unknown) => void;
  readonly reject: (reason: unknown) => void;
  component: Component | undefined;
  overlayHandle: OverlayHandle | undefined;
  settlement: CustomSurfaceSettlement;
  cleanupStarted: boolean;
  componentDisposed: boolean;
};

type CustomSurfaceOptions = {
  overlay?: boolean;
  overlayOptions?: OverlayOptions | (() => OverlayOptions);
  onHandle?: (handle: OverlayHandle) => void;
};

type CustomSurfaceTransactionMethods = {
  getCustomSurfaceMounts(this: InteractiveMode): Set<CustomSurfaceMount>;
  captureCustomSurfaceEditorSnapshot(this: InteractiveMode): CustomSurfaceEditorSnapshot;
  restoreCustomSurfaceEditor(
    this: InteractiveMode,
    mount: CustomSurfaceMount,
    failures: unknown[],
  ): void;
  disposeCustomSurfaceComponent(
    this: InteractiveMode,
    mount: CustomSurfaceMount,
    failures: unknown[],
  ): void;
  cleanupCustomSurface(this: InteractiveMode, mount: CustomSurfaceMount): unknown[];
  reportCustomSurfaceCleanupFailures(this: InteractiveMode, failures: readonly unknown[]): void;
  resolveCustomSurface(this: InteractiveMode, mount: CustomSurfaceMount, result: unknown): void;
  rejectCustomSurface(this: InteractiveMode, mount: CustomSurfaceMount, reason: unknown): void;
  attachCustomSurface(
    this: InteractiveMode,
    mount: CustomSurfaceMount,
    component: Component,
    options: CustomSurfaceOptions | undefined,
  ): void;
};

type RenderSessionItem = AgentMessage | Extract<SessionEntry, { type: "custom" }>;

function isCustomSessionEntry(
  item: RenderSessionItem,
): item is Extract<SessionEntry, { type: "custom" }> {
  return "type" in item && item.type === "custom";
}

const DEAD_TERMINAL_ERROR_CODES = new Set(["EIO", "EPIPE", "ENOTCONN"]);

function isDeadTerminalError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return code !== undefined && DEAD_TERMINAL_ERROR_CODES.has(code);
}

const ANTHROPIC_SUBSCRIPTION_AUTH_WARNING =
  "Anthropic subscription auth is active. Third-party harness usage draws from extra usage and is billed per token, not your Claude plan limits. Manage extra usage at https://claude.ai/settings/usage. Disable this warning in /settings.";

function isAnthropicSubscriptionAuthKey(apiKey: string | undefined): boolean {
  return typeof apiKey === "string" && apiKey.startsWith("sk-ant-oat");
}

function isUnknownModel(model: Model<Api> | undefined): boolean {
  return (
    !!model && model.provider === "unknown" && model.id === "unknown" && model.api === "unknown"
  );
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

function hasDefaultModelProvider(
  providerId: string,
): providerId is keyof typeof defaultModelPerProvider {
  return providerId in defaultModelPerProvider;
}

type LoginProviderCompletionOption = {
  id: string;
  name: string;
  authTypes: AuthSelectorProvider["authType"][];
};

const AUTH_TYPE_ORDER = { oauth: 0, api_key: 1 } satisfies Record<
  AuthSelectorProvider["authType"],
  number
>;

function createFuzzyAutocompleteItems<T>(
  items: T[],
  prefix: string,
  getSearchText: (item: T) => string,
  toAutocompleteItem: (item: T) => AutocompleteItem,
): AutocompleteItem[] | null {
  const filtered = fuzzyFilter(items, prefix, getSearchText);
  if (filtered.length === 0) return null;
  return filtered.map(toAutocompleteItem);
}

function getLoginProviderCompletionOptions(
  providerOptions: readonly AuthSelectorProvider[],
): LoginProviderCompletionOption[] {
  const byId = new Map<string, LoginProviderCompletionOption>();
  for (const provider of providerOptions) {
    const existing = byId.get(provider.id);
    if (existing) {
      if (!existing.authTypes.includes(provider.authType)) {
        existing.authTypes.push(provider.authType);
        existing.authTypes.sort((a, b) => AUTH_TYPE_ORDER[a] - AUTH_TYPE_ORDER[b]);
      }
      continue;
    }
    byId.set(provider.id, {
      id: provider.id,
      name: provider.name,
      authTypes: [provider.authType],
    });
  }
  return Array.from(byId.values()).toSorted((a, b) => a.name.localeCompare(b.name));
}

function getLoginProviderSearchText(provider: LoginProviderCompletionOption): string {
  const authTypes = provider.authTypes
    .map((authType) => `${authType} ${formatAuthSelectorProviderType(authType)}`)
    .join(" ");
  return `${provider.id} ${provider.name} ${authTypes}`;
}

function formatLoginProviderCompletionDescription(provider: LoginProviderCompletionOption): string {
  const authTypes = provider.authTypes.map(formatAuthSelectorProviderType).join("/");
  return provider.name === provider.id ? authTypes : `${provider.name} · ${authTypes}`;
}

/**
 * Settings seam over the permission ruleset store. Rulesets live next to the
 * SDK's approval machinery under `agentDir/permissions`; the directory is
 * created on first write, mirroring the SDK's remember path.
 */
function createSettingsPermissionsSeam(
  agentDir: string,
  onNotice: (message: string, level: "info" | "warning" | "error") => void,
): NonNullable<SettingsConfig["permissions"]> {
  const store = new PermissionRulesetStore({ directory: () => path.join(agentDir, "permissions") });
  return {
    listRulesets: () => store.list(),
    rules: (name) => store.load(name),
    addRule: (name, rule) => {
      fs.mkdirSync(path.join(agentDir, "permissions"), { recursive: true, mode: 0o700 });
      store.append(name, rule);
    },
    writeRules: (name, rules) => store.write(name, rules),
    onNotice,
  };
}

/**
 * Settings seam over the active profile's `statusline` block: reads the
 * effective block (global plus trusted project layer, like the HUD does) and
 * writes the whitelist back to the active global profile. Writes sanitize the
 * order so unknown ids never reach disk; `onRefresh` repaints the statusline
 * without a session reload when the host can.
 */
function createSettingsStatuslineSeam(
  agentDir: string,
  cwd: () => string,
  projectTrusted: () => boolean,
  onRefresh?: () => void,
): NonNullable<SettingsConfig["statusline"]> & {
  readonly statuslineSettings: () => StatuslineSettings;
} {
  const options = (): EffectiveProfileOptions => ({
    cwd: cwd(),
    agentDir,
    projectTrusted: projectTrusted(),
  });
  // Resolve the effective-profile options per call so cwd/project trust stay
  // live across the seam's lifetime (mirrors the extension runner's reader).
  const read = (key: string): Readonly<Record<string, unknown>> | undefined =>
    createScopedSettingsReader(options())(key);
  const write: ScopedSettingsUpdater = (key, update) =>
    createScopedSettingsUpdater(options())(key, update);
  return {
    profile: () => resolveProfileName(options()),
    order: () => {
      const block = read("statusline");
      const raw = block?.["order"];
      return Array.isArray(raw) ? (raw as readonly string[]) : [];
    },
    setOrder: (order) => {
      write("statusline", (current) => ({ ...current, order: sanitizeStatuslineOrder(order) }));
      onRefresh?.();
    },
    // Live settings snapshot for a fidelity-accurate statusline preview. Reads
    // the same effective block the HUD reads, so the preview matches reality.
    statuslineSettings: () => readStatuslineSettings(read("statusline")),
  };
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
}

/** Composer input after @file expansion, ready to be sent to the session. */
interface PendingUserPrompt {
  text: string;
  images: ImageContent[];
}

/**
 * Expand @file mentions in composer text into pinned file context.
 * Returns undefined when a mention cannot be pinned; errors are shown via the
 * given callback and the caller must keep the text in the composer (no send).
 * Slash commands route through extension/command machinery, so they pass through.
 * The cwd thunk is only invoked for non-slash text that may contain mentions.
 */
async function pinFileMentions(
  text: string,
  getCwd: () => string,
  showError: (message: string) => void,
): Promise<PendingUserPrompt | undefined> {
  if (text.startsWith("/")) {
    return { text, images: [] };
  }

  const expansion = await expandFileMentions(text, { cwd: getCwd() });
  if (!expansion.ok) {
    for (const error of expansion.errors) {
      showError(`could not pin ${error.mention}: ${error.message}`);
    }
    return undefined;
  }

  return { text: expansion.text, images: expansion.images };
}

/**
 * Query a single tmux option via `tmux show -gv`. Resolves undefined on
 * timeout, spawn failure, or non-zero exit so startup never blocks on tmux.
 */
function runTmuxShow(option: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const proc = spawn("tmux", ["show", "-gv", option], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    let settled = false;
    const finish = (value: string | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => {
      proc.kill();
      finish(undefined);
    }, 2000);

    proc.stdout?.on("data", (data) => {
      stdout += data.toString();
    });
    proc.on("error", () => {
      clearTimeout(timer);
      finish(undefined);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      finish(code === 0 ? stdout.trim() : undefined);
    });
  });
}

/** No-op SIGINT handler while the TUI is suspended in the background. */
function ignoreSigint(): void {}

/** Border color for the transient reload progress box. */
function borderColor(s: string): string {
  return theme.fg("border", s);
}

export class InteractiveMode {
  private static customSurfaceTransactions(): CustomSurfaceTransactionMethods {
    const prototype = InteractiveMode.prototype;
    return {
      getCustomSurfaceMounts() {
        return prototype.getCustomSurfaceMounts.call(this);
      },
      captureCustomSurfaceEditorSnapshot() {
        return prototype.captureCustomSurfaceEditorSnapshot.call(this);
      },
      restoreCustomSurfaceEditor(mount, failures) {
        prototype.restoreCustomSurfaceEditor.call(this, mount, failures);
      },
      disposeCustomSurfaceComponent(mount, failures) {
        prototype.disposeCustomSurfaceComponent.call(this, mount, failures);
      },
      cleanupCustomSurface(mount) {
        return prototype.cleanupCustomSurface.call(this, mount);
      },
      reportCustomSurfaceCleanupFailures(failures) {
        prototype.reportCustomSurfaceCleanupFailures.call(this, failures);
      },
      resolveCustomSurface(mount, result) {
        prototype.resolveCustomSurface.call(this, mount, result);
      },
      rejectCustomSurface(mount, reason) {
        prototype.rejectCustomSurface.call(this, mount, reason);
      },
      attachCustomSurface(mount, component, options) {
        prototype.attachCustomSurface.call(this, mount, component, options);
      },
    };
  }

  private runtimeHost: AgentSessionRuntime;
  private ui: TUI;
  private viewport: ViewportLayout;
  private viewportLeading: Container;
  private viewportTrailing: Container;
  private loadedResourcesContainer: Container;
  private homeSurface: HomeSurfaceComponent;
  private startupDiagnosticsInbox: StartupDiagnosticsInboxComponent;
  private startupDiagnostics = new Map<string, StartupDiagnostic>();
  private chatContainer: Container;
  private pendingMessagesContainer: Container;
  private statusContainer: Container;
  private defaultEditor: ComposerEditor;
  private editor: EditorComponent;
  private editorComponentFactory: EditorFactory | undefined;
  private autocompleteProvider: AutocompleteProvider | undefined;
  private autocompleteProviderWrappers: AutocompleteProviderFactory[] = [];
  private fdPath: string | undefined;
  private editorContainer: Container;
  private footer: FooterComponent;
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

  // Status line tracking (for mutating immediately-sequential status updates)
  private lastStatusSpacer: Spacer | undefined = undefined;
  private lastStatusText: Text | undefined = undefined;

  // Streaming message tracking
  private streamingComponent: AssistantMessageComponent | undefined = undefined;
  private streamingMessage: AssistantMessage | undefined = undefined;

  // Tool execution tracking: toolCallId -> component
  private pendingTools = new Map<string, ToolExecutionComponent>();

  // Tool output expansion state
  private toolOutputExpanded = false;

  // Thinking block visibility state
  private hideThinkingBlock = false;
  private outputPad = 1;

  // Skill commands: command name -> skill file path
  private skillCommands = new Map<string, string>();

  // Agent subscription unsubscribe function
  private unsubscribe: (() => void) | undefined = undefined;
  private signalCleanupHandlers: Array<() => void> = [];
  /** True while suspended via Ctrl+Z: stands the SIGINT shutdown handler down. */
  private sigintSuspended = false;

  // Track if editor is in bash mode (text starts with !)
  private isBashMode = false;

  // Track current bash execution component
  private bashComponent: BashExecutionComponent | undefined = undefined;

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
  private extensionSelector: ExtensionSelectorComponent | undefined = undefined;
  private extensionInput: ExtensionInputComponent | undefined = undefined;
  private extensionEditor: ExtensionEditorComponent | undefined = undefined;
  private extensionTerminalInputUnsubscribers = new Set<() => void>();
  private activeCustomEditorSurface: CustomSurfaceMount | undefined = undefined;

  // Extension widgets (components rendered above/below the editor)
  private extensionWidgetsAbove = new Map<string, Component & { dispose?(): void }>();
  private extensionWidgetsBelow = new Map<string, Component & { dispose?(): void }>();
  private widgetContainerAbove!: Container;
  private widgetContainerBelow!: Container;

  // Custom footer from extension (undefined = use built-in footer)
  private customFooter: (Component & { dispose?(): void }) | undefined = undefined;

  // Header container that holds the built-in or custom header
  private headerContainer: Container;

  // Built-in header (logo + keybinding hints + changelog)
  private builtInHeader: Component | undefined = undefined;

  // Custom header from extension (undefined = use built-in header)
  private customHeader: (Component & { dispose?(): void }) | undefined = undefined;

  private options: InteractiveModeOptions;
  private autoTrustOnReloadCwd: string | undefined;
  private themeController: InteractiveThemeController;
  private readonly motion: MotionRuntime;
  private readonly now: () => number;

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
      },
      (action) => this.openHomeAction(action),
    );
    this.startupDiagnosticsInbox = new StartupDiagnosticsInboxComponent([], {
      onAction: (diagnostic) => this.openStartupDiagnostic(diagnostic),
    });
    this.chatContainer = new TranscriptComponent({
      // Notice rows never reach here: TranscriptComponent.openRow filters them.
      onOpen: ({ row }) => {
        this.ui.showOverlay(row.component, { fullscreen: true, pointerPolicy: "full" });
      },
    });
    this.pendingMessagesContainer = new Container();
    this.statusContainer = new Container();
    this.widgetContainerAbove = new Container();
    this.widgetContainerBelow = new Container();
    this.keybindings = KeybindingsManager.create();
    setKeybindings(this.keybindings);
    const editorPaddingX = this.settingsManager.getEditorPaddingX();
    const autocompleteMaxVisible = this.settingsManager.getAutocompleteMaxVisible();
    this.defaultEditor = new ComposerEditor(this.ui, getEditorTheme(), this.keybindings, {
      paddingX: editorPaddingX,
      autocompleteMaxVisible,
    });
    this.editor = this.defaultEditor;
    this.editorContainer = new Container();
    this.editorContainer.addChild(this.editor as Component);
    this.configureCancellation();
    this.footerDataProvider = new FooterDataProvider(
      this.sessionManager.getCwd(),
      options.getNativeSelectionStatuses,
      options.getToolResolutionStatuses,
    );
    this.footer = new FooterComponent(this.session, this.footerDataProvider);
    this.footer.setAutoCompactEnabled(this.session.autoCompactionEnabled);
    this.viewportTrailing = new Container();
    this.viewportTrailing.addChild(this.pendingMessagesContainer);
    this.viewportTrailing.addChild(this.statusContainer);
    this.viewportTrailing.addChild(this.widgetContainerAbove);
    this.viewportTrailing.addChild(this.editorContainer);
    this.viewportTrailing.addChild(this.widgetContainerBelow);
    this.viewportTrailing.addChild(this.footer);
    this.viewport = new ViewportLayout(
      this.viewportLeading,
      this.chatContainer,
      this.viewportTrailing,
    );
    this.ui.setApplicationViewport(true);

    // Load hide thinking block setting
    this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
    this.outputPad = this.settingsManager.getOutputPad();

    // Register themes from resource loader and initialize
    setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
    this.themeController = new InteractiveThemeController(
      this.ui,
      this.settingsManager,
      (message) => this.showError(message),
      () => this.updateEditorBorderColor(),
    );
    this.ui.setLinePainter((line, width) => theme.surface("canvasBg", line, width));
  }

  private configureCancellation(): void {
    this.ui.setCancelKeyMatcher((data) => this.keybindings.matches(data, "app.interrupt"));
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

  private getAutocompleteSourceTag(sourceInfo?: SourceInfo): string | undefined {
    if (!sourceInfo) {
      return undefined;
    }

    const scopePrefix =
      sourceInfo.scope === "user" ? "u" : sourceInfo.scope === "project" ? "p" : "t";
    const source = sourceInfo.source.trim();

    if (source === "auto" || source === "local" || source === "cli") {
      return scopePrefix;
    }

    if (source.startsWith("npm:")) {
      return `${scopePrefix}:${source}`;
    }

    const gitSource = parseGitUrl(source);
    if (gitSource) {
      const ref = gitSource.ref ? `@${gitSource.ref}` : "";
      return `${scopePrefix}:git:${gitSource.host}/${gitSource.path}${ref}`;
    }

    return scopePrefix;
  }

  private getBuiltInCommandConflictDiagnostics(
    extensionRunner: ExtensionRunner,
  ): ResourceDiagnostic[] {
    const builtinNames = new Set([
      ...BUILTIN_SLASH_COMMANDS.map((command) => command.name),
      ...BUILTIN_SLASH_COMMAND_ALIASES.map((alias) => alias.name),
    ]);
    return extensionRunner
      .getRegisteredCommands()
      .filter((command) => builtinNames.has(command.name))
      .map((command) => ({
        type: "warning" as const,
        message:
          command.invocationName === command.name
            ? `Extension command '/${command.name}' conflicts with built-in interactive command. Skipping in autocomplete.`
            : `Extension command '/${command.name}' conflicts with built-in interactive command. Available as '/${command.invocationName}'.`,
        path: command.sourceInfo.path,
      }));
  }

  private createBaseAutocompleteProvider(): AutocompleteProvider {
    // Define commands for autocomplete
    const slashCommands: PaletteSlashCommand[] = BUILTIN_SLASH_COMMANDS.map((command) => {
      const aliases = getSlashCommandAliasNames(command.name);
      return {
        candidate: {
          kind: "command",
          id: `core:${command.name}`,
          displayLabel: command.name,
          invocationText: command.name,
          source: "core",
          ...(aliases.length === 0 ? {} : { aliases }),
          ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
          ...(command.description ? { inlineHint: command.description } : {}),
        },
      };
    });

    const modelCommand = slashCommands.find(
      (command) => command.candidate.invocationText === "model",
    );
    if (modelCommand) {
      modelCommand.getArgumentCompletions = async (
        prefix: string,
      ): Promise<AutocompleteItem[] | null> => {
        const models = await this.session.modelRuntime.getAvailable();

        if (models.length === 0) return null;

        // Create items with provider/id format
        const items = models.map((m) => ({
          id: m.id,
          provider: m.provider,
          name: m.name,
          label: `${m.provider}/${m.id}`,
        }));

        return createFuzzyAutocompleteItems(items, prefix, getModelSearchText, (item) => ({
          value: item.label,
          label: item.id,
          description: item.provider,
        }));
      };
    }

    const loginCommand = slashCommands.find(
      (command) => command.candidate.invocationText === "login",
    );
    if (loginCommand) {
      loginCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
        const providers = getLoginProviderCompletionOptions(this.getLoginProviderOptions());
        return createFuzzyAutocompleteItems(
          providers,
          prefix,
          getLoginProviderSearchText,
          (provider) => ({
            value: provider.id,
            label: provider.id,
            description: formatLoginProviderCompletionDescription(provider),
          }),
        );
      };
    }

    const effortCommand = slashCommands.find(
      (command) => command.candidate.invocationText === "effort",
    );
    if (effortCommand) {
      effortCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null =>
        effortArgumentCompletions(prefix);
    }

    const profileRoute: PaletteSlashCommand = {
      candidate: {
        kind: "command",
        id: "core:profile-route",
        displayLabel: "profile",
        invocationText: "profile",
        source: "core",
        argumentHint: "<name>",
      },
      hiddenFromCommandPalette: true,
      getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
        const names = listProfileNames(this.runtimeHost.services.agentDir)
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({
            value: name,
            label: name,
            description: "switch profile and reload",
          }));
        return names.length === 0 ? null : names;
      },
    };

    // Convert prompt templates to SlashCommand format for autocomplete
    const templateCommands: PaletteSlashCommand[] = this.session.promptTemplates.map((cmd) => ({
      candidate: {
        kind: "command",
        id: `template:${cmd.name}`,
        displayLabel: cmd.name,
        invocationText: cmd.name,
        source: this.getAutocompleteSourceTag(cmd.sourceInfo) ?? "template",
        ...(cmd.argumentHint ? { argumentHint: cmd.argumentHint } : {}),
        ...(cmd.description ? { inlineHint: cmd.description } : {}),
      },
    }));

    // Convert extension commands to SlashCommand format
    const builtinCommandNames = new Set([
      ...slashCommands.map((command) => command.candidate.invocationText),
      profileRoute.candidate.invocationText,
      ...BUILTIN_SLASH_COMMAND_ALIASES.map((command) => command.name),
    ]);
    const extensionCommands: PaletteSlashCommand[] = this.session.extensionRunner
      .getRegisteredCommands()
      .filter((cmd) => !builtinCommandNames.has(cmd.name) && cmd.name !== "provider")
      .map((cmd) => ({
        candidate: {
          kind: "extension",
          id: `extension:${cmd.sourceInfo.path}:${cmd.invocationName}`,
          displayLabel: cmd.invocationName,
          invocationText: cmd.invocationName,
          source: this.getAutocompleteSourceTag(cmd.sourceInfo) ?? "extension",
          ...(cmd.disabled ? { disabled: true } : {}),
          ...(cmd.disabledRemedy ? { disabledRemedy: cmd.disabledRemedy } : {}),
          ...(cmd.description ? { inlineHint: cmd.description } : {}),
        },
        ...(cmd.getArgumentCompletions === undefined
          ? {}
          : { getArgumentCompletions: cmd.getArgumentCompletions }),
      }));

    // Build skill commands from session.skills (if enabled)
    this.skillCommands.clear();
    const skillCommandList: PaletteSlashCommand[] = [];
    if (this.settingsManager.getEnableSkillCommands()) {
      for (const skill of this.session.resourceLoader.getSkills().skills) {
        const commandName = `skill:${skill.name}`;
        this.skillCommands.set(commandName, skill.filePath);
        skillCommandList.push({
          candidate: {
            kind: "extension",
            id: `skill:${skill.filePath}`,
            displayLabel: commandName,
            invocationText: commandName,
            source: this.getAutocompleteSourceTag(skill.sourceInfo) ?? "skill",
            ...(skill.description ? { inlineHint: skill.description } : {}),
          },
        });
      }
    }

    return new CombinedAutocompleteProvider(
      [
        ...slashCommands,
        profileRoute,
        ...templateCommands,
        ...extensionCommands,
        ...skillCommandList,
      ],
      this.sessionManager.getCwd(),
      this.fdPath,
    );
  }

  private setupAutocompleteProvider(): void {
    let provider = this.createBaseAutocompleteProvider();
    const triggerCharacters: string[] = [];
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
      preloadSynthrynLogo(),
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
      this.updateEditorBorderColor();
      this.ui.requestRender();
    });

    // Set up git branch watcher (uses provider instead of footer)
    this.footerDataProvider.onBranchChange(() => {
      this.ui.requestRender();
    });

    // Initialize available provider count for footer display
    await this.updateAvailableProviderCount();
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

    if (!process.env["SYPI_OFFLINE"]) {
      void this.session.modelRuntime
        .refresh()
        .then(() => this.updateAvailableProviderCount())
        .catch(() => {});
    }

    // Check tmux keyboard setup asynchronously
    void this.checkTmuxKeyboardSetup().then((warning) => {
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

  private async checkTmuxKeyboardSetup(): Promise<string | undefined> {
    if (!process.env["TMUX"]) return undefined;

    const [extendedKeys, extendedKeysFormat] = await Promise.all([
      runTmuxShow("extended-keys"),
      runTmuxShow("extended-keys-format"),
    ]);

    // If we couldn't query tmux (timeout, sandbox, etc.), don't warn
    if (extendedKeys === undefined) return undefined;

    if (extendedKeys !== "on" && extendedKeys !== "always") {
      return "tmux extended-keys is off. Modified Enter keys may not work. Add `set -g extended-keys on` to ~/.tmux.conf and restart tmux.";
    }

    if (extendedKeysFormat === "xterm") {
      return "tmux extended-keys-format is xterm. SyPi works best with csi-u. Add `set -g extended-keys-format csi-u` to ~/.tmux.conf and restart tmux.";
    }

    return undefined;
  }

  private getMarkdownThemeWithSettings(): MarkdownTheme {
    return {
      ...getMarkdownTheme(),
      codeBlockIndent: this.settingsManager.getCodeBlockIndent(),
    };
  }

  // =========================================================================
  // Extension System
  // =========================================================================

  private formatDisplayPath(p: string): string {
    const home = os.homedir();
    let result = p;

    // Replace home directory with ~
    if (result.startsWith(home)) {
      result = `~${result.slice(home.length)}`;
    }

    return result;
  }

  private setStartupDiagnostic(diagnostic: StartupDiagnostic): void {
    this.startupDiagnostics.set(diagnostic.id, diagnostic);
    this.renderStartupSurface();
  }

  private clearStartupDiagnostic(id: string): void {
    if (!this.startupDiagnostics.delete(id)) return;
    this.renderStartupSurface();
  }

  private replaceResourceDiagnostics(diagnostics: readonly StartupDiagnostic[]): void {
    for (const id of this.startupDiagnostics.keys()) {
      if (id.startsWith("resource:")) this.startupDiagnostics.delete(id);
    }
    for (const diagnostic of diagnostics) {
      this.startupDiagnostics.set(diagnostic.id, diagnostic);
    }
  }

  private renderStartupSurface(): void {
    const skills = this.session.resourceLoader.getSkills().skills;
    const model = this.session.model;
    this.homeSurface.setFacts({
      version: this.version,
      profile: this.session.getActiveProfileName(),
      model: model && !isUnknownModel(model) ? model.id : "choose model",
      skillCount: skills.length,
      diagnosticCount: this.startupDiagnostics.size,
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

  private collectResourceDiagnostics(): StartupDiagnostic[] {
    const resourceDiagnostics: ResourceDiagnostic[] = [
      ...this.session.resourceLoader.getSkills().diagnostics,
      ...this.session.resourceLoader.getPrompts().diagnostics,
      ...this.session.resourceLoader.getThemes().diagnostics,
      ...this.session.resourceLoader.getExtensions().errors.map((error) => ({
        type: "error" as const,
        message: error.error,
        path: error.path,
      })),
      ...this.session.extensionRunner.getCommandDiagnostics(),
      ...this.getBuiltInCommandConflictDiagnostics(this.session.extensionRunner),
      ...this.session.extensionRunner.getShortcutDiagnostics(),
    ];
    return resourceDiagnostics.map((diagnostic, index) => ({
      id: `resource:${index}:${diagnostic.path ?? "global"}:${diagnostic.message}`,
      severity: diagnostic.type === "error" ? ("error" as const) : ("warning" as const),
      summary: diagnostic.path ? "resource needs review" : "startup resource needs review",
      detail: diagnostic.path
        ? `${diagnostic.message} (${this.formatDisplayPath(diagnostic.path)})`
        : diagnostic.message,
      action: { id: "command:/doctor", label: "run doctor" },
    }));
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

  private showLoadedResources(options?: {
    extensions?: Array<{ path: string; sourceInfo?: SourceInfo }>;
    force?: boolean;
    showDiagnosticsWhenQuiet?: boolean;
  }): void {
    void options;
    this.replaceResourceDiagnostics(this.collectResourceDiagnostics());
    this.renderStartupSurface();
  }

  /**
   * Initialize the extension system with TUI-based UI context.
   */
  private async bindCurrentSessionExtensions(): Promise<void> {
    const uiContext = this.createExtensionUIContext();
    this.statuslineHooks = createStatuslineLiveHooks({
      exec: (command, args, options) =>
        execCommand(command, args, this.sessionManager.getCwd(), options),
    });
    this.session.extensionRunner.setCoreStatuslineLiveHooks(this.statuslineHooks);
    await this.session.bindExtensions({
      uiContext,
      mode: "tui",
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
        this.showExtensionError(error.extensionPath, error.error, error.stack);
      },
    });

    setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
    this.setupAutocompleteProvider();

    const extensionRunner = this.session.extensionRunner;
    this.setupExtensionShortcuts(extensionRunner);
    this.showLoadedResources({ force: false, showDiagnosticsWhenQuiet: true });
  }

  private applyRuntimeSettings(): void {
    configureHttpDispatcher(this.settingsManager.getHttpIdleTimeoutMs());
    this.footer.setSession(this.session);
    this.footer.setAutoCompactEnabled(this.session.autoCompactionEnabled);
    this.footerDataProvider.setCwd(this.sessionManager.getCwd());
    this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
    this.outputPad = this.settingsManager.getOutputPad();
    this.ui.setShowHardwareCursor(this.settingsManager.getShowHardwareCursor());
    const clearOnShrink = this.settingsManager.getClearOnShrink();
    this.ui.setClearOnShrink(clearOnShrink);
    if (!clearOnShrink && !this.activeStatusIndicator) {
      this.statusContainer.clear();
    }
    const editorPaddingX = this.settingsManager.getEditorPaddingX();
    const autocompleteMaxVisible = this.settingsManager.getAutocompleteMaxVisible();
    this.defaultEditor.setPaddingX(editorPaddingX);
    this.defaultEditor.setAutocompleteMaxVisible(autocompleteMaxVisible);
    this.defaultEditor.setQueueActive(this.session.isStreaming || this.session.isCompacting);
    if (this.editor !== this.defaultEditor) {
      this.editor.setPaddingX?.(editorPaddingX);
      this.editor.setAutocompleteMaxVisible?.(autocompleteMaxVisible);
    }
  }

  private async rebindCurrentSession(options: { renderBeforeBind?: boolean } = {}): Promise<void> {
    const session = this.session;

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

    await this.updateAvailableProviderCount();
    this.updateEditorBorderColor();
    this.updateTerminalTitle();
  }

  private async handleFatalRuntimeError(prefix: string, error: unknown): Promise<never> {
    const message = error instanceof Error ? error.message : String(error);
    this.showError(`${prefix}: ${message}`);
    stopThemeWatcher();
    this.stop();
    process.exit(1);
  }

  private renderCurrentSessionState(): void {
    this.loadedResourcesContainer.clear();
    this.chatContainer.clear();
    this.pendingMessagesContainer.clear();
    this.compactionQueuedMessages = [];
    this.streamingComponent = undefined;
    this.streamingMessage = undefined;
    this.pendingTools.clear();
    this.renderInitialMessages();
  }

  /**
   * Get a registered tool definition by name (for custom rendering).
   */
  private getRegisteredToolDefinition(toolName: string) {
    return this.session.getToolDefinition(toolName);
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

  private setWorkingVisible(visible: boolean): void {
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
    if (this.extensionSelector) {
      this.hideExtensionSelector();
    }
    if (this.extensionInput) {
      this.hideExtensionInput();
    }
    if (this.extensionEditor) {
      this.hideExtensionEditor();
    }
    this.clearExtensionTerminalInputListeners();
    this.setExtensionFooter(undefined);
    this.setExtensionHeader(undefined);
    this.clearExtensionWidgets();
    this.footerDataProvider.clearExtensionStatuses();
    this.footer.invalidate();
    this.autocompleteProviderWrappers = [];
    this.setCustomEditorComponent(undefined);
    this.setupAutocompleteProvider();
    delete this.defaultEditor.onExtensionShortcut;
    this.updateTerminalTitle();
    this.workingMessage = undefined;
    this.workingVisible = true;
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
   * Set a custom footer component, or restore the built-in footer.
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
    // Dispose existing custom footer
    if (this.customFooter?.dispose) {
      this.customFooter.dispose();
    }

    // Remove current footer from UI
    if (this.customFooter) {
      this.ui.removeChild(this.customFooter);
    } else {
      this.ui.removeChild(this.footer);
    }

    if (factory) {
      // Create and add custom footer, passing the data provider
      this.customFooter = factory(this.ui, theme, this.footerDataProvider);
      this.ui.addChild(this.customFooter);
    } else {
      // Restore built-in footer
      this.customFooter = undefined;
      this.ui.addChild(this.footer);
    }

    this.ui.requestRender();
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
    const unsubscribe = this.ui.addInputListener(handler);
    this.extensionTerminalInputUnsubscribers.add(unsubscribe);
    return () => {
      unsubscribe();
      this.extensionTerminalInputUnsubscribers.delete(unsubscribe);
    };
  }

  private clearExtensionTerminalInputListeners(): void {
    for (const unsubscribe of this.extensionTerminalInputUnsubscribers) {
      unsubscribe();
    }
    this.extensionTerminalInputUnsubscribers.clear();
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
        select: ui.select,
        confirm: ui.confirm,
        input: ui.input,
        notify: ui.notify,
      },
    };
  }

  private createExtensionUIContext(): ExtensionUIContext {
    const readUsageSnapshot = createRuntimeUsageSnapshotReader({
      agentDir: this.runtimeHost.services.agentDir,
      modelRuntime: this.runtimeHost.services.modelRuntime,
    });
    const boardHost: OverlayHost = {
      custom: <T>(
        factory: OverlayFactory<T>,
        options?: OverlayHostOptions & { overlay?: boolean },
      ) => this.showExtensionCustom<T>(factory, options),
    };
    return {
      select: (title, options, opts) => this.showExtensionSelector(title, options, opts),
      confirm: (title, message, opts) => this.showExtensionConfirm(title, message, opts),
      input: (title, placeholder, opts) => this.showExtensionInput(title, placeholder, opts),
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
      custom: (factory, options) => this.showExtensionCustom(factory, options),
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
      editor: (title, prefill) => this.showExtensionEditor(title, prefill),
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

  /**
   * Show a selector for extensions.
   */
  private showExtensionSelector(
    title: string,
    options: string[],
    opts?: ExtensionUIDialogOptions,
  ): Promise<string | undefined> {
    return new Promise((resolve) => {
      if (opts?.signal?.aborted) {
        resolve(undefined);
        return;
      }

      const onAbort = () => {
        this.hideExtensionSelector();
        resolve(undefined);
      };
      opts?.signal?.addEventListener("abort", onAbort, { once: true });

      this.extensionSelector = new ExtensionSelectorComponent(
        title,
        options,
        (option) => {
          opts?.signal?.removeEventListener("abort", onAbort);
          this.hideExtensionSelector();
          resolve(option);
        },
        () => {
          opts?.signal?.removeEventListener("abort", onAbort);
          this.hideExtensionSelector();
          resolve(undefined);
        },
        {
          tui: this.ui,
          ...(opts?.timeout === undefined ? {} : { timeout: opts.timeout }),
          onToggleToolsExpanded: () => this.toggleToolOutputExpansion(),
        },
      );

      this.editorContainer.clear();
      this.editorContainer.addChild(this.extensionSelector);
      this.ui.setFocus(this.extensionSelector);
      this.ui.requestRender();
    });
  }

  /**
   * Hide the extension selector.
   */
  private hideExtensionSelector(): void {
    this.extensionSelector?.dispose();
    this.editorContainer.clear();
    this.editorContainer.addChild(this.editor);
    this.extensionSelector = undefined;
    this.ui.setFocus(this.editor);
    this.ui.requestRender();
  }

  /**
   * Show a confirmation dialog for extensions.
   */
  private async showExtensionConfirm(
    title: string,
    message: string,
    opts?: ExtensionUIDialogOptions,
  ): Promise<boolean> {
    const result = await this.showExtensionSelector(`${title}\n${message}`, ["Yes", "No"], opts);
    return result === "Yes";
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

  /**
   * Show a text input for extensions.
   */
  private showExtensionInput(
    title: string,
    placeholder?: string,
    opts?: ExtensionUIDialogOptions,
  ): Promise<string | undefined> {
    return new Promise((resolve) => {
      if (opts?.signal?.aborted) {
        resolve(undefined);
        return;
      }

      const onAbort = () => {
        this.hideExtensionInput();
        resolve(undefined);
      };
      opts?.signal?.addEventListener("abort", onAbort, { once: true });

      this.extensionInput = new ExtensionInputComponent(
        title,
        placeholder,
        (value) => {
          opts?.signal?.removeEventListener("abort", onAbort);
          this.hideExtensionInput();
          resolve(value);
        },
        () => {
          opts?.signal?.removeEventListener("abort", onAbort);
          this.hideExtensionInput();
          resolve(undefined);
        },
        { tui: this.ui, ...(opts?.timeout === undefined ? {} : { timeout: opts.timeout }) },
      );

      this.editorContainer.clear();
      this.editorContainer.addChild(this.extensionInput);
      this.ui.setFocus(this.extensionInput);
      this.ui.requestRender();
    });
  }

  /**
   * Hide the extension input.
   */
  private hideExtensionInput(): void {
    this.extensionInput?.dispose();
    this.editorContainer.clear();
    this.editorContainer.addChild(this.editor);
    this.extensionInput = undefined;
    this.ui.setFocus(this.editor);
    this.ui.requestRender();
  }

  /**
   * Show a multi-line editor for extensions (with Ctrl+G support).
   */
  private showExtensionEditor(title: string, prefill?: string): Promise<string | undefined> {
    return new Promise((resolve) => {
      this.extensionEditor = new ExtensionEditorComponent(
        this.ui,
        this.keybindings,
        title,
        prefill,
        (value) => {
          this.hideExtensionEditor();
          resolve(value);
        },
        () => {
          this.hideExtensionEditor();
          resolve(undefined);
        },
        undefined,
        this.settingsManager.getExternalEditorCommand(),
      );

      this.editorContainer.clear();
      this.editorContainer.addChild(this.extensionEditor);
      this.ui.setFocus(this.extensionEditor);
      this.ui.requestRender();
    });
  }

  /**
   * Hide the extension editor.
   */
  private hideExtensionEditor(): void {
    this.editorContainer.clear();
    this.editorContainer.addChild(this.editor);
    this.extensionEditor = undefined;
    this.ui.setFocus(this.editor);
    this.ui.requestRender();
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
    editor.setPaddingX?.(this.defaultEditor.getPaddingX());
    editor.setAutocompleteMaxVisible?.(this.defaultEditor.getAutocompleteMaxVisible());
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
    if (type === "error") {
      this.showError(message);
    } else if (type === "warning") {
      this.showWarning(message);
    } else {
      this.showStatus(message);
    }
  }

  private getCustomSurfaceMounts(): Set<CustomSurfaceMount> {
    const state = this as unknown as { customSurfaceMounts?: Set<CustomSurfaceMount> };
    state.customSurfaceMounts ??= new Set<CustomSurfaceMount>();
    return state.customSurfaceMounts;
  }

  private captureCustomSurfaceEditorSnapshot(): CustomSurfaceEditorSnapshot {
    const children = [...this.editorContainer.children];
    const activeComponent = this.activeCustomEditorSurface?.component;
    const capturedDraft = this.editor.captureDraftSnapshot?.();
    const editorText = this.editor.getText();
    return {
      editor: this.editor,
      draft:
        capturedDraft ??
        Object.freeze({
          text: editorText,
          expandedText: this.editor.getExpandedText?.() ?? editorText,
          cursor: Object.freeze({ line: 0, col: editorText.length }),
          pasteReferences: Object.freeze([]),
        }),
      children,
      focus: activeComponent ?? children.at(-1) ?? (this.editor as Component),
    };
  }

  private restoreCustomSurfaceEditor(mount: CustomSurfaceMount, failures: unknown[]): void {
    if (this.activeCustomEditorSurface !== mount) return;

    let previous = mount.previousEditorSurface;
    while (previous !== undefined && previous.settlement !== "pending") {
      previous = previous.previousEditorSurface;
    }

    if (previous?.component) {
      this.activeCustomEditorSurface = previous;
      try {
        this.editorContainer.clear();
        this.editorContainer.addChild(previous.component);
        this.ui.setFocus(previous.component);
        this.ui.requestRender();
      } catch (error: unknown) {
        failures.push(error);
      }
      return;
    }

    this.activeCustomEditorSurface = undefined;
    try {
      this.editorContainer.clear();
      for (const child of mount.editorRestoreSnapshot.children) {
        this.editorContainer.addChild(child);
      }
      if (mount.editorRestoreSnapshot.children.length === 0) {
        this.editorContainer.addChild(this.editor as Component);
      }
      if (this.editor === mount.editorRestoreSnapshot.editor) {
        const onChange = this.editor.onChange;
        delete this.editor.onChange;
        try {
          if (this.editor.restoreDraftSnapshot) {
            this.editor.restoreDraftSnapshot(mount.editorRestoreSnapshot.draft);
          } else {
            this.editor.setText(mount.editorRestoreSnapshot.draft.expandedText);
          }
        } finally {
          if (onChange === undefined) delete this.editor.onChange;
          else this.editor.onChange = onChange;
        }
      }
      this.ui.setFocus(mount.editorRestoreSnapshot.focus);
      this.ui.requestRender();
    } catch (error: unknown) {
      failures.push(error);
    }
  }

  private disposeCustomSurfaceComponent(mount: CustomSurfaceMount, failures: unknown[]): void {
    if (mount.componentDisposed || !mount.component) return;
    mount.componentDisposed = true;
    try {
      mount.component.dispose?.();
    } catch (error: unknown) {
      failures.push(error);
    }
  }

  private cleanupCustomSurface(mount: CustomSurfaceMount): unknown[] {
    const failures: unknown[] = [];
    if (mount.cleanupStarted) {
      InteractiveMode.customSurfaceTransactions().disposeCustomSurfaceComponent.call(
        this,
        mount,
        failures,
      );
      return failures;
    }

    mount.cleanupStarted = true;
    InteractiveMode.customSurfaceTransactions().getCustomSurfaceMounts.call(this).delete(mount);
    if (mount.overlayHandle) {
      try {
        mount.overlayHandle.hide();
      } catch (error: unknown) {
        failures.push(error);
      }
    }
    if (!mount.overlay) {
      InteractiveMode.customSurfaceTransactions().restoreCustomSurfaceEditor.call(
        this,
        mount,
        failures,
      );
    }
    InteractiveMode.customSurfaceTransactions().disposeCustomSurfaceComponent.call(
      this,
      mount,
      failures,
    );
    return failures;
  }

  private reportCustomSurfaceCleanupFailures(failures: readonly unknown[]): void {
    for (const failure of failures) {
      const message = failure instanceof Error ? failure.message : String(failure);
      this.showWarning(`extension ui: custom surface cleanup failed: ${message}`);
    }
  }

  private resolveCustomSurface(mount: CustomSurfaceMount, result: unknown): void {
    if (mount.settlement !== "pending") return;
    mount.settlement = "resolved";
    const transactions = InteractiveMode.customSurfaceTransactions();
    const failures = transactions.cleanupCustomSurface.call(this, mount);
    mount.resolve(result);
    transactions.reportCustomSurfaceCleanupFailures.call(this, failures);
  }

  private rejectCustomSurface(mount: CustomSurfaceMount, reason: unknown): void {
    if (mount.settlement !== "pending") return;
    mount.settlement = "rejected";
    const transactions = InteractiveMode.customSurfaceTransactions();
    const failures = transactions.cleanupCustomSurface.call(this, mount);
    mount.reject(reason);
    transactions.reportCustomSurfaceCleanupFailures.call(this, failures);
  }

  private cancelCustomSurfaceMounts(): void {
    const transactions = InteractiveMode.customSurfaceTransactions();
    for (const mount of Array.from(transactions.getCustomSurfaceMounts.call(this))) {
      transactions.resolveCustomSurface.call(this, mount, undefined);
    }
  }

  private attachCustomSurface(
    mount: CustomSurfaceMount,
    component: Component,
    options: CustomSurfaceOptions | undefined,
  ): void {
    // The package adapter implements Component, but its legacy declaration exposes optional accessors as undefined.
    const mountedComponent = adaptTuiEventAuthority(component) as unknown as Component;
    mount.component = mountedComponent;
    if (mount.settlement !== "pending") {
      const transactions = InteractiveMode.customSurfaceTransactions();
      transactions.reportCustomSurfaceCleanupFailures.call(
        this,
        transactions.cleanupCustomSurface.call(this, mount),
      );
      return;
    }

    try {
      if (mount.overlay) {
        const resolveOptions = (): OverlayOptions | undefined => {
          if (options?.overlayOptions) {
            return typeof options.overlayOptions === "function"
              ? options.overlayOptions()
              : options.overlayOptions;
          }
          const width = (component as { width?: number }).width;
          return width ? { width } : undefined;
        };
        const handle = this.ui.showOverlay(mountedComponent, resolveOptions());
        mount.overlayHandle = handle;
        options?.onHandle?.(handle);
      } else {
        this.activeCustomEditorSurface = mount;
        this.editorContainer.clear();
        this.editorContainer.addChild(mountedComponent);
        this.ui.setFocus(mountedComponent);
        this.ui.requestRender();
      }
    } catch (error: unknown) {
      InteractiveMode.customSurfaceTransactions().rejectCustomSurface.call(this, mount, error);
    }
  }

  /** Show a custom component with keyboard focus. Overlay mode renders on top of existing content. */
  private showExtensionCustom<T>(
    factory: (
      tui: TUI,
      theme: Theme,
      keybindings: KeybindingsManager,
      done: (result: T) => void,
    ) => Component | Promise<Component>,
    options?: CustomSurfaceOptions,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const transactions = InteractiveMode.customSurfaceTransactions();
      const editorSnapshot = transactions.captureCustomSurfaceEditorSnapshot.call(this);
      const previousEditorSurface = this.activeCustomEditorSurface;
      const mount: CustomSurfaceMount = {
        overlay: options?.overlay ?? false,
        editorSnapshot,
        editorRestoreSnapshot: previousEditorSurface?.editorRestoreSnapshot ?? editorSnapshot,
        previousEditorSurface,
        resolve: (result) => resolve(result as T),
        reject,
        component: undefined,
        overlayHandle: undefined,
        settlement: "pending",
        cleanupStarted: false,
        componentDisposed: false,
      };
      transactions.getCustomSurfaceMounts.call(this).add(mount);

      Promise.resolve()
        .then(() =>
          factory(this.ui, theme, this.keybindings, (result) =>
            transactions.resolveCustomSurface.call(this, mount, result),
          ),
        )
        .then((component) => transactions.attachCustomSurface.call(this, mount, component, options))
        .catch((error: unknown) => transactions.rejectCustomSurface.call(this, mount, error));
    });
  }

  /**
   * Show an extension error in the UI.
   */
  private showExtensionError(extensionPath: string, error: string, stack?: string): void {
    const errorMsg = `Extension "${extensionPath}" error: ${error}`;
    const errorText = new Text(theme.fg("error", errorMsg), 1, 0);
    this.chatContainer.addChild(errorText);
    if (stack) {
      // Show stack trace in dim color, indented
      const stackLines = stack
        .split("\n")
        .slice(1) // Skip first line (duplicates error message)
        .map((line) => theme.fg("dim", `  ${line.trim()}`))
        .join("\n");
      if (stackLines) {
        this.chatContainer.addChild(new Text(stackLines, 1, 0));
      }
    }
    this.ui.requestRender();
  }

  // =========================================================================
  // Key Handlers
  // =========================================================================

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
    this.defaultEditor.onAction("app.planMode", () => this.togglePlanMode());
    this.defaultEditor.onAction("app.model.cycleForward", () => this.cycleModel("forward"));
    this.defaultEditor.onAction("app.model.cycleBackward", () => this.cycleModel("backward"));

    // Global debug handler on TUI (works regardless of focus)
    this.ui.onDebug = () => this.handleDebugCommand();
    this.defaultEditor.onAction("app.model.select", () => this.showModelSelector());
    this.defaultEditor.onAction("app.tools.expand", () => this.toggleToolOutputExpansion());
    this.defaultEditor.onAction("app.thinking.toggle", () => this.toggleThinkingBlockVisibility());
    this.defaultEditor.onAction("app.editor.external", () => void this.handleOpenExternalEditor());
    this.defaultEditor.onAction("app.message.copy", () => void this.handleCopyCommand());
    this.defaultEditor.onAction("app.message.followUp", () => this.handleFollowUp());
    this.defaultEditor.onAction("app.message.dequeue", () => this.handleDequeue());
    this.defaultEditor.onAction("app.message.discardQueued", () => this.handleDiscardQueued());
    this.defaultEditor.onAction("app.session.new", () => this.handleClearCommand());
    this.defaultEditor.onAction("app.session.tree", () => this.showTreeSelector());
    this.defaultEditor.onAction("app.session.fork", () => this.showUserMessageSelector());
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
    this.defaultEditor.onSubmit = async (text: string) => {
      text = text.trim();
      if (!text) return;
      text = resolveBuiltinSlashCommandAlias(text);

      // Handle commands
      const settingsMatch = /^\/settings(?:\s+([^\s]+))?$/.exec(text);
      if (settingsMatch !== null) {
        this.showSettingsSelector(settingsMatch[1]);
        this.editor.setText("");
        return;
      }
      const profileMatch = /^\/profile\s+(.+)$/u.exec(text);
      const profileName = profileMatch?.[1];
      if (profileName !== undefined) {
        this.editor.setText("");
        await this.handleProfileCommand(profileName.trim());
        return;
      }
      const themeMatch = /^\/theme\s+(.+)$/u.exec(text);
      const themeName = themeMatch?.[1];
      if (themeName !== undefined) {
        this.editor.setText("");
        await this.handleThemeCommand(themeName.trim());
        return;
      }
      if (text === "/usage" || text.startsWith("/usage ")) {
        const providerRef = text.slice(6).trim();
        this.editor.setText("");
        await this.handleUsageCommand(providerRef);
        return;
      }
      if (text === "/changelog") {
        this.editor.setText("");
        this.showStatus(`release notes: ${RELEASE_NOTES_URL}`);
        return;
      }
      if (text === "/presentation") {
        this.showPresentationProfileSelector();
        this.editor.setText("");
        return;
      }
      if (text === "/model" || text.startsWith("/model ")) {
        const searchTerm = text.startsWith("/model ") ? text.slice(7).trim() : undefined;
        this.editor.setText("");
        await this.handleModelCommand(searchTerm);
        return;
      }
      if (text === "/export" || text.startsWith("/export ")) {
        await this.handleExportCommand(text);
        this.editor.setText("");
        return;
      }
      if (text === "/import" || text.startsWith("/import ")) {
        await this.handleImportCommand(text);
        this.editor.setText("");
        return;
      }
      if (text === "/name" || text.startsWith("/name ")) {
        this.handleNameCommand(text);
        this.editor.setText("");
        return;
      }
      if (text === "/session") {
        this.handleSessionCommand();
        this.editor.setText("");
        return;
      }
      if (text === "/fork") {
        this.showUserMessageSelector();
        this.editor.setText("");
        return;
      }
      if (text === "/tree") {
        this.showTreeSelector();
        this.editor.setText("");
        return;
      }
      if (text === "/trust") {
        this.showTrustSelector();
        this.editor.setText("");
        return;
      }
      if (text === "/login" || text.startsWith("/login ")) {
        const providerRef = text.startsWith("/login ") ? text.slice(7).trim() : undefined;
        this.editor.setText("");
        await this.handleLoginCommand(providerRef);
        return;
      }
      if (text === "/logout") {
        void this.showOAuthSelector("logout");
        this.editor.setText("");
        return;
      }
      // Builtin /review runs only when no extension owns the command (the
      // optional sypi-checkpoint package registers it when installed). The
      // fallthrough below lets the extension's handler win.
      if (text === "/review" || text.startsWith("/review ")) {
        const reviewArgs = text.startsWith("/review ") ? text.slice(8).trim() : "";
        if (this.session.extensionRunner.getCommand("review") === undefined) {
          this.editor.setText("");
          await this.handleReviewCommand(reviewArgs);
          return;
        }
      }
      // Builtin /effort runs only when no extension owns the command (the
      // frozen sypi-effort package registers it when installed). The
      // fallthrough below lets the extension's handler win.
      if (text === "/effort" || text.startsWith("/effort ")) {
        const effortArgs = text.startsWith("/effort ") ? text.slice(8).trim() : "";
        if (this.session.extensionRunner.getCommand("effort") === undefined) {
          this.editor.setText("");
          await this.handleEffortCommand(effortArgs);
          return;
        }
      }
      if (text === "/new") {
        this.editor.setText("");
        await this.handleClearCommand();
        return;
      }
      if (text === "/compact" || text.startsWith("/compact ")) {
        const customInstructions = text.startsWith("/compact ") ? text.slice(9).trim() : undefined;
        this.editor.setText("");
        await this.handleCompactCommand(customInstructions);
        return;
      }
      if (text === "/reload") {
        this.editor.setText("");
        await this.handleReloadCommand();
        return;
      }
      if (text === "/debug") {
        this.handleDebugCommand();
        this.editor.setText("");
        return;
      }
      if (text === "/arminsayshi") {
        this.handleArminSaysHi();
        this.editor.setText("");
        return;
      }
      if (text === "/resume") {
        this.showSessionSelector();
        this.editor.setText("");
        return;
      }
      if (text === "/exit") {
        this.editor.setText("");
        await this.shutdown();
        return;
      }

      // Handle bash command (! for normal, !! for excluded from context)
      if (text.startsWith("!")) {
        const isExcluded = text.startsWith("!!");
        const command = isExcluded ? text.slice(2).trim() : text.slice(1).trim();
        if (command) {
          if (this.session.isBashRunning) {
            this.showWarning("A bash command is already running. Press Esc to cancel it first.");
            this.editor.setText(text);
            return;
          }
          this.editor.addToHistory?.(text);
          await this.handleBashCommand(command, isExcluded);
          this.isBashMode = false;
          this.updateEditorBorderColor();
          return;
        }
      }

      // Expand @file mentions into pinned file context before the prompt
      // reaches the session. On failure keep the text in the composer and do
      // not send (missing or unreadable files are surfaced, never dropped).
      const pinned = await pinFileMentions(
        text,
        () => this.sessionManager.getCwd(),
        (message) => this.showError(message),
      );
      if (pinned === undefined) {
        this.editor.setText(text);
        return;
      }

      // Queue input during compaction (extension commands execute immediately)
      if (this.session.isCompacting) {
        if (this.isExtensionCommand(text)) {
          this.editor.addToHistory?.(text);
          this.editor.setText("");
          await this.session.prompt(pinned.text);
        } else {
          this.queueCompactionMessage(pinned, "steer");
        }
        return;
      }

      // If streaming, use prompt() with steer behavior
      // This handles extension commands (execute immediately), prompt template expansion, and queueing
      if (this.session.isStreaming) {
        this.editor.addToHistory?.(text);
        this.editor.setText("");
        await this.session.prompt(pinned.text, {
          streamingBehavior: "steer",
          ...(pinned.images.length > 0 ? { images: pinned.images } : {}),
        });
        this.updatePendingMessagesDisplay();
        this.ui.requestRender();
        return;
      }

      // Normal message submission
      // First, move any pending bash components to chat
      this.flushPendingBashComponents();

      if (this.onInputCallback) {
        this.onInputCallback({ text: pinned.text, images: pinned.images });
      } else {
        this.pendingUserInputs.push({ text: pinned.text, images: pinned.images });
      }
      this.editor.addToHistory?.(text);
    };
  }

  private subscribeToAgent(): void {
    this.unsubscribe = this.session.subscribe(async (event) => {
      await this.handleEvent(event);
    });
  }

  private async handleEvent(event: AgentSessionEvent): Promise<void> {
    if (!this.isInitialized) {
      await this.init();
    }

    this.footer.invalidate();

    switch (event.type) {
      case "agent_start":
        this.defaultEditor.setQueueActive?.(true);
        this.pendingTools.clear();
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
        const status =
          summary.findings === 0
            ? "cache audit: stable prefix"
            : `cache audit: ${summary.high} high, ${summary.medium} medium, ${summary.advisory} advisory`;
        this.footerDataProvider.setCoreStatus("cache-audit", status);
        if (event.notify) {
          this.showWarning(
            `cache audit: ${summary.high} high-severity volatile stable-prefix item${summary.high === 1 ? "" : "s"}`,
          );
        }
        this.ui.requestRender();
        break;
      }

      case "entry_appended":
        if (event.entry.type === "custom") {
          this.addCustomEntryToChat(event.entry);
          this.ui.requestRender();
        }
        break;

      case "session_info_changed":
        this.updateTerminalTitle();
        this.footer.invalidate();
        this.ui.requestRender();
        break;

      case "thinking_level_changed":
        this.footer.invalidate();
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
          this.streamingComponent = new AssistantMessageComponent(
            undefined,
            this.hideThinkingBlock,
            this.getMarkdownThemeWithSettings(),
            this.hiddenThinkingLabel,
            this.outputPad,
          );
          this.streamingMessage = event.message;
          beginTranscriptLive(this.chatContainer, this.streamingComponent);
          this.streamingComponent.updateContent(this.streamingMessage);
          this.ui.requestRender();
        }
        break;

      case "message_update":
        if (this.streamingComponent && event.message.role === "assistant") {
          this.streamingMessage = event.message;
          this.streamingComponent.updateContent(this.streamingMessage);

          for (const content of this.streamingMessage.content) {
            if (content.type === "toolCall") {
              if (!this.pendingTools.has(content.id)) {
                const component = new ToolExecutionComponent(
                  content.name,
                  content.id,
                  content.arguments,
                  {
                    showImages: this.settingsManager.getShowImages(),
                    imageWidthCells: this.settingsManager.getImageWidthCells(),
                  },
                  this.getRegisteredToolDefinition(content.name),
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
          this.streamingComponent.updateContent(this.streamingMessage);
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
            for (const [, component] of this.pendingTools.entries()) {
              component.updateResult({
                content: [{ type: "text", text: errorMessage }],
                isError: true,
              });
            }
            this.pendingTools.clear();
          } else {
            // Args are now complete - trigger diff computation for edit tools
            for (const [, component] of this.pendingTools.entries()) {
              component.setArgsComplete();
            }
            this.maybeShowCacheMissNotice(this.streamingMessage);
          }
          this.streamingComponent = undefined;
          this.streamingMessage = undefined;
          this.footer.invalidate();
        }
        this.ui.requestRender();
        break;

      case "bash_execution_update":
        // The bash execution callback handles TUI output rendering.
        break;

      case "tool_execution_start": {
        let component = this.pendingTools.get(event.toolCallId);
        if (!component) {
          component = new ToolExecutionComponent(
            event.toolName,
            event.toolCallId,
            event.args,
            {
              showImages: this.settingsManager.getShowImages(),
              imageWidthCells: this.settingsManager.getImageWidthCells(),
            },
            this.getRegisteredToolDefinition(event.toolName),
            this.ui,
            this.sessionManager.getCwd(),
          );
          component.setExpanded(this.toolOutputExpanded);
          appendTranscriptLive(this.chatContainer, component);
          this.pendingTools.set(event.toolCallId, component);
        }
        component.markExecutionStarted();
        this.ui.requestRender();
        break;
      }

      case "tool_execution_update": {
        const component = this.pendingTools.get(event.toolCallId);
        if (component) {
          component.updateResult({ ...event.partialResult, isError: false }, true);
          this.ui.requestRender();
        }
        break;
      }

      case "tool_execution_end": {
        const component = this.pendingTools.get(event.toolCallId);
        if (component) {
          component.updateResult({ ...event.result, isError: event.isError });
          completeTranscriptLateResult(
            this.chatContainer,
            component,
            event.isError ? "failed" : "complete",
          );
          this.pendingTools.delete(event.toolCallId);
          this.ui.requestRender();
        }
        break;
      }

      case "agent_end":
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
        this.defaultEditor.setQueueActive?.(false);
        await this.checkShutdownRequested();
        break;

      case "compaction_start": {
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
          this.footer.invalidate();
        } else if (event.errorMessage) {
          if (event.reason === "manual") {
            this.showError(event.errorMessage);
          } else {
            this.chatContainer.addChild(new Spacer(1));
            this.chatContainer.addChild(new Text(theme.fg("error", event.errorMessage), 1, 0));
          }
        }
        void this.flushCompactionQueue({ willRetry: event.willRetry });
        this.ui.requestRender();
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

  /**
   * Show a status message in the chat.
   *
   * If multiple status messages are emitted back-to-back (without anything else being added to the chat),
   * we update the previous status line instead of appending new ones to avoid log spam.
   */
  private showStatus(message: string): void {
    const children = this.chatContainer.children;
    const last = children.length > 0 ? children[children.length - 1] : undefined;
    const secondLast = children.length > 1 ? children[children.length - 2] : undefined;

    if (
      last &&
      secondLast &&
      last === this.lastStatusText &&
      secondLast === this.lastStatusSpacer
    ) {
      this.lastStatusText.setText(theme.fg("dim", message));
      this.ui.requestRender();
      return;
    }

    const spacer = new Spacer(1);
    const text = new Text(theme.fg("dim", message), 1, 0);
    this.chatContainer.addChild(spacer);
    this.chatContainer.addChild(text);
    this.lastStatusSpacer = spacer;
    this.lastStatusText = text;
    this.ui.requestRender();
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
    options: { updateFooter?: boolean; populateHistory?: boolean } = {},
  ): void {
    this.pendingTools.clear();
    const renderedPendingTools = new Map<string, ToolExecutionComponent>();
    // Cache-miss notices are not persisted; re-derive them from the full entry
    // list and re-inject them after the assistant messages that paid for them.
    const cacheMisses = this.settingsManager.getShowCacheMissNotices()
      ? collectCacheMisses(this.sessionManager.getEntries(), this.session.modelRuntime)
      : new Map<AssistantMessage, CacheMiss>();

    if (options.updateFooter) {
      this.footer.invalidate();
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
        this.addMessageToChat(message);
        // Render tool call components
        for (const content of message.content) {
          if (content.type === "toolCall") {
            const component = new ToolExecutionComponent(
              content.name,
              content.id,
              content.arguments,
              {
                showImages: this.settingsManager.getShowImages(),
                imageWidthCells: this.settingsManager.getImageWidthCells(),
              },
              this.getRegisteredToolDefinition(content.name),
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
          renderedPendingTools.delete(message.toolCallId);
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
   * @param options.updateFooter Update footer state
   * @param options.populateHistory Add user messages to editor history
   */
  private renderSessionEntries(
    entries: SessionEntry[],
    options: { updateFooter?: boolean; populateHistory?: boolean } = {},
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
      updateFooter: true,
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

  // =========================================================================
  // Key handlers
  // =========================================================================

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

  /**
   * Gracefully shutdown the agent.
   * Stops the TUI before emitting shutdown events so extension UI cleanup cannot
   * repaint the final frame while the process is exiting.
   */
  private isShuttingDown = false;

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
      this.themeController.disableAutoSync();
      await this.ui.terminal.drainInput(1000);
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

    this.stop();
    await this.runtimeHost.dispose();

    const resumeCommand = formatResumeCommand(this.sessionManager);
    if (resumeCommand) {
      process.stdout.write(`${chalk.dim("To resume this session:")} ${resumeCommand}\n`);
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

  /**
   * Last-resort handler for uncaught exceptions. The TUI puts stdin into raw
   * mode and hides the cursor; without this handler, an uncaught throw from
   * anywhere (e.g. an extension's async `ChildProcess.on("exit")` callback)
   * tears down the process while leaving the terminal in raw mode with no
   * cursor, requiring `stty sane && reset` to recover.
   *
   * Unlike emergencyTerminalExit, the terminal is still alive here, so we
   * call ui.stop() to restore cooked mode, the cursor, and disable bracketed
   * paste / Kitty / modifyOtherKeys sequences.
   */
  private uncaughtCrash(error: Error): never {
    if (this.isShuttingDown) {
      process.exit(1);
    }
    this.isShuttingDown = true;
    try {
      this.unregisterSignalHandlers();
    } catch {}
    try {
      killTrackedDetachedChildren();
    } catch {}
    try {
      this.ui.stop();
    } catch {}
    process.stderr.write("sypi exiting due to uncaughtException:\n");
    process.stderr.write(`${error.stack ?? String(error)}\n`);
    process.exit(1);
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
      this.showStatus("Suspend to background is not supported on Windows");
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
    process.once("SIGCONT", () => {
      clearInterval(suspendKeepAlive);
      process.removeListener("SIGINT", ignoreSigint);
      this.sigintSuspended = false;
      this.ui.start();
      this.ui.requestRender(true);
    });

    try {
      // Stop the TUI (restore terminal to normal mode)
      this.ui.stop();

      // Send SIGTSTP to process group (pid=0 means all processes in group)
      process.kill(0, "SIGTSTP");
    } catch (error) {
      clearInterval(suspendKeepAlive);
      process.removeListener("SIGINT", ignoreSigint);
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
      );
      if (pinned === undefined) {
        this.editor.setText(text);
        return;
      }
      this.queueCompactionMessage(pinned, "followUp");
      return;
    }

    // Alt+Enter queues a follow-up message (waits until agent finishes)
    // This handles extension commands (execute immediately), prompt template expansion, and queueing
    if (this.session.isStreaming) {
      const pinned = await pinFileMentions(
        text,
        () => this.sessionManager.getCwd(),
        (message) => this.showError(message),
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
      this.footer.invalidate();
      this.updateEditorBorderColor();
      this.showStatus(`Thinking level: ${newLevel}`);
    }
  }

  /** Shift+Tab: cycle plan (read-only) mode. Mutating tools are denied by the
   *  tool authority while the mode is on; the HUD and composer legend follow. */
  private togglePlanMode(): void {
    const planMode = !isPlanMode();
    setPlanMode(planMode);
    this.defaultEditor.setPlanMode(planMode);
    this.showStatus(
      planMode ? "plan mode: on - edits and side-effectful commands are blocked" : "plan mode: off",
    );
    this.ui.requestRender();
  }

  private async cycleModel(direction: "forward" | "backward"): Promise<void> {
    try {
      const result = await this.session.cycleModel(direction);
      if (result === undefined) {
        this.showStatus("Only one model available");
      } else {
        this.footer.invalidate();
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

  private toggleToolOutputExpansion(): void {
    this.setToolsExpanded(!this.toolOutputExpanded);
  }

  private setToolsExpanded(expanded: boolean): void {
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
    this.showStatus(`Tool output: ${expanded ? "expanded" : "collapsed"}`);
  }

  private toggleThinkingBlockVisibility(): void {
    this.hideThinkingBlock = !this.hideThinkingBlock;
    this.settingsManager.setHideThinkingBlock(this.hideThinkingBlock);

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
      }
    } finally {
      this.ui.start();
      this.ui.requestRender(true);
    }
  }

  // =========================================================================
  // UI helpers
  // =========================================================================

  clearEditor(): void {
    this.editor.setText("");
    this.ui.requestRender();
  }

  showError(errorMessage: string): void {
    this.chatContainer.addChild(new Spacer(1));
    this.chatContainer.addChild(new Text(theme.fg("error", `Error: ${errorMessage}`), 1, 0));
    this.ui.requestRender();
  }

  showWarning(warningMessage: string): void {
    this.chatContainer.addChild(new Spacer(1));
    this.chatContainer.addChild(new Text(theme.fg("warning", `Warning: ${warningMessage}`), 1, 0));
    this.ui.requestRender();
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
          .map((msg) => msg.text),
      ],
      followUp: [
        ...this.session.getFollowUpMessages(),
        ...this.compactionQueuedMessages
          .filter((msg) => msg.mode === "followUp")
          .map((msg) => msg.text),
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
      .map((msg) => msg.text);
    const compactionFollowUp = this.compactionQueuedMessages
      .filter((msg) => msg.mode === "followUp")
      .map((msg) => msg.text);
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
      const dequeueHint = this.getAppKeyDisplay("app.message.dequeue");
      const discardHint = this.getAppKeyDisplay("app.message.discardQueued");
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
    if (compacting !== undefined) return compacting;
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

  private queueCompactionMessage(prompt: PendingUserPrompt, mode: "steer" | "followUp"): void {
    this.compactionQueuedMessages.push({ text: prompt.text, images: prompt.images, mode });
    this.editor.addToHistory?.(prompt.text);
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

    const restoreQueue = (error: unknown) => {
      this.session.clearQueue();
      this.compactionQueuedMessages = queuedMessages;
      this.updatePendingMessagesDisplay();
      this.showError(
        `Failed to send queued message${queuedMessages.length > 1 ? "s" : ""}: ${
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
      }

      // Start a prompt when idle, or queue it into a run still finishing compaction.
      const promptPromise = this.session
        .prompt(firstPrompt.text, {
          streamingBehavior: firstPrompt.mode,
          ...(firstPrompt.images.length > 0 ? { images: firstPrompt.images } : {}),
        })
        .catch((error) => {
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
      }
      this.updatePendingMessagesDisplay();
      void promptPromise;
    } catch (error) {
      restoreQueue(error);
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

  // =========================================================================
  // Selectors
  // =========================================================================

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

  private showSettingsSelector(settingsDeepLink?: string): void {
    const controller = openSettingsWorkspace<void>({
      host: {
        custom: <T>(
          factory: OverlayFactory<T>,
          options?: OverlayHostOptions & { overlay?: boolean },
        ) => this.showExtensionCustom<T>(factory, options),
        notify: (message) => this.showWarning(message),
      },
      factory: (_tui, _theme, _keybindings, done) => {
        const usageReader = createRuntimeUsageSnapshotReader({
          agentDir: this.runtimeHost.services.agentDir,
          modelRuntime: this.runtimeHost.services.modelRuntime,
        });
        const selector = new SettingsSelectorComponent(
          {
            ...(settingsDeepLink === undefined ? {} : { settingsDeepLink }),
            presentation: {
              currentValue: this.presentationSettingSummary(),
              open: (finish) => this.createPresentationProfileSelector(finish),
            },
            usage: {
              read: usageReader,
            },
            models: {
              ...(this.session.model === undefined
                ? {}
                : { active: { provider: this.session.model.provider, id: this.session.model.id } }),
              source: {
                snapshot: () =>
                  this.session.modelRuntime.getAvailableSnapshot().map((model) => ({
                    provider: model.provider,
                    id: model.id,
                    label: model.name || model.id,
                  })),
                refresh: async ({ signal }) => {
                  const result = await this.session.modelRuntime.refresh({ signal });
                  const errors = [...result.errors]
                    .map(
                      ([provider, error]) =>
                        `${provider}: ${error instanceof Error ? error.message : String(error)}`,
                    )
                    .join("; ");
                  return {
                    models: this.session.modelRuntime.getAvailableSnapshot().map((model) => ({
                      provider: model.provider,
                      id: model.id,
                      label: model.name || model.id,
                    })),
                    ...(errors ? { error: errors } : {}),
                  };
                },
              },
              select: async ({ provider, id }) => {
                const model = this.session.modelRuntime
                  .getAvailableSnapshot()
                  .find((candidate) => candidate.provider === provider && candidate.id === id);
                if (model === undefined)
                  throw new Error("model is no longer available; refresh models and retry");
                await this.session.setModel(model);
                this.footer.invalidate();
                this.updateEditorBorderColor();
              },
            },
            autoCompact: this.session.autoCompactionEnabled,
            showImages: this.settingsManager.getShowImages(),
            imageWidthCells: this.settingsManager.getImageWidthCells(),
            autoResizeImages: this.settingsManager.getImageAutoResize(),
            blockImages: this.settingsManager.getBlockImages(),
            enableSkillCommands: this.settingsManager.getEnableSkillCommands(),
            steeringMode: this.session.steeringMode,
            followUpMode: this.session.followUpMode,
            transport: this.settingsManager.getTransport(),
            httpIdleTimeoutMs: this.settingsManager.getHttpIdleTimeoutMs(),
            thinkingLevel: this.session.thinkingLevel,
            availableThinkingLevels: this.session.getAvailableThinkingLevels(),
            currentTheme: this.settingsManager.getThemeSetting() || "dark",
            appearance: this.settingsManager.getAppearanceMode(),
            terminalTheme: this.themeController.getTerminalTheme(),
            availableThemes: getAvailableThemes(),
            hideThinkingBlock: this.hideThinkingBlock,
            collapseChangelog: this.settingsManager.getCollapseChangelog(),
            enableInstallTelemetry: this.settingsManager.getEnableInstallTelemetry(),
            treeFilterMode: this.settingsManager.getTreeFilterMode(),
            showHardwareCursor: this.settingsManager.getShowHardwareCursor(),
            showCacheMissNotices: this.settingsManager.getShowCacheMissNotices(),
            defaultProjectTrust: this.settingsManager.getDefaultProjectTrust(),
            editorPaddingX: this.settingsManager.getEditorPaddingX(),
            outputPad: this.settingsManager.getOutputPad(),
            autocompleteMaxVisible: this.settingsManager.getAutocompleteMaxVisible(),
            quietStartup: this.settingsManager.getQuietStartup(),
            clearOnShrink: this.settingsManager.getClearOnShrink(),
            showTerminalProgress: this.settingsManager.getShowTerminalProgress(),
            warnings: this.settingsManager.getWarnings(),
            profiles: {
              agentDir: this.runtimeHost.services.agentDir,
              activeProfile: () => this.session.getActiveProfileName(),
              onUse: async () => {
                await this.session.reload();
                await this.themeController.applyFromSettings();
              },
              onNotice: (message, level) => this.showExtensionNotify(message, level),
            },
            statusline: createSettingsStatuslineSeam(
              this.runtimeHost.services.agentDir,
              () => this.sessionManager.getCwd(),
              () => this.settingsManager.isProjectTrusted(),
              () => this.statuslineHooks?.refreshSettings?.(),
            ),
            permissions: createSettingsPermissionsSeam(
              this.runtimeHost.services.agentDir,
              (message, level) => this.showExtensionNotify(message, level),
            ),
            extensions: {
              installed: this.session.extensionRunner.getExtensionPaths(),
              packages: () => this.settingsManager.getPackages(),
              setPackages: (packages) => this.settingsManager.setPackages([...packages]),
              tui: this.ui,
              keybindings: this.keybindings,
              externalEditorCommand: this.settingsManager.getExternalEditorCommand(),
              onNotice: (message, level) => this.showExtensionNotify(message, level),
            },
            contributions: this.session.extensionRunner.getSettingsContributions(),
          },
          {
            onProfilesOpen: () => {},
            onResetOnboarding: () => {
              this.settingsManager.resetFirstRun();
              this.showExtensionNotify(
                "onboarding: first-run setup will run again on the next launch",
                "info",
              );
            },
            onAutoCompactChange: (enabled) => {
              this.session.setAutoCompactionEnabled(enabled);
              this.footer.setAutoCompactEnabled(enabled);
            },
            onShowImagesChange: (enabled) => {
              this.settingsManager.setShowImages(enabled);
              for (const child of this.chatContainer.children) {
                if (child instanceof ToolExecutionComponent) {
                  child.setShowImages(enabled);
                }
              }
            },
            onImageWidthCellsChange: (width) => {
              this.settingsManager.setImageWidthCells(width);
              for (const child of this.chatContainer.children) {
                if (child instanceof ToolExecutionComponent) {
                  child.setImageWidthCells(width);
                }
              }
            },
            onAutoResizeImagesChange: (enabled) => {
              this.settingsManager.setImageAutoResize(enabled);
            },
            onBlockImagesChange: (blocked) => {
              this.settingsManager.setBlockImages(blocked);
            },
            onEnableSkillCommandsChange: (enabled) => {
              this.settingsManager.setEnableSkillCommands(enabled);
              this.setupAutocompleteProvider();
            },
            onSteeringModeChange: (mode) => {
              this.session.setSteeringMode(mode);
            },
            onFollowUpModeChange: (mode) => {
              this.session.setFollowUpMode(mode);
            },
            onTransportChange: (transport) => {
              this.settingsManager.setTransport(transport);
              this.session.agent.transport = transport;
            },
            onHttpIdleTimeoutMsChange: (timeoutMs) => {
              this.settingsManager.setHttpIdleTimeoutMs(timeoutMs);
              configureHttpDispatcher(timeoutMs);
              this.showStatus(`HTTP idle timeout: ${formatHttpIdleTimeoutMs(timeoutMs)}`);
            },
            onThinkingLevelChange: (level) => {
              this.session.setPreferredThinkingLevel(level);
              this.footer.invalidate();
              this.updateEditorBorderColor();
            },
            onThemeChange: (themeSetting) => {
              this.settingsManager.setTheme(themeSetting);
              void this.themeController.applyFromSettings();
            },
            onAppearanceChange: (appearance) => {
              this.settingsManager.setAppearanceMode(appearance);
              void this.themeController.applyFromSettings();
            },
            onThemePreview: (themeName) => this.themeController.preview(themeName),
            onHideThinkingBlockChange: (hidden) => {
              this.hideThinkingBlock = hidden;
              this.settingsManager.setHideThinkingBlock(hidden);
              for (const child of this.chatContainer.children) {
                if (child instanceof AssistantMessageComponent) {
                  child.setHideThinkingBlock(hidden);
                }
              }
              this.chatContainer.clear();
              this.rebuildChatFromMessages();
            },
            onShowCacheMissNoticesChange: (shown) => {
              this.settingsManager.setShowCacheMissNotices(shown);
              this.rebuildChatFromMessages();
            },
            onCollapseChangelogChange: (collapsed) => {
              this.settingsManager.setCollapseChangelog(collapsed);
            },
            onEnableInstallTelemetryChange: (enabled) => {
              this.settingsManager.setEnableInstallTelemetry(enabled);
            },
            onQuietStartupChange: (enabled) => {
              this.settingsManager.setQuietStartup(enabled);
            },
            onDefaultProjectTrustChange: (defaultProjectTrust) => {
              this.settingsManager.setDefaultProjectTrust(defaultProjectTrust);
            },
            onTreeFilterModeChange: (mode) => {
              this.settingsManager.setTreeFilterMode(mode);
            },
            onShowHardwareCursorChange: (enabled) => {
              this.settingsManager.setShowHardwareCursor(enabled);
              this.ui.setShowHardwareCursor(enabled);
            },
            onEditorPaddingXChange: (padding) => {
              this.settingsManager.setEditorPaddingX(padding);
              this.defaultEditor.setPaddingX(padding);
              if (this.editor !== this.defaultEditor && this.editor.setPaddingX !== undefined) {
                this.editor.setPaddingX(padding);
              }
            },
            onOutputPadChange: (padding) => {
              this.settingsManager.setOutputPad(padding);
              this.outputPad = padding;
              if (this.streamingComponent || this.session.isStreaming) {
                for (const child of this.chatContainer.children) {
                  if (
                    child instanceof AssistantMessageComponent ||
                    child instanceof CustomMessageComponent ||
                    child instanceof UserMessageComponent
                  ) {
                    child.setOutputPad(padding);
                  }
                }
                if (this.streamingComponent) {
                  this.streamingComponent.setOutputPad(padding);
                }
                this.ui.requestRender();
                return;
              }
              this.rebuildChatFromMessages();
            },
            onAutocompleteMaxVisibleChange: (maxVisible) => {
              this.settingsManager.setAutocompleteMaxVisible(maxVisible);
              this.defaultEditor.setAutocompleteMaxVisible(maxVisible);
              if (
                this.editor !== this.defaultEditor &&
                this.editor.setAutocompleteMaxVisible !== undefined
              ) {
                this.editor.setAutocompleteMaxVisible(maxVisible);
              }
            },
            onClearOnShrinkChange: (enabled) => {
              this.settingsManager.setClearOnShrink(enabled);
              this.ui.setClearOnShrink(enabled);
              if (!enabled && !this.activeStatusIndicator) {
                this.statusContainer.clear();
              }
            },
            onShowTerminalProgressChange: (enabled) => {
              this.settingsManager.setShowTerminalProgress(enabled);
            },
            onWarningsChange: (warnings) => {
              this.settingsManager.setWarnings(warnings);
            },
            onCancel: () => {
              done();
            },
          },
        );
        return selector;
      },
      frame: {
        title: "Settings",
        legend: () => ["up/down navigate  enter change  esc close"],
        cancelValue: () => undefined,
        viewport: () => ({ columns: process.stdout.columns, rows: process.stdout.rows }),
      },
    });
    void controller.result.catch((error: unknown) => {
      this.showError(error instanceof Error ? error.message : String(error));
    });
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

  private async handleUsageCommand(providerRef: string): Promise<void> {
    if (providerRef === "") {
      this.showSettingsSelector("usage");
      return;
    }
    const providerId = providerRef.toLowerCase();
    if (!CORE_USAGE_PROVIDER_IDS.includes(providerId as (typeof CORE_USAGE_PROVIDER_IDS)[number])) {
      this.showWarning(
        `usage: unknown provider "${providerRef}" - try one of ${CORE_USAGE_PROVIDER_IDS.join(", ")}`,
      );
      return;
    }
    try {
      const usageReader = createRuntimeUsageSnapshotReader({
        agentDir: this.runtimeHost.services.agentDir,
        modelRuntime: this.runtimeHost.services.modelRuntime,
      });
      const snapshot = await usageReader({ refresh: true });
      const summary = usageProviderSummary(snapshot, providerId);
      this.showExtensionNotify(summary ?? `usage: no usage recorded for "${providerId}"`);
    } catch (error) {
      this.showWarning(
        `usage: could not read the ledger - ${error instanceof Error ? error.message : String(error)}`,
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

    const model = await this.findExactModelMatch(searchTerm);
    if (model) {
      try {
        await this.session.setModel(model);
        this.footer.invalidate();
        this.updateEditorBorderColor();
        this.showStatus(`Model: ${model.id}`);
        void this.maybeWarnAboutAnthropicSubscriptionAuth(model);
        this.checkDaxnutsEasterEgg(model);
      } catch (error) {
        this.showError(error instanceof Error ? error.message : String(error));
      }
      return;
    }

    this.showModelSelector(searchTerm);
  }

  private async findExactModelMatch(searchTerm: string): Promise<Model<Api> | undefined> {
    const models = await this.getModelCandidates();
    return findExactModelReferenceMatch(searchTerm, models);
  }

  private async getModelCandidates(): Promise<Model<Api>[]> {
    try {
      await this.session.modelRuntime.refresh();
      return [...(await this.session.modelRuntime.getAvailable())];
    } catch {
      return [];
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
    this.showSelector((done) => {
      const selector = new TrustSelectorComponent({
        cwd,
        savedDecision,
        projectTrusted: this.settingsManager.isProjectTrusted(),
        onSelect: (selection) => {
          trustStore.setMany(selection.updates);
          done();
          this.showStatus(
            `Saved trust decision: ${selection.trusted ? "trusted" : "untrusted"}. Restart sypi for this to take effect.`,
          );
        },
        onCancel: () => {
          done();
          this.ui.requestRender();
        },
      });
      return { component: selector, focus: selector };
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
            try {
              await this.session.setModel(model);
              this.footer.invalidate();
              this.updateEditorBorderColor();
              done(undefined);
              this.showStatus(`Model: ${model.id}`);
              void this.maybeWarnAboutAnthropicSubscriptionAuth(model);
              this.checkDaxnutsEasterEgg(model);
            } catch (error) {
              done(undefined);
              this.showError(error instanceof Error ? error.message : String(error));
            }
          },
          () => done(undefined),
          initialSearchInput,
          true,
        ),
      {
        title: "model",
        size: "normal",
        legend: () => ["↑↓ move · enter pick · type to filter · esc close"],
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.showError(error instanceof Error ? error.message : String(error));
    });
  }

  private showUserMessageSelector(): void {
    const userMessages = this.session.getUserMessagesForForking();

    if (userMessages.length === 0) {
      this.showStatus("No messages to fork from");
      return;
    }

    const initialSelectedId = userMessages[userMessages.length - 1]?.entryId;

    this.showSelector((done) => {
      const selector = new UserMessageSelectorComponent(
        userMessages.map((m) => ({ id: m.entryId, text: m.text })),
        async (entryId) => {
          done();
          try {
            const result = await this.runtimeHost.fork(entryId);
            if (result.cancelled) {
              this.ui.requestRender();
              return;
            }

            this.editor.setText(result.selectedText ?? "");
            this.showStatus("Forked to new session");
          } catch (error: unknown) {
            this.showError(error instanceof Error ? error.message : String(error));
          }
        },
        () => {
          done();
          this.ui.requestRender();
        },
        initialSelectedId,
      );
      return { component: selector, focus: selector.getMessageList() };
    });
  }

  private showTreeSelector(initialSelectedId?: string): void {
    const tree = this.sessionManager.getTree();
    const realLeafId = this.sessionManager.getLeafId();
    const initialFilterMode = this.settingsManager.getTreeFilterMode();

    if (tree.length === 0) {
      this.showStatus("No entries in session");
      return;
    }

    this.showSelector((done) => {
      const selector = new TreeSelectorComponent(
        tree,
        realLeafId,
        this.ui.terminal.rows,
        async (entryId) => {
          // Selecting the current leaf is a no-op (already there)
          if (entryId === this.sessionManager.getLeafId()) {
            done();
            this.showStatus("Already at this point");
            return;
          }

          // Ask about summarization
          done(); // Close selector first

          // Loop until user makes a complete choice or cancels to tree
          let wantsSummary = false;
          let customInstructions: string | undefined;

          // Check if we should skip the prompt (user preference to always default to no summary)
          if (!this.settingsManager.getBranchSummarySkipPrompt()) {
            while (true) {
              const summaryChoice = await this.showExtensionSelector("Summarize branch?", [
                "No summary",
                "Summarize",
                "Summarize with custom prompt",
              ]);

              if (summaryChoice === undefined) {
                // User pressed escape - re-show tree selector with same selection
                this.showTreeSelector(entryId);
                return;
              }

              wantsSummary = summaryChoice !== "No summary";

              if (summaryChoice === "Summarize with custom prompt") {
                customInstructions = await this.showExtensionEditor(
                  "Custom summarization instructions",
                );
                if (customInstructions === undefined) {
                  // User cancelled - loop back to summary selector
                  continue;
                }
              }

              // User made a complete choice
              break;
            }
          }

          // The user committed to navigating: stop the active response first.
          if (this.session.isStreaming) {
            this.restoreQueuedMessagesToEditor();
            await this.session.abort();
          }

          // Set up escape handler and status indicator if summarizing
          let showingSummaryIndicator = false;
          const originalOnEscape = this.defaultEditor.onEscape;

          if (wantsSummary) {
            this.defaultEditor.onEscape = () => {
              this.session.abortBranchSummary();
            };
            this.chatContainer.addChild(new Spacer(1));
            this.showStatusIndicator(new BranchSummaryStatusIndicator(this.ui, this.motion));
            showingSummaryIndicator = true;
            this.ui.requestRender();
          }

          try {
            const result = await this.session.navigateTree(entryId, {
              summarize: wantsSummary,
              ...(customInstructions === undefined ? {} : { customInstructions }),
            });

            if (result.aborted) {
              // Summarization aborted - re-show tree selector with same selection
              this.showStatus("Branch summarization cancelled");
              this.showTreeSelector(entryId);
              return;
            }
            if (result.cancelled) {
              this.showStatus("Navigation cancelled");
              return;
            }

            // Update UI
            this.chatContainer.clear();
            this.renderInitialMessages();
            if (result.editorText && !this.editor.getText().trim()) {
              this.editor.setText(result.editorText);
            }
            this.showStatus("Navigated to selected point");
            void this.flushCompactionQueue({ willRetry: false });
          } catch (error) {
            this.showError(error instanceof Error ? error.message : String(error));
          } finally {
            if (showingSummaryIndicator) {
              this.clearStatusIndicator("branchSummary");
            }
            if (originalOnEscape === undefined) delete this.defaultEditor.onEscape;
            else this.defaultEditor.onEscape = originalOnEscape;
          }
        },
        () => {
          done();
          this.ui.requestRender();
        },
        (entryId, label) => {
          this.sessionManager.appendLabelChange(entryId, label);
          this.ui.requestRender();
        },
        initialSelectedId,
        initialFilterMode,
      );
      selector.onCopy = async (text) => {
        if (!text) {
          this.showError("Selected entry has no text to copy");
          return;
        }
        try {
          await copyToClipboard(text);
          this.showStatus("Copied selected message to clipboard");
        } catch (error) {
          this.showError(error instanceof Error ? error.message : String(error));
        }
      };
      return { component: selector, focus: selector };
    });
  }

  private showSessionSelector(): void {
    this.showSelector((done) => {
      const selector = new SessionSelectorComponent(
        (onProgress) =>
          SessionManager.list(
            this.sessionManager.getCwd(),
            this.sessionManager.getSessionDir(),
            onProgress,
          ),
        (onProgress) =>
          this.sessionManager.usesDefaultSessionDir()
            ? SessionManager.listAll(onProgress)
            : SessionManager.listAll(this.sessionManager.getSessionDir(), onProgress),
        async (sessionPath) => {
          done();
          await this.handleResumeSession(sessionPath);
        },
        () => {
          done();
          this.ui.requestRender();
        },
        () => {
          void this.shutdown();
        },
        () => this.ui.requestRender(),
        {
          renameSession: async (sessionFilePath: string, nextName: string | undefined) => {
            const next = (nextName ?? "").trim();
            if (!next) return;
            const mgr = SessionManager.open(sessionFilePath);
            mgr.appendSessionInfo(next);
          },
          showRenameHint: true,
          keybindings: this.keybindings,
        },

        this.sessionManager.getSessionFile(),
      );
      return { component: selector, focus: selector };
    });
  }

  private async handleResumeSession(
    sessionPath: string,
    options?: Parameters<ExtensionCommandContext["switchSession"]>[1],
  ): Promise<{ cancelled: boolean }> {
    this.clearStatusIndicator();
    try {
      const result = await this.runtimeHost.switchSession(sessionPath, {
        ...(options?.withSession === undefined ? {} : { withSession: options.withSession }),
        projectTrustContextFactory: (cwd) => this.createProjectTrustContext(cwd),
      });
      if (result.cancelled) {
        return result;
      }
      this.showStatus("Resumed session");
      return result;
    } catch (error: unknown) {
      if (error instanceof MissingSessionCwdError) {
        const selectedCwd = await this.promptForMissingSessionCwd(error);
        if (!selectedCwd) {
          this.showStatus("Resume cancelled");
          return { cancelled: true };
        }
        const result = await this.runtimeHost.switchSession(sessionPath, {
          cwdOverride: selectedCwd,
          ...(options?.withSession === undefined ? {} : { withSession: options.withSession }),
          projectTrustContextFactory: (cwd) => this.createProjectTrustContext(cwd),
        });
        if (result.cancelled) {
          return result;
        }
        this.showStatus("Resumed session in current cwd");
        return result;
      }
      return this.handleFatalRuntimeError("Failed to resume session", error);
    }
  }

  private getLoginProviderOptions(authType?: "oauth" | "api_key"): AuthSelectorProvider[] {
    const options: AuthSelectorProvider[] = [];
    for (const provider of this.session.modelRuntime.getProviders()) {
      const authStatus = this.session.modelRuntime.getProviderAuthStatus(provider.id);
      const statusSource = authStatus.label ?? authStatus.source;
      const status = authStatus.configured
        ? {
            type: this.session.modelRuntime.isUsingOAuth(provider.id)
              ? ("oauth" as const)
              : ("api_key" as const),
            ...(statusSource === undefined ? {} : { source: statusSource }),
          }
        : undefined;
      if ((!authType || authType === "oauth") && provider.auth.oauth) {
        options.push({
          id: provider.id,
          name: provider.name,
          authType: "oauth",
          method: provider.auth.oauth,
          ...(status === undefined ? {} : { status }),
        });
      }
      if ((!authType || authType === "api_key") && provider.auth.apiKey) {
        options.push({
          id: provider.id,
          name: provider.name,
          authType: "api_key",
          method: provider.auth.apiKey,
          ...(status === undefined ? {} : { status }),
        });
      }
    }
    return options.toSorted((a, b) => a.name.localeCompare(b.name));
  }

  private async getLogoutProviderOptions(): Promise<AuthSelectorProvider[]> {
    return (await this.session.modelRuntime.listCredentials())
      .map(({ providerId, type }) => ({
        id: providerId,
        name: this.session.modelRuntime.getProvider(providerId)?.name ?? providerId,
        authType: type,
        status: { type, source: "stored credential" },
      }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }

  private findLoginProviderOptions(providerRef: string): AuthSelectorProvider[] {
    const normalizedProviderRef = providerRef.trim().toLowerCase();
    if (!normalizedProviderRef) {
      return [];
    }

    return this.getLoginProviderOptions().filter(
      (provider) =>
        provider.id.toLowerCase() === normalizedProviderRef ||
        provider.name.toLowerCase() === normalizedProviderRef,
    );
  }

  private async handleLoginCommand(providerRef?: string): Promise<void> {
    await this.session.modelRuntime.getAvailable();
    if (!providerRef) {
      this.showLoginAuthTypeSelector();
      return;
    }

    const providerOptions = this.findLoginProviderOptions(providerRef);
    if (providerOptions.length === 1) {
      const providerOption = providerOptions[0];
      if (providerOption !== undefined) {
        await this.startProviderLogin(providerOption);
      }
      return;
    }

    if (providerOptions.length > 1) {
      const providerIds = new Set(providerOptions.map((provider) => provider.id));
      if (providerIds.size === 1) {
        this.showLoginAuthTypeSelector(providerOptions);
        return;
      }
    }

    this.showLoginProviderSelector(undefined, providerRef);
  }

  private async startProviderLogin(providerOption: AuthSelectorProvider): Promise<void> {
    if (providerOption.authType === "oauth") {
      await this.showLoginDialog(providerOption.id, providerOption.name);
    } else if (providerOption.method?.login) {
      await this.showApiKeyLoginDialog(providerOption.id, providerOption.name);
    } else {
      this.showAmbientAuthDialog(providerOption);
    }
  }

  private showLoginAuthTypeSelector(providerOptions?: AuthSelectorProvider[]): void {
    const oauthProvider = providerOptions?.find((provider) => provider.authType === "oauth");
    const oauthLoginLabel =
      oauthProvider?.method && "loginLabel" in oauthProvider.method
        ? oauthProvider.method.loginLabel
        : undefined;
    const subscriptionLabel = oauthLoginLabel ?? "Sign in with an account";
    const apiKeyLabel = "Sign in with an API key";
    const availableAuthTypes = providerOptions
      ? new Set(providerOptions.map((provider) => provider.authType))
      : new Set<AuthSelectorProvider["authType"]>(["oauth", "api_key"]);
    const options: string[] = [];
    if (availableAuthTypes.has("oauth")) {
      options.push(subscriptionLabel);
    }
    if (availableAuthTypes.has("api_key")) {
      options.push(apiKeyLabel);
    }

    if (options.length === 0) {
      this.showStatus("No login methods available.");
      return;
    }

    if (providerOptions && options.length === 1) {
      const providerOption = providerOptions[0];
      if (providerOption) {
        void this.startProviderLogin(providerOption);
      }
      return;
    }

    const title = providerOptions?.[0]
      ? `Select authentication method for ${providerOptions[0].name}:`
      : "Select authentication method:";
    const controller = mountFramedOverlay<undefined>(
      this.overlayHost(),
      (_tui, _theme, _keybindings, done) =>
        new ExtensionSelectorComponent(
          title,
          options,
          (option) => {
            done(undefined);
            const authType = option === subscriptionLabel ? "oauth" : "api_key";
            if (providerOptions) {
              const providerOption = providerOptions.find(
                (provider) => provider.authType === authType,
              );
              if (providerOption) {
                void this.startProviderLogin(providerOption);
              }
              return;
            }
            this.showLoginProviderSelector(authType);
          },
          () => done(undefined),
          { framed: true },
        ),
      {
        title: "login",
        size: "normal",
        legend: () => ["↑↓ move · enter select · esc close"],
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.showError(error instanceof Error ? error.message : String(error));
    });
  }

  private showLoginProviderSelector(
    authType?: AuthSelectorProvider["authType"],
    initialSearchInput?: string,
  ): void {
    const providerOptions = this.getLoginProviderOptions(authType);
    if (providerOptions.length === 0) {
      const message =
        authType === "oauth"
          ? "No subscription providers available."
          : authType === "api_key"
            ? "No API key providers available."
            : "No login providers available.";
      this.showStatus(message);
      return;
    }

    // Fullscreen catalog over the transcript: every provider/auth-type row with
    // search, badges and configured markers. Selecting a row starts that
    // provider's login directly; escape closes back to the editor (or the
    // auth-type step when this picker was entered from it).
    const controller = mountFramedOverlay<undefined>(
      this.overlayHost(),
      (_tui, _theme, _keybindings, done) =>
        new OAuthSelectorComponent(
          "login",
          providerOptions,
          async (providerId, selectedAuthType) => {
            done(undefined);

            const providerOption = providerOptions.find(
              (provider) => provider.id === providerId && provider.authType === selectedAuthType,
            );
            if (!providerOption) {
              return;
            }

            await this.startProviderLogin(providerOption);
          },
          () => {
            done(undefined);
            if (authType) {
              this.showLoginAuthTypeSelector();
            } else {
              this.ui.requestRender();
            }
          },
          initialSearchInput,
          { fullscreen: true },
        ),
      {
        title: "login",
        size: "fullscreen",
        legend: () => ["↑↓ move · type to filter · enter configure · esc close"],
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.showError(error instanceof Error ? error.message : String(error));
    });
  }

  private async showOAuthSelector(mode: "login" | "logout"): Promise<void> {
    if (mode === "login") {
      this.showLoginAuthTypeSelector();
      return;
    }

    const providerOptions = await this.getLogoutProviderOptions();
    if (providerOptions.length === 0) {
      this.showStatus(
        "No stored credentials to remove. /logout only removes credentials saved by /login; environment variables and models.json config are unchanged.",
      );
      return;
    }

    // Centered card modal, matching the /login picker family.
    const controller = mountFramedOverlay<undefined>(
      this.overlayHost(),
      (_tui, _theme, _keybindings, done) =>
        new OAuthSelectorComponent(
          mode,
          providerOptions,
          async (providerId: string) => {
            done(undefined);

            const providerOption = providerOptions.find((provider) => provider.id === providerId);
            if (!providerOption) {
              return;
            }

            try {
              await this.session.modelRuntime.logout(providerOption.id);
              await this.updateAvailableProviderCount();
              const message =
                providerOption.authType === "oauth"
                  ? `Logged out of ${providerOption.name}`
                  : `Removed stored API key for ${providerOption.name}. Environment variables and models.json config are unchanged.`;
              this.showStatus(message);
            } catch (error: unknown) {
              this.showError(
                `Logout failed: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          },
          () => done(undefined),
        ),
      {
        title: "logout",
        size: "normal",
        legend: () => ["↑↓ move · enter remove · esc close"],
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.showError(error instanceof Error ? error.message : String(error));
    });
  }

  private async completeProviderAuthentication(
    providerId: string,
    providerName: string,
    authType: "oauth" | "api_key",
    previousModel: Model<Api> | undefined,
  ): Promise<void> {
    await this.session.modelRuntime.getAvailable();

    const actionLabel =
      authType === "oauth" ? `Logged in to ${providerName}` : `Saved API key for ${providerName}`;

    let selectedModel: Model<Api> | undefined;
    let selectionError: string | undefined;
    if (isUnknownModel(previousModel)) {
      const availableModels = await this.session.modelRuntime.getAvailable();
      const providerModels = availableModels.filter((model) => model.provider === providerId);
      if (!hasDefaultModelProvider(providerId)) {
        selectionError = `${actionLabel}, but no default model is configured for provider "${providerId}". Use /model to select a model.`;
      } else if (providerModels.length === 0) {
        selectionError = `${actionLabel}, but no models are available for that provider. Use /model to select a model.`;
      } else {
        const defaultModelId = defaultModelPerProvider[providerId];
        selectedModel = providerModels.find((model) => model.id === defaultModelId);
        if (!selectedModel) {
          selectionError = `${actionLabel}, but its default model "${defaultModelId}" is not available. Use /model to select a model.`;
        } else {
          try {
            await this.session.setModel(selectedModel);
          } catch (error: unknown) {
            selectedModel = undefined;
            const errorMessage = error instanceof Error ? error.message : String(error);
            selectionError = `${actionLabel}, but selecting its default model failed: ${errorMessage}. Use /model to select a model.`;
          }
        }
      }
    }

    await this.updateAvailableProviderCount();
    this.footer.invalidate();
    this.updateEditorBorderColor();
    if (selectedModel) {
      this.showStatus(
        `${actionLabel}. Selected ${selectedModel.id}. Credentials saved to ${getAuthPath()}`,
      );
      void this.maybeWarnAboutAnthropicSubscriptionAuth(selectedModel);
      this.checkDaxnutsEasterEgg(selectedModel);
    } else {
      this.showStatus(`${actionLabel}. Credentials saved to ${getAuthPath()}`);
      if (selectionError) {
        this.showError(selectionError);
      } else {
        void this.maybeWarnAboutAnthropicSubscriptionAuth();
      }
    }
  }

  private showAmbientAuthDialog(providerOption: AuthSelectorProvider): void {
    const restoreEditor = () => {
      this.editorContainer.clear();
      this.editorContainer.addChild(this.editor);
      this.ui.setFocus(this.editor);
      this.ui.requestRender();
    };

    const dialog = new LoginDialogComponent(
      this.ui,
      providerOption.id,
      () => restoreEditor(),
      providerOption.name,
      `${providerOption.name} setup`,
    );
    dialog.showInfo(
      `${providerOption.method?.name ?? "Authentication"} is configured outside SyPi.`,
      [],
      true,
    );

    this.editorContainer.clear();
    this.editorContainer.addChild(dialog);
    this.ui.setFocus(dialog);
    this.ui.requestRender();
  }

  private async showApiKeyLoginDialog(providerId: string, providerName: string): Promise<void> {
    const previousModel = this.session.model;

    const dialog = new LoginDialogComponent(
      this.ui,
      providerId,
      (_success, _message) => {
        // Completion handled below
      },
      providerName,
    );

    if (providerId === "amazon-bedrock") {
      dialog.showDetails([
        theme.fg("text", "You can also use an AWS profile, IAM keys, or role-based credentials."),
        theme.fg("muted", "Use /login to configure credentials."),
      ]);
    }

    this.editorContainer.clear();
    this.editorContainer.addChild(dialog);
    this.ui.setFocus(dialog);
    this.ui.requestRender();

    const restoreEditor = () => {
      this.editorContainer.clear();
      this.editorContainer.addChild(this.editor);
      this.ui.setFocus(this.editor);
      this.ui.requestRender();
    };

    try {
      await this.loginProvider(dialog, providerId, "api_key");
      restoreEditor();
      await this.completeProviderAuthentication(providerId, providerName, "api_key", previousModel);
    } catch (error: unknown) {
      restoreEditor();
      const errorMsg = error instanceof Error ? error.message : String(error);
      if (errorMsg !== "Login cancelled") {
        this.showError(`Failed to save API key for ${providerName}: ${errorMsg}`);
      }
    }
  }

  private showAuthSelect(
    dialog: LoginDialogComponent,
    prompt: Extract<AuthPrompt, { type: "select" }>,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const restoreDialog = () => {
        this.editorContainer.clear();
        this.editorContainer.addChild(dialog);
        this.ui.setFocus(dialog);
        this.ui.requestRender();
      };
      const labels = prompt.options.map((option) => option.label);
      const selector = new ExtensionSelectorComponent(
        prompt.message,
        labels,
        (optionLabel) => {
          restoreDialog();
          const id = prompt.options.find((option) => option.label === optionLabel)?.id;
          if (id) resolve(id);
          else reject(new Error("Login cancelled"));
        },
        () => {
          restoreDialog();
          reject(new Error("Login cancelled"));
        },
      );
      this.editorContainer.clear();
      this.editorContainer.addChild(selector);
      this.ui.setFocus(selector);
      this.ui.requestRender();
    });
  }

  private async showAuthPrompt(dialog: LoginDialogComponent, prompt: AuthPrompt): Promise<string> {
    let response: Promise<string>;
    if (prompt.type === "select") {
      response = this.showAuthSelect(dialog, prompt);
    } else if (prompt.type === "manual_code") {
      response = dialog.showManualInput(prompt.message);
    } else {
      response = dialog.showPrompt(prompt.message, prompt.placeholder);
    }
    if (!prompt.signal) return response;
    if (prompt.signal.aborted) throw new Error("Login cancelled");
    const signal = prompt.signal;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<string>((_resolve, reject) => {
      onAbort = () => reject(new Error("Login cancelled"));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([response, aborted]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  private notifyAuthDialog(dialog: LoginDialogComponent, event: AuthEvent): void {
    if (event.type === "auth_url") {
      dialog.showAuth(event.url, event.instructions);
    } else if (event.type === "device_code") {
      dialog.showDeviceCode(event);
      dialog.showWaiting("Waiting for authentication...");
    } else if (event.type === "info") {
      dialog.showInfo(event.message, event.links);
    } else {
      dialog.showProgress(event.message);
    }
  }

  private async loginProvider(
    dialog: LoginDialogComponent,
    providerId: string,
    method: "api_key" | "oauth",
  ): Promise<void> {
    await this.session.modelRuntime.login(providerId, method, {
      signal: dialog.signal,
      prompt: (prompt) => this.showAuthPrompt(dialog, prompt),
      notify: (event) => this.notifyAuthDialog(dialog, event),
    });
  }

  private async showLoginDialog(providerId: string, providerName: string): Promise<void> {
    const previousModel = this.session.model;
    const dialog = new LoginDialogComponent(
      this.ui,
      providerId,
      (_success, _message) => {},
      providerName,
    );
    this.editorContainer.clear();
    this.editorContainer.addChild(dialog);
    this.ui.setFocus(dialog);
    this.ui.requestRender();

    const restoreEditor = () => {
      this.editorContainer.clear();
      this.editorContainer.addChild(this.editor);
      this.ui.setFocus(this.editor);
      this.ui.requestRender();
    };

    try {
      await this.loginProvider(dialog, providerId, "oauth");
      restoreEditor();
      await this.completeProviderAuthentication(providerId, providerName, "oauth", previousModel);
    } catch (error: unknown) {
      restoreEditor();
      const errorMsg = error instanceof Error ? error.message : String(error);
      if (errorMsg !== "Login cancelled") {
        this.showError(`Failed to login to ${providerName}: ${errorMsg}`);
      }
    }
  }

  // =========================================================================
  // Command handlers
  // =========================================================================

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

    const reloadBox = new Container();
    reloadBox.addChild(new DynamicBorder(borderColor));
    reloadBox.addChild(new Spacer(1));
    reloadBox.addChild(
      new Text(
        theme.fg(
          "muted",
          "Reloading keybindings, extensions, skills, prompts, themes, and context files...",
        ),
        1,
        0,
      ),
    );
    reloadBox.addChild(new Spacer(1));
    reloadBox.addChild(new DynamicBorder(borderColor));

    const previousEditor = this.editor;
    this.editorContainer.clear();
    this.editorContainer.addChild(reloadBox);
    this.ui.setFocus(reloadBox);
    this.ui.requestRender(true);
    await new Promise((resolve) => process.nextTick(resolve));

    const dismissReloadBox = (editor: Component) => {
      this.editorContainer.clear();
      this.editorContainer.addChild(editor);
      this.ui.setFocus(editor);
      this.ui.requestRender();
    };

    let chatRestoredBeforeSessionStart = false;
    let reloadBoxDismissed = false;
    const restoreChatBeforeSessionStart = () => {
      if (chatRestoredBeforeSessionStart) {
        return;
      }
      this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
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
      this.defaultEditor.setPaddingX(editorPaddingX);
      this.defaultEditor.setAutocompleteMaxVisible(autocompleteMaxVisible);
      if (this.editor !== this.defaultEditor) {
        this.editor.setPaddingX?.(editorPaddingX);
        this.editor.setAutocompleteMaxVisible?.(autocompleteMaxVisible);
      }
      this.ui.setShowHardwareCursor(this.settingsManager.getShowHardwareCursor());
      const clearOnShrink = this.settingsManager.getClearOnShrink();
      this.ui.setClearOnShrink(clearOnShrink);
      if (!clearOnShrink && !this.activeStatusIndicator) {
        this.statusContainer.clear();
      }
      this.setupAutocompleteProvider();
      const runner = this.session.extensionRunner;
      this.setupExtensionShortcuts(runner);
      this.showLoadedResources({
        force: false,
        showDiagnosticsWhenQuiet: true,
      });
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
      dismissReloadBox(this.editor as Component);
      reloadBoxDismissed = true;
    } catch (error) {
      if (!reloadBoxDismissed) {
        dismissReloadBox(previousEditor as Component);
      }
      this.showError(`Reload failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async handleExportCommand(text: string): Promise<void> {
    const outputPath = this.getPathCommandArgument(text, "/export");

    try {
      if (outputPath?.endsWith(".jsonl")) {
        const filePath = this.session.exportToJsonl(outputPath);
        this.showStatus(`Session exported to: ${filePath}`);
      } else {
        const filePath = await this.session.exportToHtml(outputPath);
        this.showStatus(`Session exported to: ${filePath}`);
      }
    } catch (error: unknown) {
      this.showError(
        `Failed to export session: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    }
  }

  private getPathCommandArgument(text: string, command: "/export" | "/import"): string | undefined {
    if (text === command) {
      return undefined;
    }
    if (!text.startsWith(`${command} `)) {
      return undefined;
    }

    const argsString = text.slice(command.length + 1).trimStart();
    if (!argsString) {
      return undefined;
    }

    const firstChar = argsString[0];
    if (firstChar === '"' || firstChar === "'") {
      const closingQuoteIndex = argsString.indexOf(firstChar, 1);
      if (closingQuoteIndex < 0) {
        return undefined;
      }
      return argsString.slice(1, closingQuoteIndex);
    }

    const firstWhitespaceIndex = argsString.search(/\s/);
    if (firstWhitespaceIndex < 0) {
      return argsString;
    }
    return argsString.slice(0, firstWhitespaceIndex);
  }

  private async handleImportCommand(text: string): Promise<void> {
    const inputPath = this.getPathCommandArgument(text, "/import");
    if (!inputPath) {
      this.showError("Usage: /import <path.jsonl>");
      return;
    }

    const confirmed = await this.showExtensionConfirm(
      "Import session",
      `Replace current session with ${inputPath}?`,
    );
    if (!confirmed) {
      this.showStatus("Import cancelled");
      return;
    }

    try {
      this.clearStatusIndicator();
      const result = await this.runtimeHost.importFromJsonl(inputPath);
      if (result.cancelled) {
        this.showStatus("Import cancelled");
        return;
      }
      this.showStatus(`Session imported from: ${inputPath}`);
    } catch (error: unknown) {
      if (error instanceof MissingSessionCwdError) {
        const selectedCwd = await this.promptForMissingSessionCwd(error);
        if (!selectedCwd) {
          this.showStatus("Import cancelled");
          return;
        }
        const result = await this.runtimeHost.importFromJsonl(inputPath, selectedCwd);
        if (result.cancelled) {
          this.showStatus("Import cancelled");
          return;
        }
        this.showStatus(`Session imported from: ${inputPath}`);
        return;
      }
      if (error instanceof SessionImportFileNotFoundError) {
        this.showError(`Failed to import session: ${error.message}`);
        return;
      }
      await this.handleFatalRuntimeError("Failed to import session", error);
    }
  }

  private async handleCopyCommand(): Promise<void> {
    const text = this.session.getLastAssistantText();
    if (!text) {
      this.showError("No agent messages to copy yet.");
      return;
    }

    try {
      await copyToClipboard(text);
      this.showStatus("Copied last agent message to clipboard");
    } catch (error) {
      this.showError(error instanceof Error ? error.message : String(error));
    }
  }

  private handleNameCommand(text: string): void {
    const name = text.replace(/^\/name\s*/, "").trim();
    if (!name) {
      const currentName = this.sessionManager.getSessionName();
      if (currentName) {
        this.chatContainer.addChild(new Spacer(1));
        this.chatContainer.addChild(
          new Text(theme.fg("dim", `Session name: ${currentName}`), 1, 0),
        );
      } else {
        this.showWarning("Usage: /name <name>");
      }
      this.ui.requestRender();
      return;
    }

    this.session.setSessionName(name);
    const sessionName = this.sessionManager.getSessionName();
    if (sessionName !== name) {
      this.showWarning(
        `Session name was normalized from ${JSON.stringify(name)} to ${JSON.stringify(sessionName)}`,
      );
    }
    this.chatContainer.addChild(new Spacer(1));
    this.chatContainer.addChild(
      new Text(theme.fg("dim", `Session name set: ${sessionName ?? name}`), 1, 0),
    );
    this.ui.requestRender();
  }

  private handleSessionCommand(): void {
    const stats = this.session.getSessionStats();
    const sessionName = this.sessionManager.getSessionName();
    const entries = this.sessionManager.getEntries();
    const cacheWaste = computeCacheWaste(entries, this.session.modelRuntime);

    // Cost/token totals per provider/model actually used (e.g. OpenRouter `auto`
    // resolves to a concrete responseModel). Usage without model attribution is
    // grouped separately so the breakdown reconciles with the session total.
    const usageBreakdown = getUsageCostBreakdown(entries);

    let info = `${theme.bold("Session Info")}\n\n`;
    if (sessionName) {
      info += `${theme.fg("dim", "Name:")} ${sessionName}\n`;
    }
    info += `${theme.fg("dim", "File:")} ${stats.sessionFile ?? "In-memory"}\n`;
    info += `${theme.fg("dim", "ID:")} ${stats.sessionId}\n\n`;
    info += `${theme.bold("Messages")}\n`;
    info += `${theme.fg("dim", "Total:")} ${stats.totalMessages}\n`;
    info += `${theme.fg("dim", "User:")} ${stats.userMessages}\n`;
    info += `${theme.fg("dim", "Assistant:")} ${stats.assistantMessages}\n`;
    info += `${theme.fg("dim", "Tools:")} ${stats.toolCalls} calls, ${stats.toolResults} results\n\n`;
    info += `${theme.bold("Tokens")}\n`;
    // "Input" is the full prompt volume. With cache activity, split it into
    // cached (served from cache) vs uncached (everything else) - the only
    // provider-independent split. Cache writes, where reported, are a detail
    // of the uncached portion.
    const { input, cacheRead, cacheWrite } = stats.tokens;
    const promptTokens = input + cacheRead + cacheWrite;
    info += `${theme.fg("dim", "Input:")} ${promptTokens.toLocaleString()}\n`;
    if (promptTokens > 0 && (cacheRead > 0 || cacheWrite > 0)) {
      const hitRate = theme.fg("dim", `(${((cacheRead / promptTokens) * 100).toFixed(1)}%)`);
      info += `  ${theme.fg("dim", "Cached:")} ${cacheRead.toLocaleString()} ${hitRate}\n`;
      const written =
        cacheWrite > 0
          ? ` ${theme.fg("dim", `(${cacheWrite.toLocaleString()} written to cache)`)}`
          : "";
      info += `  ${theme.fg("dim", "Uncached:")} ${(input + cacheWrite).toLocaleString()}${written}\n`;
    }
    info += `${theme.fg("dim", "Output:")} ${stats.tokens.output.toLocaleString()}\n`;
    info += `${theme.fg("dim", "Total:")} ${stats.tokens.total.toLocaleString()}\n`;

    if (stats.cost > 0 || cacheWaste.missedTokens > 0) {
      info += `\n${theme.bold("Cost")}\n`;
      info += `${theme.fg("dim", "Total:")} $${stats.cost.toFixed(3)}`;
      if (usageBreakdown.length > 1) {
        for (const entry of usageBreakdown) {
          info += `\n  ${theme.fg("dim", `${entry.key}:`)} $${entry.cost.toFixed(3)} ${theme.fg("dim", `(${formatTokens(entry.tokens)} tokens)`)}`;
        }
      }
      if (cacheWaste.missedTokens > 0) {
        const missLabel = cacheWaste.missCount === 1 ? "1 miss" : `${cacheWaste.missCount} misses`;
        const detail = `${cacheWaste.missedTokens.toLocaleString()} tokens, ${missLabel}`;
        info +=
          cacheWaste.missedCost >= 0.0001
            ? `\n${theme.fg("dim", "Cache Re-billed:")} $${cacheWaste.missedCost.toFixed(3)} ${theme.fg("dim", `(${detail})`)}`
            : `\n${theme.fg("dim", "Cache Re-billed:")} ${detail}`;
      }
    }

    this.chatContainer.addChild(new Spacer(1));
    this.chatContainer.addChild(new Text(info, 1, 0));
    this.ui.requestRender();
  }

  /**
   * Get capitalized display string for an app keybinding action.
   */
  private getAppKeyDisplay(action: AppKeybinding): string {
    return keyDisplayText(action);
  }

  private async handleReviewCommand(raw: string): Promise<void> {
    await runBuiltinReview(
      {
        cwd: this.sessionManager.getCwd(),
        session: this.session,
        hasUI: this.ui !== undefined,
        mode: "tui",
        overlay: this.overlayHost(),
        atlassianActive: this.session.extensionRunner.getToolDefinition("atlassian") !== undefined,
        notify: (message, level) => this.showExtensionNotify(message, level),
      },
      raw,
    );
  }

  private async handleEffortCommand(raw: string): Promise<void> {
    await runBuiltinEffort(
      {
        hasUI: this.ui !== undefined,
        overlay: this.overlayHost(),
        notify: (message, level) => this.showExtensionNotify(message, level),
        getCurrentLevel: () => this.session.thinkingLevel,
        getDefaultLevel: () => this.session.resolveEffortDefault(),
        getModel: () => this.session.model,
        getProfileName: () => this.session.getActiveProfileName(),
        setPreferredLevel: (level) => this.session.setPreferredThinkingLevel(level),
        getListTheme: () => getSelectListTheme(),
      },
      raw,
    );
  }

  private async handleClearCommand(): Promise<void> {
    this.clearStatusIndicator();
    try {
      const result = await this.runtimeHost.newSession();
      if (result.cancelled) {
        return;
      }
      // Full slate wipe: the fresh session gets exactly ONE brand surface. The
      // home surface, streamed rows, and pending messages of the old session
      // all go — otherwise the gem would duplicate and land mid-content
      // instead of centered on the wiped surface.
      this.loadedResourcesContainer.clear();
      this.pendingMessagesContainer.clear();
      this.chatContainer.clear();
      this.compactionQueuedMessages = [];
      this.streamingComponent = undefined;
      this.streamingMessage = undefined;
      this.pendingTools.clear();
      this.chatContainer.addChild(new NewSessionComponent());
      this.ui.requestRender();
    } catch (error: unknown) {
      await this.handleFatalRuntimeError("Failed to create session", error);
    }
  }

  private handleDebugCommand(): void {
    const width = this.ui.terminal.columns;
    const height = this.ui.terminal.rows;
    const allLines = this.ui.render(width);

    const debugLogPath = getDebugLogPath();
    const debugData = [
      `Debug output at ${new Date().toISOString()}`,
      `Terminal: ${width}x${height}`,
      `Total lines: ${allLines.length}`,
      "",
      "=== All rendered lines with visible widths ===",
      ...allLines.map((line, idx) => {
        const vw = visibleWidth(line);
        const escaped = JSON.stringify(line);
        return `[${idx}] (w=${vw}) ${escaped}`;
      }),
      "",
      "=== Agent messages (JSONL) ===",
      ...this.session.messages.map((msg) => JSON.stringify(msg)),
      "",
    ].join("\n");

    fs.mkdirSync(path.dirname(debugLogPath), { recursive: true });
    fs.writeFileSync(debugLogPath, debugData);

    this.chatContainer.addChild(new Spacer(1));
    this.chatContainer.addChild(
      new Text(
        `${theme.fg("accent", "✓ Debug log written")}\n${theme.fg("muted", debugLogPath)}`,
        1,
        1,
      ),
    );
    this.ui.requestRender();
  }

  private handleArminSaysHi(): void {
    this.chatContainer.addChild(new Spacer(1));
    this.chatContainer.addChild(new ArminComponent(this.ui));
    this.ui.requestRender();
  }

  private handleDaxnuts(): void {
    this.chatContainer.addChild(new Spacer(1));
    this.chatContainer.addChild(new DaxnutsComponent(this.ui));
    this.ui.requestRender();
  }

  private checkDaxnutsEasterEgg(model: { provider: string; id: string }): void {
    if (model.provider === "opencode" && model.id.toLowerCase().includes("kimi-k2.5")) {
      this.handleDaxnuts();
    }
  }

  private async handleBashCommand(command: string, excludeFromContext = false): Promise<void> {
    const extensionRunner = this.session.extensionRunner;

    // Emit user_bash event to let extensions intercept
    const eventResult = await extensionRunner.emitUserBash({
      type: "user_bash",
      command,
      excludeFromContext,
      cwd: this.sessionManager.getCwd(),
    });

    // If extension returned a full result, use it directly
    if (eventResult?.result) {
      const result = eventResult.result;

      // Create UI component for display
      this.bashComponent = new BashExecutionComponent(command, this.ui, excludeFromContext);
      if (this.session.isStreaming) {
        this.pendingMessagesContainer.addChild(this.bashComponent);
        this.pendingBashComponents.push(this.bashComponent);
      } else {
        this.chatContainer.addChild(this.bashComponent);
      }

      // Show output and complete
      if (result.output) {
        this.bashComponent.appendOutput(result.output);
      }
      this.bashComponent.setComplete(
        result.exitCode,
        result.cancelled,
        result.truncated
          ? ({ truncated: true, content: result.output } as TruncationResult)
          : undefined,
        result.fullOutputPath,
      );

      // Record the result in session
      this.session.recordBashResult(command, result, { excludeFromContext });
      this.bashComponent = undefined;
      this.ui.requestRender();
      return;
    }

    // Normal execution path (possibly with custom operations)
    const isDeferred = this.session.isStreaming;
    this.bashComponent = new BashExecutionComponent(command, this.ui, excludeFromContext);

    if (isDeferred) {
      // Show in pending area when agent is streaming
      this.pendingMessagesContainer.addChild(this.bashComponent);
      this.pendingBashComponents.push(this.bashComponent);
    } else {
      // Show in chat immediately when agent is idle
      this.chatContainer.addChild(this.bashComponent);
    }
    this.ui.requestRender();

    try {
      const result = await this.session.executeBash(
        command,
        (chunk) => {
          if (this.bashComponent) {
            this.bashComponent.appendOutput(chunk);
            this.ui.requestRender();
          }
        },
        {
          excludeFromContext,
          ...(eventResult?.operations === undefined ? {} : { operations: eventResult.operations }),
        },
      );

      if (this.bashComponent) {
        this.bashComponent.setComplete(
          result.exitCode,
          result.cancelled,
          result.truncated
            ? ({ truncated: true, content: result.output } as TruncationResult)
            : undefined,
          result.fullOutputPath,
        );
      }
    } catch (error) {
      if (this.bashComponent) {
        this.bashComponent.setComplete(undefined, false);
      }
      this.showError(
        `Bash command failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    }

    this.bashComponent = undefined;
    this.ui.requestRender();
  }

  private async handleCompactCommand(customInstructions?: string): Promise<void> {
    this.clearStatusIndicator();

    try {
      await this.session.compact(customInstructions);
    } catch {
      // Ignore, will be emitted as an event
    }
  }

  stop(): void {
    if (this.isStopped) return;
    this.isStopped = true;
    if (this.settingsManager.getShowTerminalProgress()) {
      this.ui.terminal.setProgress(false);
    }
    this.cancelCustomSurfaceMounts();
    this.clearStatusIndicator();
    this.themeController.disableAutoSync();
    this.clearExtensionTerminalInputListeners();
    this.footer.dispose();
    this.footerDataProvider.dispose();
    if (this.unsubscribe) {
      this.unsubscribe();
    }
    this.ui.dispose();
    this.isInitialized = false;
    this.unregisterSignalHandlers();
  }
}
