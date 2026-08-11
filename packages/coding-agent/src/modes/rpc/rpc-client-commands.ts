import type { AgentMessage, ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { ImageContent } from "@synthryn/sypi-ai";
import type { SessionStats } from "../../core/agent-session.ts";
import type { BashResult } from "../../core/bash-executor.ts";
import type { CompactionResult } from "../../core/compaction/index.ts";
import type { SessionEntry, SessionTreeNode } from "../../core/session-manager.ts";
import type { RpcCommand, RpcResponse, RpcSessionState, RpcSlashCommand } from "./rpc-types.ts";

/** Distributive Omit that works with union types */
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** RpcCommand without the id field (for internal send) */
export type RpcCommandBody = DistributiveOmit<RpcCommand, "id">;

export interface ModelInfo {
  provider: string;
  id: string;
  contextWindow: number;
  reasoning: boolean;
}

/** Public command surface shared by the process-backed RPC client. */
export abstract class RpcClientCommands {
  protected abstract send(command: RpcCommandBody): Promise<RpcResponse>;

  protected abstract getData(response: RpcResponse): unknown;

  // =========================================================================
  // Command Methods
  // =========================================================================

  /**
   * Send a prompt to the agent.
   * Returns immediately after sending; use onEvent() to receive streaming events.
   * Use waitForIdle() to wait for completion.
   */
  async prompt(message: string, images?: ImageContent[]): Promise<void> {
    await this.send({ type: "prompt", message, ...(images === undefined ? {} : { images }) });
  }

  /**
   * Queue a steering message to interrupt the agent mid-run.
   */
  async steer(message: string, images?: ImageContent[]): Promise<void> {
    await this.send({ type: "steer", message, ...(images === undefined ? {} : { images }) });
  }

  /**
   * Queue a follow-up message to be processed after the agent finishes.
   */
  async followUp(message: string, images?: ImageContent[]): Promise<void> {
    await this.send({ type: "follow_up", message, ...(images === undefined ? {} : { images }) });
  }

  /**
   * Abort current operation.
   */
  async abort(): Promise<void> {
    await this.send({ type: "abort" });
  }

  /**
   * Start a new session, optionally with parent tracking.
   * @param parentSession - Optional parent session path for lineage tracking
   * @returns Object with `cancelled: true` if an extension cancelled the new session
   */
  async newSession(parentSession?: string): Promise<{ cancelled: boolean }> {
    const response = await this.send({
      type: "new_session",
      ...(parentSession === undefined ? {} : { parentSession }),
    });
    return this.getData(response) as { cancelled: boolean };
  }

  /**
   * Get current session state.
   */
  async getState(): Promise<RpcSessionState> {
    const response = await this.send({ type: "get_state" });
    return this.getData(response) as RpcSessionState;
  }

  /**
   * Set model by provider and ID.
   */
  async setModel(provider: string, modelId: string): Promise<{ provider: string; id: string }> {
    const response = await this.send({ type: "set_model", provider, modelId });
    return this.getData(response) as { provider: string; id: string };
  }

  /**
   * Cycle to next model.
   */
  async cycleModel(): Promise<{
    model: { provider: string; id: string };
    thinkingLevel: ThinkingLevel;
  } | null> {
    const response = await this.send({ type: "cycle_model" });
    return this.getData(response) as {
      model: { provider: string; id: string };
      thinkingLevel: ThinkingLevel;
    } | null;
  }

  /**
   * Get list of available models.
   */
  async getAvailableModels(): Promise<ModelInfo[]> {
    const response = await this.send({ type: "get_available_models" });
    return (this.getData(response) as { models: ModelInfo[] }).models;
  }

  /**
   * Set thinking level.
   */
  async setThinkingLevel(level: ThinkingLevel): Promise<void> {
    await this.send({ type: "set_thinking_level", level });
  }

  /**
   * Cycle thinking level.
   */
  async cycleThinkingLevel(): Promise<{ level: ThinkingLevel } | null> {
    const response = await this.send({ type: "cycle_thinking_level" });
    return this.getData(response) as { level: ThinkingLevel } | null;
  }

  /**
   * Get list of available thinking levels for the current model.
   */
  async getAvailableThinkingLevels(): Promise<ThinkingLevel[]> {
    const response = await this.send({ type: "get_available_thinking_levels" });
    return (this.getData(response) as { levels: ThinkingLevel[] }).levels;
  }

  /**
   * Set steering mode.
   */
  async setSteeringMode(mode: "all" | "one-at-a-time"): Promise<void> {
    await this.send({ type: "set_steering_mode", mode });
  }

  /**
   * Set follow-up mode.
   */
  async setFollowUpMode(mode: "all" | "one-at-a-time"): Promise<void> {
    await this.send({ type: "set_follow_up_mode", mode });
  }

  /**
   * Compact session context.
   */
  async compact(customInstructions?: string): Promise<CompactionResult> {
    const response = await this.send({
      type: "compact",
      ...(customInstructions === undefined ? {} : { customInstructions }),
    });
    return this.getData(response) as CompactionResult;
  }

  /**
   * Set auto-compaction enabled/disabled.
   */
  async setAutoCompaction(enabled: boolean): Promise<void> {
    await this.send({ type: "set_auto_compaction", enabled });
  }

  /**
   * Set auto-retry enabled/disabled.
   */
  async setAutoRetry(enabled: boolean): Promise<void> {
    await this.send({ type: "set_auto_retry", enabled });
  }

  /**
   * Abort in-progress retry.
   */
  async abortRetry(): Promise<void> {
    await this.send({ type: "abort_retry" });
  }

  /**
   * Execute a bash command.
   */
  async bash(command: string): Promise<BashResult> {
    const response = await this.send({ type: "bash", command });
    return this.getData(response) as BashResult;
  }

  /**
   * Abort running bash command.
   */
  async abortBash(): Promise<void> {
    await this.send({ type: "abort_bash" });
  }

  /**
   * Get session statistics.
   */
  async getSessionStats(): Promise<SessionStats> {
    const response = await this.send({ type: "get_session_stats" });
    return this.getData(response) as SessionStats;
  }

  /**
   * Export session to HTML.
   */
  async exportHtml(outputPath?: string): Promise<{ path: string }> {
    const response = await this.send({
      type: "export_html",
      ...(outputPath === undefined ? {} : { outputPath }),
    });
    return this.getData(response) as { path: string };
  }

  /**
   * Switch to a different session file.
   * @returns Object with `cancelled: true` if an extension cancelled the switch
   */
  async switchSession(sessionPath: string): Promise<{ cancelled: boolean }> {
    const response = await this.send({ type: "switch_session", sessionPath });
    return this.getData(response) as { cancelled: boolean };
  }

  /**
   * Fork from a specific message.
   * @returns Object with `text` (the message text) and `cancelled` (if extension cancelled)
   */
  async fork(entryId: string): Promise<{ text: string; cancelled: boolean }> {
    const response = await this.send({ type: "fork", entryId });
    return this.getData(response) as { text: string; cancelled: boolean };
  }

  /**
   * Clone the current active branch into a new session.
   * @returns Object with `cancelled: true` if an extension cancelled the clone
   */
  async clone(): Promise<{ cancelled: boolean }> {
    const response = await this.send({ type: "clone" });
    return this.getData(response) as { cancelled: boolean };
  }

  /**
   * Get messages available for forking.
   */
  async getForkMessages(): Promise<Array<{ entryId: string; text: string }>> {
    const response = await this.send({ type: "get_fork_messages" });
    return (this.getData(response) as { messages: Array<{ entryId: string; text: string }> })
      .messages;
  }

  /**
   * Get session entries in append order, optionally only those after the `since` entry id.
   */
  async getEntries(since?: string): Promise<{ entries: SessionEntry[]; leafId: string | null }> {
    const response = await this.send({
      type: "get_entries",
      ...(since === undefined ? {} : { since }),
    });
    return this.getData(response) as { entries: SessionEntry[]; leafId: string | null };
  }

  /**
   * Get the session entry tree.
   */
  async getTree(): Promise<{ tree: SessionTreeNode[]; leafId: string | null }> {
    const response = await this.send({ type: "get_tree" });
    return this.getData(response) as { tree: SessionTreeNode[]; leafId: string | null };
  }

  /**
   * Get text of last assistant message.
   */
  async getLastAssistantText(): Promise<string | null> {
    const response = await this.send({ type: "get_last_assistant_text" });
    return (this.getData(response) as { text: string | null }).text;
  }

  /**
   * Set the session display name.
   */
  async setSessionName(name: string): Promise<void> {
    await this.send({ type: "set_session_name", name });
  }

  /**
   * Get all messages in the session.
   */
  async getMessages(): Promise<AgentMessage[]> {
    const response = await this.send({ type: "get_messages" });
    return (this.getData(response) as { messages: AgentMessage[] }).messages;
  }

  /**
   * Get available commands (extension commands, prompt templates, skills).
   */
  async getCommands(): Promise<RpcSlashCommand[]> {
    const response = await this.send({ type: "get_commands" });
    return (this.getData(response) as { commands: RpcSlashCommand[] }).commands;
  }
}
