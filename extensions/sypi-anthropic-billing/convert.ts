/**
 * Pi ⇄ Anthropic Messages conversion for the OAuth stream.
 *
 * Converts Pi's message/tool shapes to Anthropic params and back. On OAuth
 * requests, tool names are shimmed to Claude Code's canonical names and
 * mapped back on the way in. Also repairs histories that would 400: orphan
 * `tool_use` blocks get synthetic error `tool_result`s, aborted/errored
 * assistant turns are dropped, and lone surrogates are sanitized.
 */
import type {
  ContentBlockParam,
  ImageBlockParam,
  MessageParam,
  TextBlockParam,
  ToolUnion,
} from "@anthropic-ai/sdk/resources/messages";
import type {
  ImageContent,
  Message,
  TextContent,
  Tool,
  ToolResultMessage,
} from "@synthryn/sypi-ai/compat";
import { sanitizeSurrogates } from "./prompt.ts";

/**
 * Claude Code's canonical tool names — presented verbatim on OAuth.
 * LOAD-BEARING WIRE LITERALS: the casing is the contract. Never normalize or
 * reformat; extending the list is a deliberate change.
 */
export const CLAUDE_CODE_TOOL_NAMES = [
  "Read",
  "Write",
  "Edit",
  "Bash",
  "Grep",
  "Glob",
  "AskUserQuestion",
  "EnterPlanMode",
  "ExitPlanMode",
  "KillShell",
  "NotebookEdit",
  "Skill",
  "Task",
  "TaskOutput",
  "TodoWrite",
  "WebFetch",
  "WebSearch",
] as const;

const claudeCodeToolLookup = new Map(
  CLAUDE_CODE_TOOL_NAMES.map((name) => [name.toLowerCase(), name] as const),
);

/** Outgoing shim: Pi tool name → Claude Code canonical casing. */
export function toClaudeCodeToolName(name: string): string {
  return claudeCodeToolLookup.get(name.toLowerCase()) ?? name;
}

/** Incoming shim: Claude Code tool name → the session's registered tool name. */
export function fromClaudeCodeToolName(name: string, tools: Tool[] | undefined): string {
  const lower = name.toLowerCase();
  return tools?.find((tool) => tool.name.toLowerCase() === lower)?.name ?? name;
}

const IMAGE_MEDIA_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

function toMediaType(mimeType: string): ImageMediaType {
  const match = IMAGE_MEDIA_TYPES.find((candidate) => candidate === mimeType);
  return match ?? "image/png";
}

function imageBlock(item: ImageContent): ImageBlockParam {
  return {
    type: "image",
    source: { type: "base64", media_type: toMediaType(item.mimeType), data: item.data },
  };
}

function toolResultContent(
  content: (TextContent | ImageContent)[],
): string | (TextBlockParam | ImageBlockParam)[] {
  if (!content.some((block) => block.type === "image")) {
    return sanitizeSurrogates(
      content
        .filter((block): block is TextContent => block.type === "text")
        .map((block) => block.text)
        .join("\n"),
    );
  }
  const blocks: (TextBlockParam | ImageBlockParam)[] = content.map((block) =>
    block.type === "text"
      ? { type: "text", text: sanitizeSurrogates(block.text) }
      : imageBlock(block),
  );
  if (!blocks.some((block) => block.type === "text")) {
    blocks.unshift({ type: "text", text: "(see attached image)" });
  }
  return blocks;
}

/** Convert Pi tool definitions to Anthropic tool params (names shimmed on OAuth). */
export function convertPiToolsToAnthropic(tools: Tool[], isOAuth: boolean): ToolUnion[] {
  return tools.map((tool) => {
    const parameters: unknown = tool.parameters;
    const record =
      typeof parameters === "object" && parameters !== null
        ? (parameters as Record<string, unknown>)
        : {};
    const properties =
      typeof record["properties"] === "object" && record["properties"] !== null
        ? (record["properties"] as Record<string, unknown>)
        : {};
    const required = Array.isArray(record["required"])
      ? record["required"].filter((entry): entry is string => typeof entry === "string")
      : [];
    return {
      name: isOAuth ? toClaudeCodeToolName(tool.name) : tool.name,
      description: tool.description,
      input_schema: { type: "object" as const, properties, required },
    };
  });
}

/**
 * Convert Pi message history to Anthropic message params.
 *
 * Anthropic requires every `tool_use` to be immediately followed by a user
 * message with a matching `tool_result`. Aborted/errored turns and partial
 * histories can violate that, so unmatched ids get synthetic error results.
 * The last user block gets a cache_control breakpoint (first-party shape).
 */
export function convertPiMessagesToAnthropic(
  messages: Message[],
  isOAuth: boolean,
): MessageParam[] {
  const params: MessageParam[] = [];
  const toolIdMap = new Map<string, string>();
  const usedToolIds = new Set<string>();

  const anthropicToolId = (id: string): string => {
    const existing = toolIdMap.get(id);
    if (existing !== undefined) return existing;
    let base = sanitizeSurrogates(id).replace(/[^a-zA-Z0-9_-]/g, "_");
    if (base === "") base = "tool";
    let candidate = base;
    let suffix = 1;
    while (usedToolIds.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedToolIds.add(candidate);
    toolIdMap.set(id, candidate);
    return candidate;
  };

  let pendingToolUseIds: string[] = [];
  const flushPendingToolResults = (): void => {
    if (pendingToolUseIds.length === 0) return;
    const synthetic: ContentBlockParam[] = pendingToolUseIds.map((id) => ({
      type: "tool_result",
      tool_use_id: id,
      content: "No result provided",
      is_error: true,
    }));
    params.push({ role: "user", content: synthetic });
    pendingToolUseIds = [];
  };

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (message === undefined) continue;

    if (message.role === "user") {
      flushPendingToolResults();
      if (typeof message.content === "string") {
        if (message.content.trim() !== "") {
          params.push({ role: "user", content: sanitizeSurrogates(message.content) });
        }
      } else {
        const blocks: ContentBlockParam[] = message.content.map((item) =>
          item.type === "text"
            ? { type: "text", text: sanitizeSurrogates(item.text) }
            : imageBlock(item),
        );
        if (blocks.length > 0) params.push({ role: "user", content: blocks });
      }
      continue;
    }

    if (message.role === "assistant") {
      // Aborted/errored turns may carry tool_use blocks that will never get a
      // matching result; dropping the whole turn keeps the history valid.
      if (message.stopReason === "aborted" || message.stopReason === "error") continue;
      flushPendingToolResults();

      const blocks: ContentBlockParam[] = [];
      const emittedToolUseIds: string[] = [];
      for (const block of message.content) {
        if (block.type === "text" && block.text.trim() !== "") {
          blocks.push({ type: "text", text: sanitizeSurrogates(block.text) });
        } else if (block.type === "thinking") {
          // Thinking must round-trip: with interleaved thinking enabled the API
          // 400s if a tool-use assistant turn loses its signed thinking block.
          if (block.redacted === true) {
            // Redacted thinking: the opaque payload lives in thinkingSignature
            // and goes back verbatim (an empty payload is useless, drop it).
            const data = block.thinkingSignature ?? "";
            if (data !== "") blocks.push({ type: "redacted_thinking", data });
            continue;
          }
          const signature = block.thinkingSignature ?? "";
          if (signature.trim() !== "") {
            blocks.push({
              type: "thinking",
              thinking: sanitizeSurrogates(block.thinking),
              signature,
            });
          } else if (block.thinking.trim() !== "") {
            // Unsigned thinking (e.g. from an aborted stream) would be rejected
            // as a thinking block; downgrade it to plain text.
            blocks.push({ type: "text", text: sanitizeSurrogates(block.thinking) });
          }
        } else if (block.type === "toolCall") {
          const id = anthropicToolId(block.id);
          blocks.push({
            type: "tool_use",
            id,
            name: isOAuth ? toClaudeCodeToolName(block.name) : block.name,
            input: block.arguments ?? {},
          });
          emittedToolUseIds.push(id);
        }
      }
      if (blocks.length > 0) {
        params.push({ role: "assistant", content: blocks });
        pendingToolUseIds = emittedToolUseIds;
      }
      continue;
    }

    if (message.role === "toolResult") {
      const results: ContentBlockParam[] = [];
      const satisfied = new Set<string>();
      let j = i;
      while (j < messages.length) {
        const candidate = messages[j];
        if (candidate === undefined || candidate.role !== "toolResult") break;
        const toolResult: ToolResultMessage = candidate;
        const id = anthropicToolId(toolResult.toolCallId);
        results.push({
          type: "tool_result",
          tool_use_id: id,
          content: toolResultContent(toolResult.content),
          is_error: toolResult.isError,
        });
        satisfied.add(id);
        j += 1;
      }
      i = j - 1;
      // Unsatisfied tool_uses from the last assistant turn must be answered in
      // the SAME user message, or the API rejects the request.
      for (const id of pendingToolUseIds) {
        if (!satisfied.has(id)) {
          results.push({
            type: "tool_result",
            tool_use_id: id,
            content: "No result provided",
            is_error: true,
          });
        }
      }
      pendingToolUseIds = [];
      params.push({ role: "user", content: results });
    }
  }

  const last = params.at(-1);
  if (last?.role === "user" && Array.isArray(last.content) && last.content.length > 0) {
    const lastBlock = last.content.at(-1);
    if (lastBlock !== undefined) {
      // Every ContentBlockParam variant we emit supports cache_control; the
      // union does not expose it directly, hence the narrow write-only view.
      (lastBlock as { cache_control?: { type: "ephemeral" } }).cache_control = {
        type: "ephemeral",
      };
    }
  }
  return params;
}
