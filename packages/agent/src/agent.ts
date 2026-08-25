import type {
  Api,
  ImageContent,
  Message,
  Model,
  SimpleStreamOptions,
  TextContent,
  ThinkingBudgets,
  Transport,
} from "@synthryn/sypi-ai";
import { createAgentFailureMessage, runAgentLoop, runAgentLoopContinue } from "./agent-loop.ts";
import { getDefaultStreamFn } from "./stream-fn.ts";
import {
  DEFAULT_MAX_PARALLEL_TOOL_CALLS,
  resolveMaxParallelToolCalls,
} from "./tool-execution-policy.ts";
import type {
  AfterToolCallContext,
  AfterToolCallResult,
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentLoopTurnUpdate,
  AgentMessage,
  AgentState,
  AgentTool,
  AuthorizeToolCallContext,
  BeforeToolCallContext,
  BeforeToolCallResult,
  PrepareNextTurnContext,
  QueueMode,
  StreamFn,
  ToolAuthorizationResult,
  ToolExecutionMode,
} from "./types.ts";

export type { QueueMode } from "./types.ts";

export type QueuedWorkDisposition = "discard" | "preserve";

export interface AgentAbortOptions {
  /** What to do with messages queued before cancellation. Default: "preserve". */
  queuedWork?: QueuedWorkDisposition;
}

export interface AgentAbortResult {
  readonly runWasActive: boolean;
  readonly queuedWork: QueuedWorkDisposition;
  readonly clearedSteeringMessages: number;
  readonly clearedFollowUpMessages: number;
}

// Default converter contract: the Agent's native LLM vocabulary is the three
// roles below. Harness-orchestrated roles (bashExecution, custom,
// branchSummary, compactionSummary) are rendered by the harness's own
// convertToLlm (harness/messages.ts) and passed in runtimeOptions; the default
// intentionally does not invent user turns from them.
function defaultConvertToLlm(messages: AgentMessage[]): Message[] {
  return messages.filter(
    (message) =>
      message.role === "user" || message.role === "assistant" || message.role === "toolResult",
  );
}

/** Placeholder deferred resolve, replaced synchronously by the Promise executor before any use. */
function noopResolve(): void {}

const DEFAULT_MODEL = {
  id: "unknown",
  name: "unknown",
  api: "unknown",
  provider: "unknown",
  baseUrl: "",
  reasoning: false,
  input: [],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 0,
  maxTokens: 0,
} satisfies Model<Api>;

type MutableAgentState = Omit<
  AgentState,
  "isStreaming" | "streamingMessage" | "pendingToolCalls" | "errorMessage"
> & {
  isStreaming: boolean;
  streamingMessage?: AgentMessage;
  pendingToolCalls: Set<string>;
  errorMessage?: string;
};

function createMutableAgentState(
  initialState?: Partial<
    Omit<AgentState, "pendingToolCalls" | "isStreaming" | "streamingMessage" | "errorMessage">
  >,
): MutableAgentState {
  let tools = initialState?.tools?.slice() ?? [];
  let messages = initialState?.messages?.slice() ?? [];

  return {
    systemPrompt: initialState?.systemPrompt ?? "",
    model: initialState?.model ?? DEFAULT_MODEL,
    thinkingLevel: initialState?.thinkingLevel ?? "off",
    get tools() {
      return tools;
    },
    set tools(nextTools: AgentTool[]) {
      tools = nextTools.slice();
    },
    get messages() {
      return messages;
    },
    set messages(nextMessages: AgentMessage[]) {
      messages = nextMessages.slice();
    },
    isStreaming: false,
    streamingMessage: undefined,
    pendingToolCalls: new Set<string>(),
    errorMessage: undefined,
  };
}

/** Options for constructing an {@link Agent}. */
export interface AgentOptions {
  initialState?: Partial<
    Omit<AgentState, "pendingToolCalls" | "isStreaming" | "streamingMessage" | "errorMessage">
  >;
  convertToLlm?: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
  streamFn: StreamFn;
  getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;
  onPayload?: SimpleStreamOptions["onPayload"];
  onResponse?: SimpleStreamOptions["onResponse"];
  beforeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined>;
  afterToolCall?: (
    context: AfterToolCallContext,
    signal?: AbortSignal,
  ) => Promise<AfterToolCallResult | undefined>;
  authorizeToolCall?: (
    context: AuthorizeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<ToolAuthorizationResult | undefined>;
  prepareNextTurn?: (
    signal?: AbortSignal,
  ) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
  prepareNextTurnWithContext?: (
    context: PrepareNextTurnContext,
    signal?: AbortSignal,
  ) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
  steeringMode?: QueueMode;
  followUpMode?: QueueMode;
  sessionId?: string;
  thinkingBudgets?: ThinkingBudgets;
  transport?: Transport;
  maxRetryDelayMs?: number;
  toolExecution?: ToolExecutionMode;
  /** Maximum number of parallel-safe tool bodies that may execute at once. */
  maxParallelToolCalls?: number;
}

class PendingMessageQueue {
  private messages: AgentMessage[] = [];
  public mode: QueueMode;

  constructor(mode: QueueMode) {
    this.mode = mode;
  }

  enqueue(message: AgentMessage): void {
    this.messages.push(message);
  }

  hasItems(): boolean {
    return this.messages.length > 0;
  }

  drain(): AgentMessage[] {
    if (this.mode === "all") {
      const drained = this.messages.slice();
      this.messages = [];
      return drained;
    }

    const first = this.messages[0];
    if (!first) {
      return [];
    }
    this.messages = this.messages.slice(1);
    return [first];
  }

  clear(): number {
    const count = this.messages.length;
    this.messages = [];
    return count;
  }

  prepend(messages: AgentMessage[]): void {
    if (messages.length > 0) this.messages = [...messages, ...this.messages];
  }

  remove(message: AgentMessage): boolean {
    const index = this.messages.lastIndexOf(message);
    if (index === -1) return false;
    this.messages.splice(index, 1);
    return true;
  }
}

type ActiveRun = {
  promise: Promise<void>;
  resolve: () => void;
  abortController: AbortController;
  /** Coalesced doorbell for queue work admitted while this run settles. */
  pendingWake: boolean;
  /** Interruptions suppress wakes that were already pending when interruption began. */
  stopping: boolean;
  /** Set once `agent_end` has been dispatched, making the run terminal. */
  ended: boolean;
  queuedWork: QueuedWorkDisposition;
};

/**
 * Stateful wrapper around the low-level agent loop.
 *
 * `Agent` owns the current transcript, emits lifecycle events, executes tools,
 * and exposes queueing APIs for steering and follow-up messages.
 */
export class Agent {
  private mutableState: MutableAgentState;
  private readonly listeners = new Set<
    (event: AgentEvent, signal: AbortSignal) => Promise<void> | void
  >();
  private readonly steeringQueue: PendingMessageQueue;
  private readonly followUpQueue: PendingMessageQueue;

  public convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;
  public transformContext?: (
    messages: AgentMessage[],
    signal?: AbortSignal,
  ) => Promise<AgentMessage[]>;
  public streamFunction: StreamFn;
  public getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;
  public onPayload?: SimpleStreamOptions["onPayload"];
  public onResponse?: SimpleStreamOptions["onResponse"];
  public beforeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined>;
  public afterToolCall?: (
    context: AfterToolCallContext,
    signal?: AbortSignal,
  ) => Promise<AfterToolCallResult | undefined>;
  /** Final tool-call authorization, applied after the `beforeToolCall` chain. Fails closed. */
  public authorizeToolCall?: (
    context: AuthorizeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<ToolAuthorizationResult | undefined>;
  public prepareNextTurn?: (
    signal?: AbortSignal,
  ) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
  public prepareNextTurnWithContext?: (
    context: PrepareNextTurnContext,
    signal?: AbortSignal,
  ) => Promise<AgentLoopTurnUpdate | undefined> | AgentLoopTurnUpdate | undefined;
  private activeRun?: ActiveRun;
  /** Session identifier forwarded to providers for cache-aware backends. */
  public sessionId?: string;
  /** Optional per-level thinking token budgets forwarded to the stream function. */
  public thinkingBudgets?: ThinkingBudgets;
  /** Preferred transport forwarded to the stream function. */
  public transport: Transport;
  /** Optional cap for provider-requested retry delays. */
  public maxRetryDelayMs?: number;
  /** Tool execution strategy for assistant messages that contain multiple tool calls. */
  public toolExecution: ToolExecutionMode;
  private maxParallelToolCallsValue = DEFAULT_MAX_PARALLEL_TOOL_CALLS;

  /** Maximum number of parallel-safe tool bodies that may execute at once. */
  public get maxParallelToolCalls(): number {
    return this.maxParallelToolCallsValue;
  }

  public set maxParallelToolCalls(value: number) {
    this.maxParallelToolCallsValue = resolveMaxParallelToolCalls(value);
  }

  constructor(options: AgentOptions) {
    // Older compiled consumers may omit options or streamFn even though the current API requires them.
    const runtimeOptions: Partial<AgentOptions> = options ?? {};
    this.mutableState = createMutableAgentState(runtimeOptions.initialState);
    this.convertToLlm = runtimeOptions.convertToLlm ?? defaultConvertToLlm;
    this.transformContext = runtimeOptions.transformContext;
    this.streamFunction = runtimeOptions.streamFn ?? getDefaultStreamFn();
    this.getApiKey = runtimeOptions.getApiKey;
    this.onPayload = runtimeOptions.onPayload;
    this.onResponse = runtimeOptions.onResponse;
    this.beforeToolCall = runtimeOptions.beforeToolCall;
    this.afterToolCall = runtimeOptions.afterToolCall;
    this.authorizeToolCall = runtimeOptions.authorizeToolCall;
    this.prepareNextTurn = runtimeOptions.prepareNextTurn;
    this.prepareNextTurnWithContext = runtimeOptions.prepareNextTurnWithContext;
    this.steeringQueue = new PendingMessageQueue(runtimeOptions.steeringMode ?? "one-at-a-time");
    this.followUpQueue = new PendingMessageQueue(runtimeOptions.followUpMode ?? "one-at-a-time");
    this.sessionId = runtimeOptions.sessionId;
    this.thinkingBudgets = runtimeOptions.thinkingBudgets;
    this.transport = runtimeOptions.transport ?? "auto";
    this.maxRetryDelayMs = runtimeOptions.maxRetryDelayMs;
    this.toolExecution = runtimeOptions.toolExecution ?? "parallel";
    this.maxParallelToolCalls =
      runtimeOptions.maxParallelToolCalls ?? DEFAULT_MAX_PARALLEL_TOOL_CALLS;
  }

  /**
   * Subscribe to agent lifecycle events.
   *
   * Listener promises are awaited in subscription order and are included in
   * the current run's settlement. Listeners also receive the active abort
   * signal for the current run.
   *
   * `agent_end` is the final emitted event for a run, but the agent does not
   * become idle until all awaited listeners for that event have settled.
   */
  subscribe(
    listener: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void,
  ): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Current agent state.
   *
   * Assigning `state.tools` or `state.messages` copies the provided top-level array.
   */
  get state(): AgentState {
    return this.mutableState;
  }

  /** Controls how queued steering messages are drained. */
  set steeringMode(mode: QueueMode) {
    this.steeringQueue.mode = mode;
  }

  get steeringMode(): QueueMode {
    return this.steeringQueue.mode;
  }

  /** Controls how queued follow-up messages are drained. */
  set followUpMode(mode: QueueMode) {
    this.followUpQueue.mode = mode;
  }

  get followUpMode(): QueueMode {
    return this.followUpQueue.mode;
  }

  /** Queue a message to be injected after the current assistant turn finishes. */
  steer(message: AgentMessage): void {
    this.steeringQueue.enqueue(message);
    this.ringDoorbell();
  }

  /** Queue a message to run only after the agent would otherwise stop. */
  followUp(message: AgentMessage): void {
    this.followUpQueue.enqueue(message);
    this.ringDoorbell();
  }

  /** Remove all queued steering messages. */
  clearSteeringQueue(): void {
    this.steeringQueue.clear();
  }

  /** Remove one exact queued steering message. */
  removeSteeringMessage(message: AgentMessage): boolean {
    return this.steeringQueue.remove(message);
  }

  /** Remove all queued follow-up messages. */
  clearFollowUpQueue(): void {
    this.followUpQueue.clear();
  }

  /** Remove one exact queued follow-up message. */
  removeFollowUpMessage(message: AgentMessage): boolean {
    return this.followUpQueue.remove(message);
  }

  /** Remove all queued steering and follow-up messages. */
  clearAllQueues(): void {
    this.clearSteeringQueue();
    this.clearFollowUpQueue();
  }

  /** Returns true when either queue still contains pending messages. */
  hasQueuedMessages(): boolean {
    return this.steeringQueue.hasItems() || this.followUpQueue.hasItems();
  }

  /** Whether a prompt, continuation, or coalesced queue drain is active. */
  get active(): boolean {
    return this.activeRun !== undefined;
  }

  /** Active abort signal for the current run, if any. */
  get signal(): AbortSignal | undefined {
    return this.activeRun?.abortController.signal;
  }

  /** Abort the current run and synchronously apply the selected queued-work disposition. */
  abort(options: AgentAbortOptions = {}): AgentAbortResult {
    const requestedQueuedWork = options.queuedWork ?? "preserve";
    if (requestedQueuedWork !== "discard" && requestedQueuedWork !== "preserve") {
      throw new TypeError('agent: queuedWork must be "discard" or "preserve"');
    }

    const clearedSteeringMessages =
      requestedQueuedWork === "discard" ? this.steeringQueue.clear() : 0;
    const clearedFollowUpMessages =
      requestedQueuedWork === "discard" ? this.followUpQueue.clear() : 0;
    const activeRun = this.activeRun;
    const queuedWork = activeRun?.queuedWork === "discard" ? "discard" : requestedQueuedWork;
    if (activeRun) activeRun.queuedWork = queuedWork;
    this.requestInterrupt();
    return {
      runWasActive: activeRun !== undefined,
      queuedWork,
      clearedSteeringMessages,
      clearedFollowUpMessages,
    };
  }

  /** Interrupt the current run and resolve after all owned cleanup has settled. */
  async interrupt(reason?: unknown): Promise<void> {
    const activeRun = this.requestInterrupt(reason);
    if (activeRun) await activeRun.promise;
  }

  /**
   * Ring the queue doorbell.
   *
   * An active run drains again before becoming idle. When already idle, queued
   * messages start a run; an empty queue is a no-op.
   */
  async wake(): Promise<void> {
    const activeRun = this.activeRun;
    if (activeRun) {
      activeRun.pendingWake = true;
      return;
    }
    if (!this.hasQueuedMessages()) return;
    await this.run(async (signal) => {
      await this.runQueuedMessages(signal);
    });
  }

  /**
   * Resolve when the current run and all awaited event listeners have finished.
   *
   * This resolves after `agent_end` listeners settle.
   */
  waitForIdle(): Promise<void> {
    return this.awaitIdle();
  }

  /** Resolve once the coordinator has no active or late-woken execution. */
  async awaitIdle(): Promise<void> {
    while (this.activeRun) {
      await this.activeRun.promise;
    }
  }

  /** Clear transcript state, runtime state, and queued messages. */
  reset(): void {
    this.mutableState.messages = [];
    this.mutableState.isStreaming = false;
    this.mutableState.streamingMessage = undefined;
    this.mutableState.pendingToolCalls = new Set<string>();
    this.mutableState.errorMessage = undefined;
    this.clearFollowUpQueue();
    this.clearSteeringQueue();
  }

  /** Start a new prompt from text, a single message, or a batch of messages. */
  async prompt(message: AgentMessage | AgentMessage[]): Promise<void>;
  async prompt(input: string, images?: ImageContent[]): Promise<void>;
  async prompt(
    input: string | AgentMessage | AgentMessage[],
    images?: ImageContent[],
  ): Promise<void> {
    if (this.activeRun) {
      throw new Error(
        "Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.",
      );
    }
    const messages = this.normalizePromptInput(input, images);
    await this.runPromptMessages(messages);
  }

  /** Continue from the current transcript. The last message must be a user or tool-result message. */
  async continue(): Promise<void> {
    if (this.activeRun) {
      throw new Error("Agent is already processing. Wait for completion before continuing.");
    }

    const lastMessage = this.mutableState.messages[this.mutableState.messages.length - 1];
    if (!lastMessage) {
      throw new Error("No messages to continue from");
    }

    if (lastMessage.role === "assistant") {
      const queuedSteering = this.steeringQueue.drain();
      if (queuedSteering.length > 0) {
        await this.runPromptMessages(queuedSteering, { skipInitialSteeringPoll: true });
        return;
      }

      const queuedFollowUps = this.followUpQueue.drain();
      if (queuedFollowUps.length > 0) {
        await this.runPromptMessages(queuedFollowUps);
        return;
      }

      throw new Error("Cannot continue from message role: assistant");
    }

    await this.runContinuation();
  }

  private normalizePromptInput(
    input: string | AgentMessage | AgentMessage[],
    images?: ImageContent[],
  ): AgentMessage[] {
    if (Array.isArray(input)) {
      return input;
    }

    if (typeof input !== "string") {
      return [input];
    }

    const content: Array<TextContent | ImageContent> = [{ type: "text", text: input }];
    if (images && images.length > 0) {
      content.push(...images);
    }
    return [{ role: "user", content, timestamp: Date.now() }];
  }

  private async runPromptMessages(
    messages: AgentMessage[],
    options: { skipInitialSteeringPoll?: boolean } = {},
  ): Promise<void> {
    await this.run(async (signal) => {
      await this.executePromptMessages(messages, options, signal);
    });
  }

  private async runContinuation(): Promise<void> {
    await this.run(async (signal) => {
      await this.executeContinuation(signal);
    });
  }

  private async executePromptMessages(
    messages: AgentMessage[],
    options: { skipInitialSteeringPoll?: boolean },
    signal: AbortSignal,
  ): Promise<void> {
    await runAgentLoop(
      messages,
      this.createContextSnapshot(),
      this.createLoopConfig(options),
      (event) => this.processEvents(event),
      signal,
      this.streamFunction,
    );
  }

  private async executeContinuation(signal: AbortSignal): Promise<void> {
    await runAgentLoopContinue(
      this.createContextSnapshot(),
      this.createLoopConfig(),
      (event) => this.processEvents(event),
      signal,
      this.streamFunction,
    );
  }

  private async runQueuedMessages(signal: AbortSignal): Promise<void> {
    const queuedSteering = this.steeringQueue.drain();
    if (queuedSteering.length > 0) {
      await this.executePromptMessages(queuedSteering, { skipInitialSteeringPoll: true }, signal);
      return;
    }

    const queuedFollowUps = this.followUpQueue.drain();
    if (queuedFollowUps.length > 0) {
      await this.executePromptMessages(queuedFollowUps, {}, signal);
    }
  }

  private createContextSnapshot(): AgentContext {
    return {
      systemPrompt: this.mutableState.systemPrompt,
      messages: this.mutableState.messages.slice(),
      tools: this.mutableState.tools.slice(),
    };
  }

  private createLoopConfig(options: { skipInitialSteeringPoll?: boolean } = {}): AgentLoopConfig {
    let skipInitialSteeringPoll = options.skipInitialSteeringPoll === true;
    return {
      model: this.mutableState.model,
      reasoning:
        this.mutableState.thinkingLevel === "off" ? undefined : this.mutableState.thinkingLevel,
      sessionId: this.sessionId,
      onPayload: this.onPayload,
      onResponse: this.onResponse,
      transport: this.transport,
      thinkingBudgets: this.thinkingBudgets,
      maxRetryDelayMs: this.maxRetryDelayMs,
      toolExecution: this.toolExecution,
      maxParallelToolCalls: this.maxParallelToolCalls,
      beforeToolCall: this.beforeToolCall,
      afterToolCall: this.afterToolCall,
      authorizeToolCall: this.authorizeToolCall,
      prepareNextTurn:
        this.prepareNextTurnWithContext || this.prepareNextTurn
          ? async (context) => {
              if (this.prepareNextTurnWithContext) {
                return await this.prepareNextTurnWithContext(context, this.signal);
              }
              return await this.prepareNextTurn?.(this.signal);
            }
          : undefined,
      convertToLlm: this.convertToLlm,
      transformContext: this.transformContext,
      getApiKey: this.getApiKey,
      getSteeringMessages: async () => {
        if (skipInitialSteeringPoll) {
          skipInitialSteeringPoll = false;
          return [];
        }
        return this.steeringQueue.drain();
      },
      restoreSteeringMessages: (messages) => {
        if (this.activeRun?.queuedWork === "preserve") this.steeringQueue.prepend(messages);
      },
      getFollowUpMessages: async () => this.followUpQueue.drain(),
      restoreFollowUpMessages: (messages) => {
        if (this.activeRun?.queuedWork === "preserve") this.followUpQueue.prepend(messages);
      },
    };
  }

  private async run(executor: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.activeRun) {
      throw new Error("Agent is already processing.");
    }

    const abortController = new AbortController();
    let resolvePromise = noopResolve;
    const promise = new Promise<void>((resolve) => {
      resolvePromise = resolve;
    });
    const activeRun: ActiveRun = {
      promise,
      resolve: resolvePromise,
      abortController,
      pendingWake: false,
      stopping: false,
      ended: false,
      queuedWork: "preserve",
    };
    this.activeRun = activeRun;

    this.mutableState.isStreaming = true;
    this.mutableState.streamingMessage = undefined;
    this.mutableState.errorMessage = undefined;

    let nextExecutor = executor;
    let terminalFailure: { error: unknown } | undefined;
    try {
      while (true) {
        activeRun.pendingWake = false;
        activeRun.ended = false;
        const signal = activeRun.abortController.signal;
        try {
          await nextExecutor(signal);
        } catch (error) {
          // A failure raised after `agent_end` cannot be reported as a turn: the
          // execution is already terminal, so a second failure sequence would
          // append a phantom message and re-deliver the terminal event.
          if (activeRun.ended) {
            terminalFailure ??= { error };
          } else {
            try {
              await this.handleRunFailure(error, signal.aborted);
            } catch (failureError) {
              terminalFailure ??= { error: failureError };
            }
          }
        }

        if (activeRun.stopping) {
          if (!activeRun.pendingWake) break;
          activeRun.abortController = new AbortController();
          activeRun.stopping = false;
        } else if (!activeRun.pendingWake) {
          break;
        }

        nextExecutor = async (nextSignal) => {
          await this.runQueuedMessages(nextSignal);
        };
      }

      if (terminalFailure) throw terminalFailure.error;
    } finally {
      this.finishRun(activeRun);
    }
  }

  private async handleRunFailure(error: unknown, aborted: boolean): Promise<void> {
    const failureMessage = createAgentFailureMessage(this.mutableState.model, error, aborted);
    await this.processEvents({ type: "message_start", message: failureMessage });
    await this.processEvents({ type: "message_end", message: failureMessage });
    await this.processEvents({ type: "turn_end", message: failureMessage, toolResults: [] });
    await this.processEvents({ type: "agent_end", messages: [failureMessage] });
  }

  private ringDoorbell(): void {
    if (this.activeRun && !this.activeRun.stopping) this.activeRun.pendingWake = true;
  }

  private requestInterrupt(reason?: unknown): ActiveRun | undefined {
    const activeRun = this.activeRun;
    if (!activeRun || activeRun.stopping) return activeRun;
    activeRun.stopping = true;
    activeRun.pendingWake = false;
    activeRun.abortController.abort(reason);
    return activeRun;
  }

  private finishRun(activeRun: ActiveRun): void {
    if (this.activeRun !== activeRun) {
      activeRun.resolve();
      return;
    }
    this.mutableState.isStreaming = false;
    this.mutableState.streamingMessage = undefined;
    this.mutableState.pendingToolCalls = new Set<string>();
    this.activeRun = undefined;
    activeRun.resolve();
  }

  /**
   * Reduce internal state for a loop event, then await listeners.
   *
   * `agent_end` only means no further loop events will be emitted. The run is
   * considered idle later, after all awaited listeners for `agent_end` finish
   * and `finishRun()` clears runtime-owned state.
   */
  private async processEvents(event: AgentEvent): Promise<void> {
    switch (event.type) {
      case "message_start":
        this.mutableState.streamingMessage = event.message;
        break;

      case "message_update":
        this.mutableState.streamingMessage = event.message;
        break;

      case "message_end":
        this.mutableState.streamingMessage = undefined;
        this.mutableState.messages.push(event.message);
        break;

      case "tool_execution_start": {
        const pendingToolCalls = new Set(this.mutableState.pendingToolCalls);
        pendingToolCalls.add(event.toolCallId);
        this.mutableState.pendingToolCalls = pendingToolCalls;
        break;
      }

      case "tool_execution_end": {
        const pendingToolCalls = new Set(this.mutableState.pendingToolCalls);
        pendingToolCalls.delete(event.toolCallId);
        this.mutableState.pendingToolCalls = pendingToolCalls;
        break;
      }

      case "turn_end":
        if (event.message.role === "assistant" && event.message.errorMessage) {
          this.mutableState.errorMessage = event.message.errorMessage;
        }
        break;

      case "agent_end":
        this.mutableState.streamingMessage = undefined;
        if (this.activeRun) this.activeRun.ended = true;
        break;
    }

    const signal = this.activeRun?.abortController.signal;
    if (!signal) {
      throw new Error("Agent listener invoked outside active run");
    }
    for (const listener of this.listeners) {
      await listener(event, signal);
    }
  }
}
