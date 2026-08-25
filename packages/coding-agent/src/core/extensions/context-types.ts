/**
 * The context objects handed to extension code: the base context every event
 * handler receives, and the wider surfaces reserved for user-initiated
 * commands and for the session that replaces the current one.
 */

import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Api, ImageContent, Model, TextContent } from "@synthryn/sypi-ai";
import type { CompactionResult } from "../compaction/index.ts";
import type { ContextRuntimeSnapshot } from "../context-runtime-snapshot.ts";
import type { ProfileIdentity } from "../profile-context.ts";
import type { CustomMessage } from "../messages.ts";
import type { ModelRegistry } from "../model-registry.ts";
import type { RequirementDisclosure } from "../package-manager.ts";
import type { SafeHttpRequest, SafeHttpResponse } from "../safe-http.ts";
import type { ReadonlySessionManager, SessionManager } from "../session-manager.ts";
import type { BuildSystemPromptOptions } from "../system-prompt.ts";
import type { CheapQueryHost, ExtensionOAuthHost, ProviderAuthHost } from "./auth-types.ts";
import type { ExtensionUIContext } from "./ui-types.ts";

export interface ContextUsage {
  /** Estimated context tokens, or null if unknown (e.g. right after compaction, before next LLM response). */
  tokens: number | null;
  contextWindow: number;
  /** Context usage as percentage of context window, or null if tokens is unknown. */
  percent: number | null;
}

export interface CompactOptions {
  customInstructions?: string;
  onComplete?: (result: CompactionResult) => void;
  onError?: (error: Error) => void;
}

/**
 * Context passed to extension event handlers.
 */
export type ExtensionMode = "tui" | "rpc" | "json" | "print";

export interface ExtensionContext {
  /** UI methods for user interaction */
  ui: ExtensionUIContext;
  /** Current run mode. Use "tui" to guard terminal-only UI such as custom components. */
  mode: ExtensionMode;
  /** Whether dialog-capable UI is available (true in TUI and RPC modes) */
  hasUI: boolean;
  /** Current working directory */
  cwd: string;
  /** Session manager (read-only) */
  sessionManager: ReadonlySessionManager;
  /** Model registry for API key resolution */
  modelRegistry: ModelRegistry;
  /** Current model (may be undefined) */
  model: Model<Api> | undefined;
  /** Current thinking level, when provided by the session runtime. */
  thinkingLevel?: ThinkingLevel;
  /** Whether the agent is idle (not streaming) */
  isIdle(): boolean;
  /** Whether project-local trust is active for this context. */
  isProjectTrusted(): boolean;
  /** Host-resolved active profile name for status and settings surfaces. */
  readonly activeProfileName?: string;
  /** Non-secret profile identity inherited by profile-bound child runtimes. */
  readonly profileIdentity?: ProfileIdentity;
  /** Read one block from the active global profile and its trusted project layer. */
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
  /** Update one block in the active global profile while preserving sibling settings. */
  updateScopedSettings(
    name: string,
    update: (
      current: Readonly<Record<string, unknown>> | undefined,
    ) => Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>>;
  /** The current abort signal, or undefined when the agent is not streaming. */
  signal: AbortSignal | undefined;
  /** Abort the current agent operation */
  abort(): void;
  /** Whether there are queued messages waiting */
  hasPendingMessages(): boolean;
  /** Subscribe to session queue changes without exposing session internals. */
  subscribeQueueUpdates?: (
    listener: (event: { steering: readonly string[]; followUp: readonly string[] }) => void,
  ) => () => void;
  /** Rewind the active conversation after the current tool turn has settled. */
  rewindConversation?(targetId: string): Promise<{ cancelled: boolean }>;
  /** Gracefully shutdown pi and exit. Available in all contexts. */
  shutdown(): void;
  /** Get current context usage for the active model. */
  getContextUsage(): ContextUsage | undefined;
  /** Trigger compaction without awaiting completion. */
  compact(options?: CompactOptions): void;
  /** Get the current effective system prompt. */
  getSystemPrompt(): string;
  /** Read the session-owned immutable context captured for the active request. */
  getContextRuntimeSnapshot(): ContextRuntimeSnapshot | undefined;
  /** Host-executed provider authentication; credentials never cross this boundary. */
  readonly providerAuth: ProviderAuthHost;
  /** Host-executed OAuth flows and scoped credential operations. */
  readonly oauth: ExtensionOAuthHost;
  /** Run one bounded query through host-selected live model, credential, budget, cancellation, and redaction policy. */
  readonly cheapQuery: CheapQueryHost;
  /** Fetch bounded public HTTP through the host's fail-closed URL and DNS policy. */
  safeHttpGet(request: SafeHttpRequest): Promise<SafeHttpResponse>;
}

/**
 * Extended context for command handlers.
 * Includes session control methods only safe in user-initiated commands.
 */
export interface ExtensionCommandContext extends ExtensionContext {
  /** Run user text through the same command, skill, and prompt-template path as CLI/TUI input. */
  prompt?: (
    text: string,
    options?: { deliverAs?: "steer" | "followUp"; images?: ImageContent[] },
  ) => Promise<void>;

  /** Get the current base system-prompt construction options. */
  getSystemPromptOptions(): BuildSystemPromptOptions;

  /** Wait for the agent to finish streaming */
  waitForIdle(): Promise<void>;

  /** Start a new session, optionally with initialization. */
  newSession(options?: {
    parentSession?: string;
    setup?: (sessionManager: SessionManager) => Promise<void>;
    withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
  }): Promise<{ cancelled: boolean }>;

  /** Fork from a specific entry, creating a new session file. */
  fork(
    entryId: string,
    options?: {
      position?: "before" | "at";
      withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
    },
  ): Promise<{ cancelled: boolean }>;

  /** Navigate to a different point in the session tree. */
  navigateTree(
    targetId: string,
    options?: {
      summarize?: boolean;
      customInstructions?: string;
      replaceInstructions?: boolean;
      label?: string;
    },
  ): Promise<{ cancelled: boolean }>;

  /** Switch to a different session file. */
  switchSession(
    sessionPath: string,
    options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
  ): Promise<{ cancelled: boolean }>;

  /** Rebind the active session and its cwd-scoped resources to another directory. */
  changeDirectory(
    cwd: string,
    options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
  ): Promise<void>;

  /** Reload extensions, skills, prompts, themes, and context files. */
  reload(): Promise<void>;

  /** Materialize one optional package after host validation of its accepted disclosure. */
  materializeOptionalPackage(receipt: RequirementDisclosure): Promise<void>;
}

/**
 * Fresh command-capable context bound to the replacement session after a session switch.
 *
 * This is passed to `withSession()` callbacks on `newSession()`, `fork()`, and `switchSession()`.
 */
export interface ReplacedSessionContext extends ExtensionCommandContext {
  sendMessage<T = unknown>(
    message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
    options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
  ): Promise<void>;

  sendUserMessage(
    content: string | (TextContent | ImageContent)[],
    options?: { deliverAs?: "steer" | "followUp" },
  ): Promise<void>;
}
