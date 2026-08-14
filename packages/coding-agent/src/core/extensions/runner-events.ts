/**
 * Extension event dispatch for the extension runner.
 */

import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { ImageContent, ProviderHeaders } from "@synthryn/sypi-ai";
import { type ContextAppendCoordinator, type ContextAppendReservation } from "../context-append.ts";
import type { BuildSystemPromptOptions } from "../system-prompt.ts";
import type { UserHookEvent } from "../user-hooks.ts";
import { runWithToolAuthority } from "../tool-authority.ts";
import { sanitizeToolPairs } from "../tool-pairs.ts";
import type { CoreStatuslineHooks } from "./core-statusline-hooks.ts";
import type {
  BeforeAgentStartEvent,
  BeforeAgentStartEventResult,
  BeforeProviderHeadersEvent,
  BeforeProviderRequestEvent,
  ContextEvent,
  ContextEventResult,
  Extension,
  ExtensionContext,
  ExtensionError,
  ExtensionRuntime,
  InputEvent,
  InputEventResult,
  MessageEndEvent,
  MessageEndEventResult,
  ResourcesDiscoverEvent,
  ResourcesDiscoverResult,
  ToolCallEvent,
  ToolCallEventResult,
  ToolResultEvent,
  ToolResultEventResult,
  UserBashEvent,
  UserBashEventResult,
} from "./types.ts";

type ExtensionErrorInput = Omit<ExtensionError, "stack"> & { stack?: string | undefined };

export interface ExtensionEventDispatcherDeps {
  readonly extensions: readonly Extension[];
  readonly runtime: ExtensionRuntime;
  readonly coreStatuslineHooks: CoreStatuslineHooks;
  readonly createContext: () => ExtensionContext;
  readonly emitUserHooks: (event: UserHookEvent) => Promise<void>;
  readonly emitError: (error: ExtensionErrorInput) => void;
  readonly getContextAppendCoordinator: () => ContextAppendCoordinator;
  readonly retainContextAppends: ExtensionEventDispatcherRetainContextAppends;
  readonly assertActive: () => void;
  readonly getGeneration: () => number;
  readonly isGenerationCurrent: (generation: number) => boolean;
}

type ExtensionEventDispatcherRetainContextAppends = (
  reservations: readonly ContextAppendReservation[],
  messages: readonly AgentMessage[],
) => ContextAppendReservation[];

export interface BeforeAgentStartDispatchResult {
  messages?: NonNullable<BeforeAgentStartEventResult["message"]>[];
  systemPrompt?: string;
}

export class ExtensionEventDispatcher {
  private readonly deps: ExtensionEventDispatcherDeps;

  constructor(deps: ExtensionEventDispatcherDeps) {
    this.deps = deps;
  }

  private get extensions(): readonly Extension[] {
    return this.deps.extensions;
  }

  private get runtime(): ExtensionRuntime {
    return this.deps.runtime;
  }

  private get coreStatuslineHooks(): CoreStatuslineHooks {
    return this.deps.coreStatuslineHooks;
  }

  private get contextAppendCoordinator(): ContextAppendCoordinator {
    return this.deps.getContextAppendCoordinator();
  }

  private createContext(): ExtensionContext {
    return this.deps.createContext();
  }

  private emitUserHooks(event: UserHookEvent): Promise<void> {
    return this.deps.emitUserHooks(event);
  }

  private emitError(error: ExtensionErrorInput): void {
    this.deps.emitError(error);
  }

  private assertActive(): void {
    this.deps.assertActive();
  }

  private getGeneration(): number {
    return this.deps.getGeneration();
  }

  private isGenerationCurrent(generation: number): boolean {
    return this.deps.isGenerationCurrent(generation);
  }

  async emitMessageEnd(event: MessageEndEvent): Promise<AgentMessage | undefined> {
    const generation = this.getGeneration();
    const ctx = this.createContext();
    this.coreStatuslineHooks.messageEnd(event, ctx);
    let currentMessage = event.message;
    let modified = false;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("message_end");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const currentEvent: MessageEndEvent = { ...event, message: currentMessage };
          const handlerResult = (await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(currentEvent, ctx),
          )) as MessageEndEventResult | undefined;
          if (!this.isGenerationCurrent(generation)) return undefined;
          if (!handlerResult?.message) continue;

          if (handlerResult.message.role !== currentMessage.role) {
            this.emitError({
              extensionPath: ext.path,
              event: "message_end",
              error: "message_end handlers must return a message with the same role",
            });
            continue;
          }

          currentMessage = handlerResult.message;
          modified = true;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "message_end",
            error: message,
            stack,
          });
        }
      }
    }

    return modified ? currentMessage : undefined;
  }

  async emitToolResult(event: ToolResultEvent): Promise<ToolResultEventResult | undefined> {
    const generation = this.getGeneration();
    const ctx = this.createContext();
    // Handlers may return an explicit replacement, but must not mutate the
    // tool-owned result before the package finalizer applies its policy.
    const currentEvent: ToolResultEvent = structuredClone(event);
    let modified = false;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("tool_result");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const handlerResult = (await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(currentEvent, ctx),
          )) as ToolResultEventResult | undefined;
          if (!this.isGenerationCurrent(generation)) return undefined;
          if (!handlerResult) continue;

          if (handlerResult.content !== undefined) {
            currentEvent.content = handlerResult.content;
            modified = true;
          }
          if (handlerResult.details !== undefined) {
            currentEvent.details = handlerResult.details;
            modified = true;
          }
          if (handlerResult.isError !== undefined) {
            currentEvent.isError = handlerResult.isError;
            modified = true;
          }
          if (handlerResult.usage !== undefined) {
            currentEvent.usage = handlerResult.usage;
            modified = true;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "tool_result",
            error: message,
            stack,
          });
        }
      }
    }

    if (!modified) {
      return undefined;
    }

    return {
      content: currentEvent.content,
      details: currentEvent.details,
      isError: currentEvent.isError,
      ...(currentEvent.usage === undefined ? {} : { usage: currentEvent.usage }),
    };
  }

  async emitToolCall(event: ToolCallEvent): Promise<ToolCallEventResult | undefined> {
    const generation = this.getGeneration();
    const ctx = this.createContext();
    let result: ToolCallEventResult | undefined;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("tool_call");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        let handlerResult: unknown;
        try {
          handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (!this.isGenerationCurrent(generation)) return undefined;
        } catch (err) {
          // Unlike the sibling emit* methods this one cannot carry on: a tool_call
          // handler exists to veto a call, so a handler whose verdict is unknown blocks.
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({ extensionPath: ext.path, event: "tool_call", error: message, stack });
          return {
            block: true,
            reason: `extension ${ext.path} failed: ${message}. Repair or disable the failing extension, then retry the call.`,
          };
        }

        if (handlerResult) {
          result = handlerResult as ToolCallEventResult;
          if (result.block) {
            return result;
          }
        }
      }
    }

    return result;
  }

  async emitUserBash(event: UserBashEvent): Promise<UserBashEventResult | undefined> {
    const generation = this.getGeneration();
    const ctx = this.createContext();

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("user_bash");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (!this.isGenerationCurrent(generation)) return undefined;
          if (handlerResult) {
            return handlerResult as UserBashEventResult;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "user_bash",
            error: message,
            stack,
          });
        }
      }
    }

    return undefined;
  }

  async emitContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
    const generation = this.getGeneration();
    const ctx = this.createContext();
    let currentMessages = structuredClone(messages);
    const contextAppends: ContextEventResult["contextAppends"][] = [];

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("context");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const event: ContextEvent = { type: "context", messages: currentMessages };
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (!this.isGenerationCurrent(generation)) return messages;

          if (handlerResult) {
            const result = handlerResult as ContextEventResult;
            if (result.messages) currentMessages = result.messages;
            if (result.contextAppends) contextAppends.push(result.contextAppends);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "context",
            error: message,
            stack,
          });
        }
      }
    }

    const candidates = contextAppends.flatMap((append) => append ?? []);
    await this.contextAppendCoordinator.reconcile(candidates.map((candidate) => candidate.id));
    if (!this.isGenerationCurrent(generation)) return messages;
    const offeredAppends = await this.contextAppendCoordinator.offerAll(candidates);
    if (!this.isGenerationCurrent(generation)) return messages;
    const reservations: ContextAppendReservation[] = [];
    const unsettled = new Set<ContextAppendReservation>();
    try {
      for (const offered of offeredAppends) {
        if (!offered.reserved) continue;
        reservations.push(offered.reservation);
        unsettled.add(offered.reservation);
      }
      for (const [index, offered] of offeredAppends.entries()) {
        const required = candidates[index]?.required ?? false;
        if (!offered.reserved) {
          if (required) throw new Error(`context append refused: ${offered.reason}`);
        }
      }

      const retained = this.deps.retainContextAppends(reservations, currentMessages);
      if (!this.isGenerationCurrent(generation)) {
        for (const reservation of reservations) {
          await this.contextAppendCoordinator.discard(reservation);
          unsettled.delete(reservation);
        }
        return messages;
      }
      for (const reservation of reservations) {
        if (retained.includes(reservation)) continue;
        await this.contextAppendCoordinator.discard(reservation);
        unsettled.delete(reservation);
      }
      const result = sanitizeToolPairs([
        ...retained.map((reservation) => reservation.candidate.content),
        ...currentMessages,
      ]);
      for (const reservation of retained) {
        if (!this.isGenerationCurrent(generation)) {
          await this.contextAppendCoordinator.discard(reservation);
          unsettled.delete(reservation);
          continue;
        }
        await this.contextAppendCoordinator.commit(reservation);
        unsettled.delete(reservation);
      }
      return result;
    } catch (error) {
      await Promise.all(
        [...unsettled].map((reservation) => this.contextAppendCoordinator.discard(reservation)),
      );
      throw error;
    }
  }

  async emitBeforeProviderRequest(payload: unknown): Promise<unknown> {
    const generation = this.getGeneration();
    const ctx = this.createContext();
    let currentPayload = payload;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("before_provider_request");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const event: BeforeProviderRequestEvent = {
            type: "before_provider_request",
            payload: currentPayload,
          };
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (!this.isGenerationCurrent(generation)) return payload;
          if (handlerResult !== undefined) {
            currentPayload = handlerResult;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "before_provider_request",
            error: message,
            stack,
          });
        }
      }
    }

    return currentPayload;
  }

  async emitBeforeProviderHeaders(headers: ProviderHeaders): Promise<ProviderHeaders> {
    const generation = this.getGeneration();
    const ctx = this.createContext();

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("before_provider_headers");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          // Handlers mutate `headers` in place; the return value is ignored.
          const event: BeforeProviderHeadersEvent = {
            type: "before_provider_headers",
            headers,
          };
          await runWithToolAuthority(this.runtime.toolAuthority, () => handler(event, ctx));
          if (!this.isGenerationCurrent(generation)) return headers;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "before_provider_headers",
            error: message,
            stack,
          });
        }
      }
    }

    return headers;
  }

  async emitBeforeAgentStart(
    prompt: string,
    images: ImageContent[] | undefined,
    systemPrompt: string,
    systemPromptOptions: BuildSystemPromptOptions,
  ): Promise<BeforeAgentStartDispatchResult | undefined> {
    const generation = this.getGeneration();
    let currentSystemPrompt = systemPrompt;
    const ctx = Object.defineProperties(
      {},
      Object.getOwnPropertyDescriptors(this.createContext()),
    ) as ExtensionContext;
    ctx.getSystemPrompt = () => {
      this.assertActive();
      return currentSystemPrompt;
    };
    const messages: NonNullable<BeforeAgentStartEventResult["message"]>[] = [];
    let systemPromptModified = false;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("before_agent_start");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const event: BeforeAgentStartEvent = {
            type: "before_agent_start",
            prompt,
            ...(images === undefined ? {} : { images }),
            systemPrompt: currentSystemPrompt,
            systemPromptOptions,
          };
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (!this.isGenerationCurrent(generation)) return undefined;

          if (handlerResult) {
            const result = handlerResult as BeforeAgentStartEventResult;
            if (result.message) {
              messages.push(result.message);
            }
            if (result.systemPrompt !== undefined) {
              currentSystemPrompt = result.systemPrompt;
              systemPromptModified = true;
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "before_agent_start",
            error: message,
            stack,
          });
        }
      }
    }

    if (messages.length > 0 || systemPromptModified) {
      return {
        ...(messages.length > 0 ? { messages } : {}),
        ...(systemPromptModified ? { systemPrompt: currentSystemPrompt } : {}),
      };
    }

    return undefined;
  }

  async emitResourcesDiscover(
    cwd: string,
    reason: ResourcesDiscoverEvent["reason"],
  ): Promise<{
    skillPaths: Array<{ path: string; extensionPath: string }>;
    promptPaths: Array<{ path: string; extensionPath: string }>;
    themePaths: Array<{ path: string; extensionPath: string }>;
  }> {
    const generation = this.getGeneration();
    const ctx = this.createContext();
    const skillPaths: Array<{ path: string; extensionPath: string }> = [];
    const promptPaths: Array<{ path: string; extensionPath: string }> = [];
    const themePaths: Array<{ path: string; extensionPath: string }> = [];

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("resources_discover");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const event: ResourcesDiscoverEvent = { type: "resources_discover", cwd, reason };
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (!this.isGenerationCurrent(generation)) {
            return { skillPaths: [], promptPaths: [], themePaths: [] };
          }
          const result = handlerResult as ResourcesDiscoverResult | undefined;

          if (result?.skillPaths?.length) {
            skillPaths.push(
              ...result.skillPaths.map((path) => ({ path, extensionPath: ext.path })),
            );
          }
          if (result?.promptPaths?.length) {
            promptPaths.push(
              ...result.promptPaths.map((path) => ({ path, extensionPath: ext.path })),
            );
          }
          if (result?.themePaths?.length) {
            themePaths.push(
              ...result.themePaths.map((path) => ({ path, extensionPath: ext.path })),
            );
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "resources_discover",
            error: message,
            stack,
          });
        }
      }
    }

    return { skillPaths, promptPaths, themePaths };
  }

  /** Emit input event. Transforms chain, "handled" short-circuits. */
  async emitInput(
    text: string,
    images: ImageContent[] | undefined,
    source: InputEvent["source"],
    streamingBehavior?: "steer" | "followUp",
  ): Promise<InputEventResult> {
    const generation = this.getGeneration();
    await this.emitUserHooks("input");
    if (!this.isGenerationCurrent(generation)) return { action: "continue" };
    const ctx = this.createContext();
    let currentText = text;
    let currentImages = images;

    for (const ext of this.extensions) {
      for (const handler of ext.handlers.get("input") ?? []) {
        try {
          const event: InputEvent = {
            type: "input",
            text: currentText,
            ...(currentImages === undefined ? {} : { images: currentImages }),
            source,
            ...(streamingBehavior === undefined ? {} : { streamingBehavior }),
          };
          const result = (await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          )) as InputEventResult | undefined;
          if (!this.isGenerationCurrent(generation)) return { action: "continue" };
          if (result?.action === "handled") return result;
          if (result?.action === "transform") {
            currentText = result.text;
            currentImages = result.images ?? currentImages;
          }
        } catch (err) {
          this.emitError({
            extensionPath: ext.path,
            event: "input",
            error: err instanceof Error ? err.message : String(err),
            stack: err instanceof Error ? err.stack : undefined,
          });
        }
      }
    }
    return currentText !== text || currentImages !== images
      ? {
          action: "transform",
          text: currentText,
          ...(currentImages === undefined ? {} : { images: currentImages }),
        }
      : { action: "continue" };
  }
}
