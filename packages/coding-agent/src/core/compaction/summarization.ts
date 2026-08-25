import { isDeepStrictEqual } from "node:util";
import type { AgentMessage, StreamFn, ThinkingLevel } from "@synthryn/sypi-agent-core";
import {
  contentText,
  modelsAreEqual,
  type Api,
  type RetryCallbacks,
  type RetryPolicy,
  retryAssistantCall,
  uuidv7,
} from "@synthryn/sypi-ai";
import {
  type AssistantMessage,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type Usage,
  completeSimple,
} from "@synthryn/sypi-ai/compat";
import { convertToLlm } from "../messages.ts";
import type { LiveSideRequestPrefix } from "../side-request.ts";
import { SUMMARIZATION_SYSTEM_PROMPT, serializeConversation } from "./utils.ts";

const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the session expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on what was accomplished]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

function createSummarizationOptions(
  model: Model<Api>,
  maxTokens: number,
  apiKey: string | undefined,
  headers: Record<string, string> | undefined,
  env: Record<string, string> | undefined,
  signal: AbortSignal | undefined,
  thinkingLevel: ThinkingLevel | undefined,
): SimpleStreamOptions {
  const options: SimpleStreamOptions = {
    maxTokens,
    ...(signal === undefined ? {} : { signal }),
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(headers === undefined ? {} : { headers }),
    ...(env === undefined ? {} : { env }),
  };
  if (model.reasoning && thinkingLevel && thinkingLevel !== "off") {
    options.reasoning = thinkingLevel;
  }
  return options;
}

/**
 * Shared choke point for every compaction/branch-summary summarization call. Wraps the
 * single LLM call in {@link retryAssistantCall} so transient stream drops (e.g.
 * `terminated`, socket close) honor the configured retry policy instead of failing
 * the whole compaction on the first attempt. Deterministic errors and aborts return
 * immediately (see {@link retryAssistantCall}).
 */
export async function completeSummarization(
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions,
  streamFn?: StreamFn,
  retry?: RetryPolicy,
  callbacks?: RetryCallbacks,
  prefix?: LiveSideRequestPrefix,
): Promise<AssistantMessage> {
  const requestOptions: SimpleStreamOptions = {
    ...options,
    ...(prefix === undefined
      ? { cacheRetention: "none" as const, sessionId: uuidv7() }
      : {
          cacheRetention: prefix.cacheRetention,
          sessionId: prefix.providerCacheKey,
          ...(prefix.transport === undefined ? {} : { transport: prefix.transport }),
        }),
  };
  const produce = async (): Promise<AssistantMessage> =>
    streamFn
      ? (await streamFn(model, context, requestOptions)).result()
      : completeSimple(model, context, requestOptions);
  return retryAssistantCall(produce, retry, requestOptions.signal, callbacks);
}

function alignedSummarizationContext(
  model: Model<Api>,
  messages: Context["messages"],
  promptText: string,
  timestamp: number,
  prefix: LiveSideRequestPrefix | undefined,
  allowLeadingMessages: boolean,
): { context: Context; prefix: LiveSideRequestPrefix } | undefined {
  if (prefix === undefined || !modelsAreEqual(prefix.model, model) || messages.length === 0) {
    return undefined;
  }
  const prefixMessages = prefix.context.messages;
  const lastStart = prefixMessages.length - messages.length;
  if (lastStart < 0) return undefined;
  let end: number | undefined;
  const maximumStart = allowLeadingMessages ? lastStart : 0;
  for (let start = 0; start <= maximumStart; start += 1) {
    if (
      messages.every((message, index) => isDeepStrictEqual(prefixMessages[start + index], message))
    ) {
      end = start + messages.length;
      break;
    }
  }
  if (end === undefined) return undefined;
  return {
    context: {
      ...prefix.context,
      messages: [
        ...prefixMessages.slice(0, end),
        { role: "user", content: [{ type: "text", text: promptText }], timestamp },
      ],
    },
    prefix,
  };
}

/**
 * Generate a summary of the conversation using the LLM.
 * If previousSummary is provided, uses the update prompt to merge.
 */
export async function generateSummary(
  currentMessages: AgentMessage[],
  model: Model<Api>,
  reserveTokens: number,
  apiKey: string | undefined,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  customInstructions?: string,
  previousSummary?: string,
  thinkingLevel?: ThinkingLevel,
  streamFn?: StreamFn,
  env?: Record<string, string>,
  retry?: RetryPolicy,
  callbacks?: RetryCallbacks,
  prefix?: LiveSideRequestPrefix,
): Promise<string> {
  return (
    await generateSummaryWithUsage(
      currentMessages,
      model,
      reserveTokens,
      apiKey,
      headers,
      signal,
      customInstructions,
      previousSummary,
      thinkingLevel,
      streamFn,
      env,
      retry,
      callbacks,
      prefix,
    )
  ).text;
}

/** Generate or update a conversation summary and return its provider usage. */
export async function generateSummaryWithUsage(
  currentMessages: AgentMessage[],
  model: Model<Api>,
  reserveTokens: number,
  apiKey: string | undefined,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  customInstructions?: string,
  previousSummary?: string,
  thinkingLevel?: ThinkingLevel,
  streamFn?: StreamFn,
  env?: Record<string, string>,
  retry?: RetryPolicy,
  callbacks?: RetryCallbacks,
  prefix?: LiveSideRequestPrefix,
): Promise<{ text: string; usage: Usage }> {
  const maxTokens = Math.min(
    Math.floor(0.8 * reserveTokens),
    model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY,
  );

  // Use update prompt if we have a previous summary, otherwise initial prompt
  let basePrompt = previousSummary ? UPDATE_SUMMARIZATION_PROMPT : SUMMARIZATION_PROMPT;
  if (customInstructions) {
    basePrompt = `${basePrompt}\n\nAdditional focus: ${customInstructions}`;
  }

  const llmMessages = convertToLlm(currentMessages);
  let summaryInstruction = "";
  if (previousSummary) {
    summaryInstruction += `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`;
  }
  summaryInstruction += basePrompt;

  const timestamp = Date.now();
  const aligned = alignedSummarizationContext(
    model,
    llmMessages,
    summaryInstruction,
    timestamp,
    prefix,
    previousSummary !== undefined,
  );
  const context =
    aligned?.context ??
    ({
      systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `<conversation>\n${serializeConversation(llmMessages)}\n</conversation>\n\n${summaryInstruction}`,
            },
          ],
          timestamp,
        },
      ],
    } satisfies Context);

  const completionOptions = createSummarizationOptions(
    model,
    maxTokens,
    apiKey,
    headers,
    env,
    signal,
    thinkingLevel,
  );

  const response = await completeSummarization(
    model,
    context,
    completionOptions,
    streamFn,
    retry,
    callbacks,
    aligned?.prefix,
  );

  if (response.stopReason === "error") {
    throw new Error(`Summarization failed: ${response.errorMessage || "Unknown error"}`);
  }

  // A "length" stop means the summary hit maxTokens and is cut off mid-thought.
  // Persisting it would silently corrupt every later session resume, so fail
  // loudly and leave the previous summary in place.
  if (response.stopReason === "length") {
    throw new Error(
      `Summarization failed: summary was truncated at the ${maxTokens}-token output cap; not persisting a partial summary`,
    );
  }

  const textContent = contentText(response.content);

  return { text: textContent, usage: response.usage };
}

const TURN_PREFIX_SUMMARIZATION_PROMPT = `This is the PREFIX of a turn that was too large to keep. The SUFFIX (recent work) is retained.

Summarize the prefix to provide context for the retained suffix:

## Original Request
[What did the user ask for in this turn?]

## Early Progress
- [Key decisions and work done in the prefix]

## Context for Suffix
- [Information needed to understand the kept suffix]

Be concise. Focus on what's needed to understand the kept suffix.`;

/**
 * Generate a summary for a turn prefix (when splitting a turn).
 */
export async function generateTurnPrefixSummary(
  messages: AgentMessage[],
  model: Model<Api>,
  reserveTokens: number,
  apiKey: string | undefined,
  headers?: Record<string, string>,
  env?: Record<string, string>,
  signal?: AbortSignal,
  thinkingLevel?: ThinkingLevel,
  streamFn?: StreamFn,
  retry?: RetryPolicy,
  callbacks?: RetryCallbacks,
  prefix?: LiveSideRequestPrefix,
): Promise<{ text: string; usage: Usage }> {
  const maxTokens = Math.min(
    Math.floor(0.5 * reserveTokens),
    model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY,
  ); // Smaller budget for turn prefix
  const llmMessages = convertToLlm(messages);
  const conversationText = serializeConversation(llmMessages);
  const promptText = `<conversation>\n${conversationText}\n</conversation>\n\n${TURN_PREFIX_SUMMARIZATION_PROMPT}`;
  const timestamp = Date.now();
  const aligned = alignedSummarizationContext(
    model,
    llmMessages,
    TURN_PREFIX_SUMMARIZATION_PROMPT,
    timestamp,
    prefix,
    false,
  );

  const response = await completeSummarization(
    model,
    aligned?.context ?? {
      systemPrompt: SUMMARIZATION_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: promptText }],
          timestamp,
        },
      ],
    },
    createSummarizationOptions(model, maxTokens, apiKey, headers, env, signal, thinkingLevel),
    streamFn,
    retry,
    callbacks,
    aligned?.prefix,
  );

  if (response.stopReason === "error") {
    throw new Error(
      `Turn prefix summarization failed: ${response.errorMessage || "Unknown error"}`,
    );
  }

  // Same truncation guard as generateSummaryWithUsage: never persist a
  // summary cut off at the token cap.
  if (response.stopReason === "length") {
    throw new Error(
      `Turn prefix summarization failed: summary was truncated at the ${maxTokens}-token output cap; not persisting a partial summary`,
    );
  }

  return {
    text: contentText(response.content),
    usage: response.usage,
  };
}
