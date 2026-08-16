/**
 * Host contract for the compaction subsystem plus its stateless host-level
 * operations: opt-in recovery segments, context-window model promotion, and
 * per-model compaction rules. The stateful compaction lifecycle lives in
 * compaction-controller.ts.
 */

import type { Agent, AgentMessage, StreamFn, ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Api, Model, RetryCallbacks } from "@synthryn/sypi-ai/compat";
import { getAgentDir } from "../config.ts";
import {
  type CompactionResult,
  estimateTokens,
  readCompactionCut,
  readCompactionRules,
  seedCompactionRules,
} from "./compaction/index.ts";
import {
  COMPACTION_SEGMENTS_TYPE,
  compactionSessionId,
  writeCompactionSegments,
} from "./compaction-segments.ts";
import type { ExtensionRunner } from "./extensions/index.ts";
import type { ModelRuntime } from "./model-runtime.ts";
import { readProfileBlock } from "./profile.ts";
import type { SessionManager } from "./session-manager.ts";
import type { LiveSideRequestPrefix } from "./side-request.ts";
import type { SettingsManager } from "./settings-manager.ts";

/** Session events emitted by compaction. Folded into AgentSessionEvent. */
export type CompactionEvent =
  | { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
  | {
      type: "compaction_promotion";
      reason: "threshold" | "overflow";
      previousModel: Model<Api>;
      model: Model<Api>;
    }
  | {
      type: "compaction_end";
      reason: "manual" | "threshold" | "overflow";
      result: CompactionResult | undefined;
      aborted: boolean;
      willRetry: boolean;
      errorMessage?: string;
    };

/** Request auth resolved by the session for summarization calls. */
export interface CompactionRequestAuth {
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

/** What compaction needs from AgentSession. All accessors are live. */
export interface CompactionHost {
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  cwd(): string;
  agentDir(): string;
  currentModel(): Model<Api> | undefined;
  thinkingLevel(): ThinkingLevel;
  modelRuntime(): ModelRuntime;
  extensionRunner(): ExtensionRunner;
  emit(event: CompactionEvent): void;
  /** Abort the current agent operation and wait for it to become idle. */
  abort(): Promise<void>;
  /** Pause session event processing while compaction rewrites agent state. */
  disconnectFromAgent(): void;
  reconnectToAgent(): void;
  setModel(model: Model<Api>): Promise<void>;
  getRequiredRequestAuth(model: Model<Api>): Promise<CompactionRequestAuth>;
  getSummarizationRequestAuth(model: Model<Api>): Promise<CompactionRequestAuth>;
  summarizationPrefix(): LiveSideRequestPrefix | undefined;
  summarizationStreamFunction(): StreamFn;
  summarizationRetryCallbacks(source: {
    source: "compaction";
    reason: "manual" | "threshold" | "overflow";
  }): RetryCallbacks;
  sendCustomMessage(message: {
    customType: string;
    content: string;
    display: boolean;
    details: undefined;
  }): Promise<void>;
  /** Surface a warning through the bound extension UI, if any. */
  notify(message: string, type: "warning"): void;
}

export function estimateMessagesTokens(messages: AgentMessage[]): number {
  let tokens = 0;
  for (const message of messages) {
    tokens += estimateTokens(message);
  }
  return tokens;
}

/** Persist opt-in recovery segments only after compaction crosses its boundary. */
export async function appendCompactionSegments(
  host: CompactionHost,
  preparation: {
    readonly messagesToSummarize: readonly {
      readonly role?: unknown;
      readonly content?: unknown;
    }[];
  },
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  const profile = readProfileBlock(
    {
      cwd: host.cwd(),
      agentDir: host.agentDir(),
      projectTrusted: host.settingsManager.isProjectTrusted(),
    },
    "compaction",
  );
  if (profile?.["segments"] !== true) return;
  const result = writeCompactionSegments(
    host.agentDir(),
    compactionSessionId(host.sessionManager.getSessionFile()),
    preparation.messagesToSummarize.map((message) => ({
      role: typeof message.role === "string" ? message.role : "message",
      content: message.content,
    })),
  );
  if (signal.aborted || result.pointerText === "") return;
  await host.sendCustomMessage({
    customType: COMPACTION_SEGMENTS_TYPE,
    content: result.pointerText,
    display: false,
    details: undefined,
  });
}

/** Switch to the smallest authenticated model with a strictly larger context window. */
export async function promoteForCompaction(
  host: CompactionHost,
  reason: "overflow" | "threshold",
): Promise<boolean> {
  const current = host.currentModel();
  if (!current) return false;
  const cut = readCompactionCut(host.cwd(), getAgentDir(), host.settingsManager.isProjectTrusted());
  if (!cut.promote) return false;
  const candidates = (await host.modelRuntime().getAvailable()).filter(
    (model) => (model.contextWindow ?? 0) > (current.contextWindow ?? 0),
  );
  candidates.sort(
    (left, right) =>
      (left.contextWindow ?? 0) - (right.contextWindow ?? 0) ||
      left.provider.localeCompare(right.provider) ||
      left.id.localeCompare(right.id),
  );
  for (const model of candidates) {
    if (!(await host.modelRuntime().checkAuth(model.provider))) continue;
    await host.setModel(model);
    host.emit({ type: "compaction_promotion", reason, previousModel: current, model });
    return true;
  }
  return false;
}

/** Seed per-model compaction rules and warn when compaction.json is malformed. */
export function initializeCompactionRules(host: CompactionHost): void {
  seedCompactionRules(host.agentDir());
  if (readCompactionRules(host.agentDir()).invalid) {
    host.notify(
      "sypi-compaction: compaction.json is malformed — using no per-model rules",
      "warning",
    );
  }
}
