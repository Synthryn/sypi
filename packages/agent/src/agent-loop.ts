/**
 * Agent loop that works with AgentMessage throughout.
 * Transforms to Message[] only at the LLM call boundary.
 */

import {
  type Api,
  type AssistantMessage,
  type Context,
  EventStream,
  type Model,
  type ToolResultMessage,
  validateToolArguments,
} from "@synthryn/sypi-ai";
import { getDefaultStreamFn } from "./stream-fn.ts";
import { resolveMaxParallelToolCalls, resolveToolTimeoutMs } from "./tool-execution-policy.ts";
import type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  AgentToolCall,
  AgentToolResult,
  StreamFn,
} from "./types.ts";

export type AgentEventSink = (event: AgentEvent) => Promise<void> | void;

/**
 * Assistant message that stands in for a turn the loop could not produce.
 * Runtimes report a failed run as this message so consumers see one message
 * shape whether the turn ended normally, was aborted, or threw.
 */
export function createAgentFailureMessage(
  model: Model<Api>,
  error: unknown,
  aborted: boolean,
): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "" }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: aborted ? "aborted" : "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  };
}

/**
 * Terminate a stream whose loop threw. Without this the stream never ends and
 * consumers iterating it wait forever, and the rejection is never handled.
 */
function endStreamWithFailure(
  stream: EventStream<AgentEvent, AgentMessage[]>,
  model: Model<Api>,
  signal: AbortSignal | undefined,
  error: unknown,
): void {
  const failureMessage = createAgentFailureMessage(model, error, signal?.aborted === true);
  stream.push({ type: "message_start", message: failureMessage });
  stream.push({ type: "message_end", message: failureMessage });
  stream.push({ type: "turn_end", message: failureMessage, toolResults: [] });
  stream.push({ type: "agent_end", messages: [failureMessage] });
  stream.end([failureMessage]);
}

/**
 * Start an agent loop with a new prompt message.
 * The prompt is added to the context and events are emitted for it.
 */
export function agentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
  const stream = createAgentStream();

  void runAgentLoop(
    prompts,
    context,
    config,
    async (event) => {
      stream.push(event);
    },
    signal,
    streamFn,
  ).then(
    (messages) => stream.end(messages),
    (error: unknown) => endStreamWithFailure(stream, config.model, signal, error),
  );

  return stream;
}

/**
 * Continue an agent loop from the current context without adding a new message.
 * Used for retries - context already has user message or tool results.
 *
 * **Important:** The last message in context must convert to a `user` or `toolResult` message
 * via `convertToLlm`. If it doesn't, the LLM provider will reject the request.
 * This cannot be validated here since `convertToLlm` is only called once per turn.
 */
export function agentLoopContinue(
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
  if (context.messages.length === 0) {
    throw new Error("Cannot continue: no messages in context");
  }

  if (context.messages[context.messages.length - 1].role === "assistant") {
    throw new Error("Cannot continue from message role: assistant");
  }

  const stream = createAgentStream();

  void runAgentLoopContinue(
    context,
    config,
    async (event) => {
      stream.push(event);
    },
    signal,
    streamFn,
  ).then(
    (messages) => stream.end(messages),
    (error: unknown) => endStreamWithFailure(stream, config.model, signal, error),
  );

  return stream;
}

export async function runAgentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
): Promise<AgentMessage[]> {
  const newMessages: AgentMessage[] = [...prompts];
  const currentContext: AgentContext = {
    ...context,
    messages: [...context.messages, ...prompts],
  };

  await emit({ type: "agent_start" });
  await emit({ type: "turn_start" });
  for (const prompt of prompts) {
    await emit({ type: "message_start", message: prompt });
    await emit({ type: "message_end", message: prompt });
  }

  await runLoop(
    currentContext,
    newMessages,
    config,
    signal,
    emit,
    streamFn ?? getDefaultStreamFn(),
  );
  return newMessages;
}

export async function runAgentLoopContinue(
  context: AgentContext,
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal: AbortSignal | undefined,
  streamFn: StreamFn,
): Promise<AgentMessage[]> {
  if (context.messages.length === 0) {
    throw new Error("Cannot continue: no messages in context");
  }

  if (context.messages[context.messages.length - 1].role === "assistant") {
    throw new Error("Cannot continue from message role: assistant");
  }

  const newMessages: AgentMessage[] = [];
  const currentContext: AgentContext = { ...context };

  await emit({ type: "agent_start" });
  await emit({ type: "turn_start" });

  await runLoop(
    currentContext,
    newMessages,
    config,
    signal,
    emit,
    streamFn ?? getDefaultStreamFn(),
  );
  return newMessages;
}

function createAgentStream(): EventStream<AgentEvent, AgentMessage[]> {
  return new EventStream<AgentEvent, AgentMessage[]>(
    (event: AgentEvent) => event.type === "agent_end",
    (event: AgentEvent) => (event.type === "agent_end" ? event.messages : []),
  );
}

async function endAbortedTurn(
  currentContext: AgentContext,
  newMessages: AgentMessage[],
  config: AgentLoopConfig,
  emit: AgentEventSink,
): Promise<void> {
  const message = createAgentFailureMessage(config.model, "Operation aborted", true);
  currentContext.messages.push(message);
  newMessages.push(message);
  await emit({ type: "message_start", message });
  await emit({ type: "message_end", message });
  await emit({ type: "turn_end", message, toolResults: [] });
  await emit({ type: "agent_end", messages: newMessages });
}

/**
 * Main loop logic shared by agentLoop and agentLoopContinue.
 */
async function runLoop(
  initialContext: AgentContext,
  newMessages: AgentMessage[],
  initialConfig: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
  streamFunction: StreamFn,
): Promise<void> {
  let currentContext = initialContext;
  let config = initialConfig;
  let firstTurn = true;
  // Check for steering messages at start (user may have typed while waiting)
  let pendingMessages: AgentMessage[] = signal?.aborted
    ? []
    : (await config.getSteeringMessages?.()) || [];
  let restorePendingMessages = config.restoreSteeringMessages;

  // Outer loop: continues when queued follow-up messages arrive after agent would stop
  while (true) {
    let hasMoreToolCalls = true;

    // Inner loop: process tool calls and steering messages
    while (hasMoreToolCalls || pendingMessages.length > 0) {
      if (signal?.aborted) {
        restorePendingMessages?.(pendingMessages);
        if (firstTurn) {
          await endAbortedTurn(currentContext, newMessages, config, emit);
        } else {
          await emit({ type: "agent_end", messages: newMessages });
        }
        return;
      }
      if (!firstTurn) {
        await emit({ type: "turn_start" });
      } else {
        firstTurn = false;
      }
      if (signal?.aborted) {
        restorePendingMessages?.(pendingMessages);
        await endAbortedTurn(currentContext, newMessages, config, emit);
        return;
      }

      // Process pending messages (inject before next assistant response)
      if (pendingMessages.length > 0) {
        for (let index = 0; index < pendingMessages.length; index++) {
          const message = pendingMessages[index];
          if (!message) throw new Error("agent: missing queued message");
          await emit({ type: "message_start", message });
          await emit({ type: "message_end", message });
          currentContext.messages.push(message);
          newMessages.push(message);
          if (signal?.aborted) {
            restorePendingMessages?.(pendingMessages.slice(index + 1));
            await endAbortedTurn(currentContext, newMessages, config, emit);
            return;
          }
        }
        pendingMessages = [];
        restorePendingMessages = undefined;
      }

      // Stream assistant response
      const message = await streamAssistantResponse(
        currentContext,
        config,
        signal,
        emit,
        streamFunction,
      );
      newMessages.push(message);

      if (message.stopReason === "error" || message.stopReason === "aborted") {
        await emit({ type: "turn_end", message, toolResults: [] });
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }

      // Check for tool calls
      const toolCalls = message.content.filter((c) => c.type === "toolCall");

      const toolResults: ToolResultMessage[] = [];
      hasMoreToolCalls = false;
      if (toolCalls.length > 0) {
        // A "length" stop means the output was cut off by the token limit, so
        // every tool call in the message may carry truncated arguments. Fail
        // them all instead of executing potentially borked calls.
        const executedToolBatch =
          message.stopReason === "length"
            ? await failToolCallsFromTruncatedMessage(toolCalls, emit)
            : await executeToolCalls(currentContext, message, toolCalls, config, signal, emit);
        toolResults.push(...executedToolBatch.messages);
        hasMoreToolCalls = !executedToolBatch.terminate;

        for (const result of toolResults) {
          currentContext.messages.push(result);
          newMessages.push(result);
        }
      }

      await emit({ type: "turn_end", message, toolResults });

      if (signal?.aborted) {
        if (toolResults.length > 0) {
          await endAbortedTurn(currentContext, newMessages, config, emit);
        } else {
          await emit({ type: "agent_end", messages: newMessages });
        }
        return;
      }

      const nextTurnContext = {
        message,
        toolResults,
        context: currentContext,
        newMessages,
      };
      const nextTurnSnapshot = await config.prepareNextTurn?.(nextTurnContext);
      if (nextTurnSnapshot) {
        currentContext = nextTurnSnapshot.context ?? currentContext;
        config = {
          ...config,
          model: nextTurnSnapshot.model ?? config.model,
          reasoning:
            nextTurnSnapshot.thinkingLevel === undefined
              ? config.reasoning
              : nextTurnSnapshot.thinkingLevel === "off"
                ? undefined
                : nextTurnSnapshot.thinkingLevel,
        };
      }

      if (signal?.aborted) {
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }

      const shouldStop = await config.shouldStopAfterTurn?.({
        message,
        toolResults,
        context: currentContext,
        newMessages,
      });
      if (shouldStop || signal?.aborted) {
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }

      pendingMessages = (await config.getSteeringMessages?.()) || [];
      restorePendingMessages = config.restoreSteeringMessages;
      if (signal?.aborted) {
        restorePendingMessages?.(pendingMessages);
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }
    }

    // Agent would stop here. Check for follow-up messages.
    const followUpMessages = (await config.getFollowUpMessages?.()) || [];
    if (signal?.aborted) {
      config.restoreFollowUpMessages?.(followUpMessages);
      await emit({ type: "agent_end", messages: newMessages });
      return;
    }
    if (followUpMessages.length > 0) {
      // Set as pending so inner loop processes them
      pendingMessages = followUpMessages;
      restorePendingMessages = config.restoreFollowUpMessages;
      continue;
    }

    // No more messages, exit
    break;
  }

  await emit({ type: "agent_end", messages: newMessages });
}

/**
 * Stream an assistant response from the LLM.
 * This is where AgentMessage[] gets transformed to Message[] for the LLM.
 */
async function streamAssistantResponse(
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
  streamFunction: StreamFn,
): Promise<AssistantMessage> {
  // Apply context transform if configured (AgentMessage[] → AgentMessage[])
  let messages = context.messages;
  if (config.transformContext) {
    messages = await config.transformContext(messages, signal);
  }

  // Convert to LLM-compatible messages (AgentMessage[] → Message[])
  const llmMessages = await config.convertToLlm(messages);

  // Build LLM context
  const llmContext: Context = {
    systemPrompt: context.systemPrompt,
    messages: llmMessages,
    tools: context.tools,
  };

  // Resolve API key (important for expiring tokens)
  const resolvedApiKey =
    (config.getApiKey ? await config.getApiKey(config.model.provider) : undefined) || config.apiKey;

  const response = await streamFunction(config.model, llmContext, {
    ...config,
    apiKey: resolvedApiKey,
    signal,
  });

  let partialMessage: AssistantMessage | null = null;
  let addedPartial = false;

  for await (const event of response) {
    switch (event.type) {
      case "start":
        partialMessage = event.partial;
        context.messages.push(partialMessage);
        addedPartial = true;
        await emit({ type: "message_start", message: { ...partialMessage } });
        break;

      case "text_start":
      case "text_delta":
      case "text_end":
      case "thinking_start":
      case "thinking_delta":
      case "thinking_end":
      case "toolcall_start":
      case "toolcall_delta":
      case "toolcall_end":
        if (partialMessage) {
          partialMessage = event.partial;
          context.messages[context.messages.length - 1] = partialMessage;
          await emit({
            type: "message_update",
            assistantMessageEvent: event,
            message: { ...partialMessage },
          });
        }
        break;

      case "done":
      case "error": {
        const finalMessage = await response.result();
        if (addedPartial) {
          context.messages[context.messages.length - 1] = finalMessage;
        } else {
          context.messages.push(finalMessage);
        }
        if (!addedPartial) {
          await emit({ type: "message_start", message: { ...finalMessage } });
        }
        await emit({ type: "message_end", message: finalMessage });
        return finalMessage;
      }
    }
  }

  const finalMessage = await response.result();
  if (addedPartial) {
    context.messages[context.messages.length - 1] = finalMessage;
  } else {
    context.messages.push(finalMessage);
    await emit({ type: "message_start", message: { ...finalMessage } });
  }
  await emit({ type: "message_end", message: finalMessage });
  return finalMessage;
}

/**
 * Fail all tool calls from an assistant message that was truncated by the
 * output token limit. Streamed tool-call arguments are finalized with a
 * JSON salvage parser. A truncated message can yield tool calls
 * whose arguments parse and validate but are silently incomplete. None of them
 * are safe to execute; report each as an error so the model can re-issue them.
 */
async function failToolCallsFromTruncatedMessage(
  toolCalls: AgentToolCall[],
  emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
  const ledger = new ToolCallSettlementLedger(toolCalls, emit);
  try {
    for (const admitted of ledger.calls) {
      await ledger.start(admitted);
      await ledger.settle(admitted, createTruncatedToolCallOutcome(admitted.toolCall));
    }
  } catch (error) {
    ledger.recordInfrastructureFailure(error);
  }
  await ledger.settleUnresolved(createTruncatedToolCallOutcome);
  const messages = await ledger.emitResultMessages();
  ledger.throwIfInfrastructureFailed();
  return { messages, terminate: false };
}

function createTruncatedToolCallOutcome(toolCall: AgentToolCall): FinalizedToolCallOutcome {
  return {
    toolCall,
    result: createErrorToolResult(
      `Tool call "${toolCall.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`,
    ),
    isError: true,
  };
}

/**
 * Execute tool calls from an assistant message.
 */
async function executeToolCalls(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: AgentToolCall[],
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
  const toolsByName = indexToolsByName(currentContext.tools);
  const hasSequentialToolCall = toolCalls.some(
    (toolCall) => toolsByName.get(toolCall.name)?.executionMode === "sequential",
  );
  if (config.toolExecution === "sequential" || hasSequentialToolCall) {
    return executeToolCallsSequential(
      currentContext,
      assistantMessage,
      toolCalls,
      toolsByName,
      config,
      signal,
      emit,
    );
  }
  return executeToolCallsParallel(
    currentContext,
    assistantMessage,
    toolCalls,
    toolsByName,
    config,
    signal,
    emit,
  );
}

function indexToolsByName(tools: AgentTool[] | undefined): Map<string, AgentTool> {
  const toolsByName = new Map<string, AgentTool>();
  for (const tool of tools ?? []) {
    const name = tool.name;
    if (!toolsByName.has(name)) toolsByName.set(name, tool);
  }
  return toolsByName;
}

type ExecutedToolCallBatch = {
  messages: ToolResultMessage[];
  terminate: boolean;
};

type PreparedToolCall = {
  kind: "prepared";
  toolCall: AgentToolCall;
  tool: AgentTool;
  args: unknown;
  sealedAuthorizationArgs: boolean;
  timeoutMs: number | undefined;
};

type ImmediateToolCallOutcome = {
  kind: "immediate";
  result: AgentToolResult<unknown>;
  isError: boolean;
};

type ExecutedToolCallOutcome = {
  result: AgentToolResult<unknown>;
  isError: boolean;
  infrastructureFailure?: { error: unknown };
};

type FinalizedToolCallOutcome = {
  toolCall: AgentToolCall;
  result: AgentToolResult<unknown>;
  isError: boolean;
};

type SettledToolCall =
  | { kind: "immediate"; admitted: AdmittedToolCall; finalized: FinalizedToolCallOutcome }
  | {
      kind: "executed";
      admitted: AdmittedToolCall;
      prepared: PreparedToolCall;
      executed: ExecutedToolCallOutcome;
    };

type AdmittedToolCall = {
  readonly toolCall: AgentToolCall;
  started: boolean;
  outcome?: FinalizedToolCallOutcome;
};

class ToolCallSettlementLedger {
  public readonly calls: AdmittedToolCall[];
  private readonly emit: AgentEventSink;
  private readonly resultMessages = new Map<AdmittedToolCall, ToolResultMessage>();
  private infrastructureFailure?: { error: unknown };

  constructor(toolCalls: AgentToolCall[], emit: AgentEventSink) {
    this.calls = toolCalls.map((toolCall) => ({ toolCall, started: false }));
    this.emit = emit;
  }

  async start(admitted: AdmittedToolCall): Promise<void> {
    if (admitted.started) {
      this.recordInfrastructureFailure(
        new Error(`Tool call ${admitted.toolCall.id} was admitted more than once`),
      );
      return;
    }
    admitted.started = true;
    await this.emit({
      type: "tool_execution_start",
      toolCallId: admitted.toolCall.id,
      toolName: admitted.toolCall.name,
      args: admitted.toolCall.arguments,
    });
  }

  async settle(admitted: AdmittedToolCall, outcome: FinalizedToolCallOutcome): Promise<void> {
    if (admitted.outcome) {
      this.recordInfrastructureFailure(
        new Error(`Tool call ${admitted.toolCall.id} reached more than one terminal state`),
      );
      return;
    }
    admitted.outcome = outcome;
    try {
      await emitToolExecutionEnd(outcome, this.emit);
    } catch (error) {
      this.recordInfrastructureFailure(error);
    }
  }

  recordInfrastructureFailure(error: unknown): void {
    this.infrastructureFailure ??= { error };
  }

  async settleUnresolved(
    createOutcome: (toolCall: AgentToolCall) => FinalizedToolCallOutcome,
  ): Promise<void> {
    for (const admitted of this.calls) {
      if (admitted.outcome) continue;
      if (!admitted.started) {
        try {
          await this.start(admitted);
        } catch (error) {
          this.recordInfrastructureFailure(error);
        }
      }
      try {
        await this.settle(admitted, createOutcome(admitted.toolCall));
      } catch (error) {
        this.recordInfrastructureFailure(error);
      }
    }
  }

  finalizedCalls(): FinalizedToolCallOutcome[] {
    return this.calls.map((admitted) => {
      const outcome = admitted.outcome;
      if (!outcome) {
        throw new Error(`Tool call ${admitted.toolCall.id} did not reach a terminal state`);
      }
      return outcome;
    });
  }

  async emitResultMessages(): Promise<ToolResultMessage[]> {
    const messages: ToolResultMessage[] = [];
    for (const admitted of this.calls) {
      await this.emitResultMessage(admitted);
      const message = this.resultMessages.get(admitted);
      if (!message) throw new Error(`Tool call ${admitted.toolCall.id} has no result message`);
      messages.push(message);
    }
    return messages;
  }

  async emitResultMessage(admitted: AdmittedToolCall): Promise<void> {
    if (this.resultMessages.has(admitted)) return;
    const outcome = admitted.outcome;
    if (!outcome) throw new Error(`Tool call ${admitted.toolCall.id} has no terminal outcome`);
    const message = createToolResultMessage(outcome);
    this.resultMessages.set(admitted, message);
    try {
      await emitToolResultMessage(message, this.emit);
    } catch (error) {
      this.recordInfrastructureFailure(error);
    }
  }

  throwIfInfrastructureFailed(): void {
    if (this.infrastructureFailure) throw this.infrastructureFailure.error;
  }
}

function createUnsettledToolCallOutcome(
  toolCall: AgentToolCall,
  aborted: boolean,
): FinalizedToolCallOutcome {
  return {
    toolCall,
    result: createErrorToolResult(aborted ? "Operation aborted" : "Tool call did not complete"),
    isError: true,
  };
}

function createAbortedToolCall(toolCall: AgentToolCall): FinalizedToolCallOutcome {
  return {
    toolCall,
    result: createErrorToolResult("agent: tool call aborted before execution"),
    isError: true,
  };
}

async function executeToolCallsSequential(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: AgentToolCall[],
  toolsByName: ReadonlyMap<string, AgentTool>,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
  const ledger = new ToolCallSettlementLedger(toolCalls, emit);

  try {
    for (const admitted of ledger.calls) {
      if (signal?.aborted) break;
      await ledger.start(admitted);
      const preparation = await prepareToolCall(
        currentContext,
        assistantMessage,
        admitted.toolCall,
        toolsByName,
        config,
        signal,
      );
      let finalized: FinalizedToolCallOutcome;
      if (preparation.kind === "immediate") {
        finalized = {
          toolCall: admitted.toolCall,
          result: preparation.result,
          isError: preparation.isError,
        };
      } else {
        const executed = await executePreparedToolCall(preparation, signal, emit);
        if (executed.infrastructureFailure) {
          ledger.recordInfrastructureFailure(executed.infrastructureFailure.error);
        }
        finalized = await finalizeExecutedToolCall(
          currentContext,
          assistantMessage,
          preparation,
          executed,
          config,
          signal,
        );
      }
      await ledger.settle(admitted, finalized);
      if (signal?.aborted) break;
    }
  } catch (error) {
    ledger.recordInfrastructureFailure(error);
  }

  await ledger.settleUnresolved(
    signal?.aborted
      ? createAbortedToolCall
      : (toolCall) => createUnsettledToolCallOutcome(toolCall, false),
  );
  const finalizedCalls = ledger.finalizedCalls();
  const messages = await ledger.emitResultMessages();
  ledger.throwIfInfrastructureFailed();
  return {
    messages,
    terminate: shouldTerminateToolBatch(finalizedCalls),
  };
}

async function executeToolCallsParallel(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: AgentToolCall[],
  toolsByName: ReadonlyMap<string, AgentTool>,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
): Promise<ExecutedToolCallBatch> {
  const maxParallelToolCalls = resolveMaxParallelToolCalls(config.maxParallelToolCalls);
  const ledger = new ToolCallSettlementLedger(toolCalls, emit);
  const slots = toolCalls.map<SettledToolCall | undefined>(() => undefined);
  const inFlight = new Map<number, Promise<number>>();
  let nextToStart = 0;
  let nextToCommit = 0;
  let aborted = signal?.aborted === true;
  let schedulerFailed = false;
  const commitReady = async (): Promise<void> => {
    while (nextToCommit < slots.length) {
      const settled = slots[nextToCommit];
      if (!settled) break;
      const finalized =
        settled.kind === "immediate"
          ? settled.finalized
          : await finalizeExecutedToolCall(
              currentContext,
              assistantMessage,
              settled.prepared,
              settled.executed,
              config,
              signal,
            );
      if (settled.kind === "executed" && settled.executed.infrastructureFailure) {
        ledger.recordInfrastructureFailure(settled.executed.infrastructureFailure.error);
      }
      await ledger.settle(settled.admitted, finalized);
      await ledger.emitResultMessage(settled.admitted);
      nextToCommit++;
    }
  };
  const startCall = async (index: number): Promise<void> => {
    const admitted = ledger.calls[index];
    const toolCall = toolCalls[index];
    if (!admitted || !toolCall) throw new Error("agent: missing parallel tool call");
    await ledger.start(admitted);
    const preparation = await prepareToolCall(
      currentContext,
      assistantMessage,
      toolCall,
      toolsByName,
      config,
      signal,
    );
    if (preparation.kind === "immediate") {
      slots[index] = {
        kind: "immediate",
        admitted,
        finalized: { toolCall, result: preparation.result, isError: preparation.isError },
      };
      return;
    }
    const execution = executePreparedToolCall(preparation, signal, emit).then((executed) => {
      slots[index] = { kind: "executed", admitted, prepared: preparation, executed };
      return index;
    });
    inFlight.set(index, execution);
  };

  const fillPool = async (): Promise<void> => {
    while (!aborted && nextToStart < toolCalls.length && inFlight.size < maxParallelToolCalls) {
      const index = nextToStart++;
      await startCall(index);
      if (signal?.aborted) aborted = true;
    }
  };
  try {
    await fillPool();
    await commitReady();
    while (inFlight.size > 0) {
      const settledIndex = await Promise.race(inFlight.values());
      inFlight.delete(settledIndex);
      await commitReady();
      if (signal?.aborted) aborted = true;
      await fillPool();
    }
  } catch (error) {
    schedulerFailed = true;
    ledger.recordInfrastructureFailure(error);
    await Promise.allSettled(inFlight.values());
  }

  if (aborted && !schedulerFailed) {
    while (nextToStart < toolCalls.length) {
      const index = nextToStart++;
      const admitted = ledger.calls[index];
      const toolCall = toolCalls[index];
      if (!admitted || !toolCall) throw new Error("agent: missing aborted parallel tool call");
      await ledger.start(admitted);
      slots[index] = {
        kind: "immediate",
        admitted,
        finalized: createAbortedToolCall(toolCall),
      };
    }
    await commitReady();
  }

  await ledger.settleUnresolved((toolCall) =>
    createUnsettledToolCallOutcome(toolCall, signal?.aborted === true),
  );
  const messages = await ledger.emitResultMessages();
  ledger.throwIfInfrastructureFailed();
  return {
    messages,
    terminate: shouldTerminateToolBatch(ledger.finalizedCalls()),
  };
}
function shouldTerminateToolBatch(finalizedCalls: FinalizedToolCallOutcome[]): boolean {
  return (
    finalizedCalls.length > 0 &&
    finalizedCalls.every((finalized) => finalized.result.terminate === true)
  );
}

function prepareToolCallArguments(tool: AgentTool, toolCall: AgentToolCall): AgentToolCall {
  if (!tool.prepareArguments) {
    return toolCall;
  }
  const preparedArguments = tool.prepareArguments(toolCall.arguments);
  if (preparedArguments === toolCall.arguments) {
    return toolCall;
  }
  return {
    ...toolCall,
    arguments: preparedArguments as Record<string, unknown>,
  };
}

function freezeAuthorizationArguments(value: unknown, seen = new WeakSet()): unknown {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw new Error("Tool authorization arguments must contain only plain objects and arrays");
  }
  seen.add(value);
  for (const nested of Object.values(value)) {
    freezeAuthorizationArguments(nested, seen);
  }
  return Object.freeze(value);
}

function snapshotAuthorizationArguments(args: unknown): unknown {
  return freezeAuthorizationArguments(structuredClone(args));
}

async function prepareToolCall(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCall: AgentToolCall,
  toolsByName: ReadonlyMap<string, AgentTool>,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
): Promise<PreparedToolCall | ImmediateToolCallOutcome> {
  const tool = toolsByName.get(toolCall.name);
  if (!tool) {
    return {
      kind: "immediate",
      result: createErrorToolResult(`Tool ${toolCall.name} not found`),
      isError: true,
    };
  }

  try {
    const timeoutMs = resolveToolTimeoutMs(toolCall.name, tool.timeoutMs);
    const preparedToolCall = prepareToolCallArguments(tool, toolCall);
    const validatedArgs = validateToolArguments(tool, preparedToolCall);
    if (config.beforeToolCall) {
      const beforeResult = await config.beforeToolCall(
        {
          assistantMessage,
          toolCall,
          args: validatedArgs,
          context: currentContext,
        },
        signal,
      );
      if (signal?.aborted) {
        return {
          kind: "immediate",
          result: createErrorToolResult("Operation aborted"),
          isError: true,
        };
      }
      if (beforeResult?.block) {
        return {
          kind: "immediate",
          result: createErrorToolResult(beforeResult.reason || "Tool execution was blocked"),
          isError: true,
        };
      }
    }
    if (signal?.aborted) {
      return {
        kind: "immediate",
        result: createErrorToolResult("Operation aborted"),
        isError: true,
      };
    }
    let preparedArgs: unknown = validatedArgs;
    let sealedAuthorizationArgs = false;
    if (config.authorizeToolCall) {
      const authorizationArgs = snapshotAuthorizationArguments(validatedArgs);
      const authorization = await config.authorizeToolCall(
        { toolCall, args: authorizationArgs, context: currentContext },
        signal,
      );
      if (signal?.aborted) {
        return {
          kind: "immediate",
          result: createErrorToolResult("Operation aborted"),
          isError: true,
        };
      }
      if (authorization?.authorized !== true) {
        return {
          kind: "immediate",
          result: createErrorToolResult(authorization?.reason || "Tool call was not authorized"),
          isError: true,
        };
      }
      preparedArgs = authorizationArgs;
      sealedAuthorizationArgs = true;
    }
    return {
      kind: "prepared",
      toolCall,
      tool,
      args: preparedArgs,
      sealedAuthorizationArgs,
      timeoutMs,
    };
  } catch (error) {
    return {
      kind: "immediate",
      result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true,
    };
  }
}

type ToolExecutionAbortKind = "caller" | "timeout";

type ToolExecutionScope = {
  signal: AbortSignal | undefined;
  abortKind: () => ToolExecutionAbortKind | undefined;
  dispose: () => void;
};

function createToolExecutionScope(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): ToolExecutionScope {
  if (timeoutMs === undefined) {
    return {
      signal: callerSignal,
      abortKind: () => (callerSignal?.aborted ? "caller" : undefined),
      dispose: () => undefined,
    };
  }

  const controller = new AbortController();
  let abortKind: ToolExecutionAbortKind | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const abortFromCaller = (): void => {
    if (abortKind) return;
    abortKind = "caller";
    if (timeout !== undefined) {
      clearTimeout(timeout);
      timeout = undefined;
    }
    controller.abort(callerSignal?.reason);
  };
  if (callerSignal?.aborted) {
    abortFromCaller();
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }

  if (!abortKind) {
    timeout = setTimeout(() => {
      timeout = undefined;
      if (abortKind) return;
      abortKind = "timeout";
      controller.abort(new Error(`agent: tool execution exceeded ${timeoutMs}ms deadline`));
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    abortKind: () => abortKind,
    dispose: () => {
      if (timeout !== undefined) clearTimeout(timeout);
      callerSignal?.removeEventListener("abort", abortFromCaller);
    },
  };
}

function interruptedToolCallOutcome(
  abortKind: ToolExecutionAbortKind | undefined,
  timeoutMs: number | undefined,
): ExecutedToolCallOutcome | undefined {
  if (abortKind === "caller") {
    return { result: createErrorToolResult("Operation aborted"), isError: true };
  }
  if (abortKind === "timeout") {
    return {
      result: createErrorToolResult(`agent: tool execution timed out after ${timeoutMs}ms`),
      isError: true,
    };
  }
  return undefined;
}

async function executePreparedToolCall(
  prepared: PreparedToolCall,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
): Promise<ExecutedToolCallOutcome> {
  const updateEvents: Promise<void>[] = [];
  const updateFailures: Array<{ error: unknown }> = [];
  let acceptingUpdates = true;
  let invokingExecute = false;
  let callerAbortedDuringInvocation = false;
  const markCallerAbort = (): void => {
    if (invokingExecute) callerAbortedDuringInvocation = true;
  };
  const executionScope = createToolExecutionScope(signal, prepared.timeoutMs);
  signal?.addEventListener("abort", markCallerAbort, { once: true });
  let executed: ExecutedToolCallOutcome = {
    result: createErrorToolResult("Operation aborted"),
    isError: true,
  };

  try {
    const initiallyInterrupted = interruptedToolCallOutcome(
      executionScope.abortKind(),
      prepared.timeoutMs,
    );
    if (!initiallyInterrupted) {
      const executionInput =
        prepared.sealedAuthorizationArgs || prepared.tool.prepareExecutionArguments
          ? structuredClone(prepared.args)
          : prepared.args;
      const executionArgs = prepared.tool.prepareExecutionArguments
        ? await prepared.tool.prepareExecutionArguments(executionInput, executionScope.signal)
        : executionInput;
      const preparationInterrupted = interruptedToolCallOutcome(
        executionScope.abortKind(),
        prepared.timeoutMs,
      );
      if (!preparationInterrupted) {
        invokingExecute = true;
        const executionPromise = (() => {
          try {
            return prepared.tool.execute(
              prepared.toolCall.id,
              executionArgs as never,
              executionScope.signal,
              (partialResult) => {
                if (!acceptingUpdates) return;
                try {
                  const update = emit({
                    type: "tool_execution_update",
                    toolCallId: prepared.toolCall.id,
                    toolName: prepared.toolCall.name,
                    args: prepared.toolCall.arguments,
                    partialResult,
                  });
                  updateEvents.push(
                    Promise.resolve(update).catch((error: unknown) => {
                      updateFailures.push({ error });
                    }),
                  );
                } catch (error) {
                  updateFailures.push({ error });
                }
              },
            );
          } finally {
            invokingExecute = false;
          }
        })();
        const result = await executionPromise;
        acceptingUpdates = false;
        await Promise.all(updateEvents);
        const executionInterrupted =
          executionScope.abortKind() === "timeout" ||
          (executionScope.abortKind() === "caller" && !callerAbortedDuringInvocation)
            ? interruptedToolCallOutcome(executionScope.abortKind(), prepared.timeoutMs)
            : undefined;
        executed = executionInterrupted ?? { result, isError: false };
      } else {
        executed = preparationInterrupted;
      }
    } else {
      executed = initiallyInterrupted;
    }
  } catch (error) {
    const interrupted = interruptedToolCallOutcome(executionScope.abortKind(), prepared.timeoutMs);
    executed = interrupted ?? {
      result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true,
    };
  } finally {
    acceptingUpdates = false;
    signal?.removeEventListener("abort", markCallerAbort);
    executionScope.dispose();
  }

  await Promise.all(updateEvents);
  const updateFailure = updateFailures[0];
  return updateFailure ? { ...executed, infrastructureFailure: updateFailure } : executed;
}

async function finalizeExecutedToolCall(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  prepared: PreparedToolCall,
  executed: ExecutedToolCallOutcome,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
): Promise<FinalizedToolCallOutcome> {
  let result = executed.result;
  let isError = executed.isError;

  if (config.afterToolCall) {
    try {
      const afterResult = await config.afterToolCall(
        {
          assistantMessage,
          toolCall: prepared.toolCall,
          args: prepared.args,
          result,
          isError,
          context: currentContext,
        },
        signal,
      );
      if (afterResult) {
        result = {
          ...result,
          content: afterResult.content ?? result.content,
          details: afterResult.details ?? result.details,
          usage: afterResult.usage ?? result.usage,
          terminate: afterResult.terminate ?? result.terminate,
        };
        isError = afterResult.isError ?? isError;
      }
    } catch (error) {
      result = createErrorToolResult(error instanceof Error ? error.message : String(error));
      isError = true;
    }
  }

  return {
    toolCall: prepared.toolCall,
    result,
    isError,
  };
}

function createErrorToolResult(message: string): AgentToolResult<unknown> {
  return {
    content: [{ type: "text", text: message }],
    details: {},
  };
}

async function emitToolExecutionEnd(
  finalized: FinalizedToolCallOutcome,
  emit: AgentEventSink,
): Promise<void> {
  await emit({
    type: "tool_execution_end",
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    result: finalized.result,
    isError: finalized.isError,
  });
}

function createToolResultMessage(finalized: FinalizedToolCallOutcome): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    // Untyped tools (JS extensions) can return results without content; normalize
    // so the null never enters session history or provider payloads.
    content: finalized.result.content ?? [],
    details: finalized.result.details,
    usage: finalized.result.usage,
    ...(finalized.result.addedToolNames?.length
      ? { addedToolNames: finalized.result.addedToolNames }
      : {}),
    isError: finalized.isError,
    timestamp: Date.now(),
  };
}

async function emitToolResultMessage(
  toolResultMessage: ToolResultMessage,
  emit: AgentEventSink,
): Promise<void> {
  await emit({ type: "message_start", message: toolResultMessage });
  await emit({ type: "message_end", message: toolResultMessage });
}
