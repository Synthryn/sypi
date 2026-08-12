import type { AssistantMessage } from "@synthryn/sypi-ai";
import {
  Container,
  mapVirtualizedLines,
  Markdown,
  type MarkdownTheme,
  type VirtualizedLines,
  Spacer,
  Text,
  TruncatedText,
} from "@synthryn/sypi-tui";
import { getMarkdownTheme, theme } from "../theme/theme.ts";
import { TranscriptSection } from "./transcript-section.ts";

const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";
const TOOL_PREVIEW_KEYS = ["command", "path", "file_path", "query", "url", "input"] as const;
const TRANSCRIPT_SECTION_PREVIEW_WIDTH = 68;
const STREAMING_THINKING_PREVIEW_CHARS = 8192;
const STREAMING_STATUS_MAX_CHARS = 64;
const STREAMING_WAITING_LABEL = "thinking · waiting for model";

type AssistantToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

function compactToolPreview(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function toolCallPreviews(content: readonly AssistantMessage["content"][number][]): Set<string> {
  const previews = new Set<string>();
  for (const block of content) {
    if (block.type !== "toolCall") continue;
    const toolCall = block as AssistantToolCall;
    if (typeof toolCall.arguments === "string") {
      const preview = compactToolPreview(toolCall.arguments);
      if (preview !== "") {
        previews.add(preview);
        previews.add(`$ ${preview}`);
      }
      continue;
    }
    if (typeof toolCall.arguments !== "object" || toolCall.arguments === null) continue;
    const args = toolCall.arguments as Record<string, unknown>;
    for (const key of TOOL_PREVIEW_KEYS) {
      const value = args[key];
      if (typeof value !== "string") continue;
      const preview = compactToolPreview(value);
      if (preview !== "") {
        previews.add(preview);
        previews.add(`$ ${preview}`);
      }
    }
  }
  return previews;
}

function isToolDuplicate(text: string, previews: ReadonlySet<string>): boolean {
  const normalized = compactToolPreview(text).replace(/^```(?:\w+)?\s*|\s*```$/gu, "");
  return previews.has(normalized);
}

function hasVisibleAssistantContent(
  content: AssistantMessage["content"][number],
  previews: ReadonlySet<string>,
): boolean {
  return (
    (content.type === "text" &&
      content.text.trim() !== "" &&
      !isToolDuplicate(content.text, previews)) ||
    (content.type === "thinking" && content.thinking.trim() !== "")
  );
}

function streamingThinkingPreview(blocks: readonly string[]): string {
  let totalLength = 0;
  for (const block of blocks) totalLength += block.length + 2;
  if (totalLength <= STREAMING_THINKING_PREVIEW_CHARS) return blocks.join("\n\n");

  const tail: string[] = [];
  let remaining = STREAMING_THINKING_PREVIEW_CHARS;
  for (let index = blocks.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const block = blocks[index];
    if (block === undefined) continue;
    const part = block.length > remaining ? block.slice(-remaining) : block;
    tail.unshift(part);
    remaining -= part.length + 2;
  }
  return `…\n\n${tail.join("\n\n")}`;
}

function streamingStatusSubject(value: string): string {
  const subject = compactToolPreview(value);
  if (subject.length <= STREAMING_STATUS_MAX_CHARS) return subject;
  return `${subject.slice(0, STREAMING_STATUS_MAX_CHARS - 1)}…`;
}

function streamingThinkingStatus(message: AssistantMessage): string {
  let toolName: string | undefined;
  let hasThinking = false;
  let hasText = false;
  for (const content of message.content) {
    if (content.type === "toolCall") {
      toolName = content.name;
    } else if (content.type === "thinking" && content.thinking.trim() !== "") {
      hasThinking = true;
    } else if (content.type === "text" && content.text.trim() !== "") {
      hasText = true;
    }
  }

  if (toolName !== undefined) return `thinking · preparing ${streamingStatusSubject(toolName)}`;
  if (hasThinking) return "thinking · receiving reasoning";
  if (hasText) return "thinking · receiving response";
  return STREAMING_WAITING_LABEL;
}

export interface AssistantToolTimeline {
  readonly beforeTools: AssistantMessage;
  readonly afterToolCalls: ReadonlyMap<string, AssistantMessage>;
  readonly hasToolCalls: boolean;
}

/** Keep assistant prose after a tool call below that call's result. */
export function splitAssistantToolTimeline(message: AssistantMessage): AssistantToolTimeline {
  const beforeTools: AssistantMessage["content"] = [];
  const afterToolCalls = new Map<string, AssistantMessage>();
  let pendingAfterTool: AssistantMessage["content"] = [];
  let lastToolCallId: string | undefined;
  let hasToolCalls = false;

  const segment = (content: AssistantMessage["content"]): AssistantMessage => ({
    ...message,
    content,
    stopReason: "stop",
    errorMessage: undefined,
  });
  const flush = (): void => {
    if (lastToolCallId === undefined || pendingAfterTool.length === 0) return;
    afterToolCalls.set(lastToolCallId, segment(pendingAfterTool));
    pendingAfterTool = [];
  };

  for (const content of message.content) {
    if (content.type === "toolCall") {
      flush();
      hasToolCalls = true;
      lastToolCallId = content.id;
    } else if (hasToolCalls) {
      pendingAfterTool.push(content);
    } else {
      beforeTools.push(content);
    }
  }
  flush();

  return {
    beforeTools: hasToolCalls ? segment(beforeTools) : message,
    afterToolCalls,
    hasToolCalls,
  };
}

/**
 * Component that renders a complete assistant message
 */
export class AssistantMessageComponent extends Container {
  private contentContainer: Container;
  private hideThinkingBlock: boolean;
  private markdownTheme: MarkdownTheme;
  private hiddenThinkingLabel: string;
  private outputPad: number;
  private lastMessage?: AssistantMessage;
  private hasToolCalls = false;
  private isStreaming = false;

  constructor(
    message?: AssistantMessage,
    hideThinkingBlock = false,
    markdownTheme: MarkdownTheme = getMarkdownTheme(),
    hiddenThinkingLabel = "thinking …",
    outputPad = 1,
  ) {
    super();

    this.hideThinkingBlock = hideThinkingBlock;
    this.markdownTheme = markdownTheme;
    this.hiddenThinkingLabel = hiddenThinkingLabel;
    this.outputPad = outputPad;

    // Container for text/thinking content
    this.contentContainer = new Container();
    this.addChild(this.contentContainer);

    if (message) {
      this.updateContent(message);
    }
  }

  override invalidate(): void {
    super.invalidate();
    if (this.lastMessage) {
      this.updateContent(this.lastMessage);
    }
  }

  setHideThinkingBlock(hide: boolean): void {
    this.hideThinkingBlock = hide;
    if (this.lastMessage) {
      this.updateContent(this.lastMessage);
    }
  }

  setHiddenThinkingLabel(label: string): void {
    this.hiddenThinkingLabel = label;
    if (this.lastMessage) {
      this.updateContent(this.lastMessage);
    }
  }

  setOutputPad(padding: number): void {
    this.outputPad = padding;
    if (this.lastMessage) {
      this.updateContent(this.lastMessage);
    }
  }

  setStreaming(streaming: boolean): void {
    this.isStreaming = streaming;
  }

  getContentLines(width: number): VirtualizedLines {
    const source = this.getChildContentLines(width);
    return mapVirtualizedLines(source, (line, index, length) => {
      if (this.hasToolCalls || length === 0) return line;
      if (index === 0) return `${OSC133_ZONE_START}${line}`;
      if (index === length - 1) return `${OSC133_ZONE_END}${OSC133_ZONE_FINAL}${line}`;
      return line;
    });
  }

  override render(width: number): string[] {
    const lines = super.render(width);
    if (this.hasToolCalls || lines.length === 0) {
      return lines;
    }

    lines[0] = OSC133_ZONE_START + lines[0];
    lines[lines.length - 1] = OSC133_ZONE_END + OSC133_ZONE_FINAL + lines[lines.length - 1];
    return lines;
  }

  updateContent(message: AssistantMessage): void {
    this.lastMessage = message;
    const previews = toolCallPreviews(message.content);

    // Clear content container
    this.contentContainer.clear();

    const hasVisibleContent = message.content.some((content) =>
      hasVisibleAssistantContent(content, previews),
    );

    if (hasVisibleContent) {
      this.contentContainer.addChild(new Spacer(1));
    }

    // Render content in order
    let renderedHiddenThinking = false;
    for (let i = 0; i < message.content.length; i++) {
      const content = message.content[i];
      if (!content) {
        continue;
      }
      if (
        content.type === "text" &&
        content.text.trim() &&
        !isToolDuplicate(content.text, previews)
      ) {
        // Assistant text messages with no background - trim the text
        // Set paddingY=0 to avoid extra spacing before tool executions
        this.contentContainer.addChild(
          new Markdown(content.text.trim(), this.outputPad, 0, this.markdownTheme),
        );
      } else if (content.type === "thinking") {
        const thinkingBlocks: string[] = [];
        for (; i < message.content.length; i++) {
          const thinkingContent = message.content[i];
          if (!thinkingContent || thinkingContent.type !== "thinking") {
            break;
          }
          const thinking = thinkingContent.thinking.trim();
          if (thinking) {
            thinkingBlocks.push(thinking);
          }
        }
        i--;

        if (thinkingBlocks.length === 0) {
          continue;
        }

        // Add spacing only when another visible assistant content block follows.
        // This avoids a superfluous blank line before separately-rendered tool execution blocks.
        const hasVisibleContentAfter = message.content
          .slice(i + 1)
          .some((c) => hasVisibleAssistantContent(c, previews));

        let renderedThinking = false;
        if (this.hideThinkingBlock) {
          if (!renderedHiddenThinking) {
            const label = this.isStreaming
              ? streamingThinkingStatus(message)
              : this.hiddenThinkingLabel;
            this.contentContainer.addChild(
              new TruncatedText(
                `${" ".repeat(Math.max(0, this.outputPad))}${theme.italic(theme.fg("thinkingText", label))}`,
                0,
                0,
              ),
            );
            renderedHiddenThinking = true;
            renderedThinking = true;
          }
        } else {
          const thinkingMarkdown = new Markdown(
            this.isStreaming
              ? streamingThinkingPreview(thinkingBlocks)
              : thinkingBlocks.join("\n\n"),
            0,
            0,
            this.markdownTheme,
            {
              color: (text: string) => theme.fg("thinkingText", text),
              italic: true,
            },
          );
          this.contentContainer.addChild(
            new TranscriptSection({
              label: "thinking",
              content: thinkingMarkdown,
              contentPrefix: " ".repeat(Math.max(0, this.outputPad)),
              borderColor: "thinkingText",
              maxWidth: TRANSCRIPT_SECTION_PREVIEW_WIDTH + 4,
            }),
          );
          renderedThinking = true;
        }
        if (renderedThinking && hasVisibleContentAfter) {
          this.contentContainer.addChild(new Spacer(1));
        }
      }
    }

    if (
      this.hideThinkingBlock &&
      this.isStreaming &&
      !renderedHiddenThinking &&
      !hasVisibleContent
    ) {
      this.contentContainer.addChild(
        new TruncatedText(
          `${" ".repeat(Math.max(0, this.outputPad))}${theme.italic(theme.fg("thinkingText", streamingThinkingStatus(message)))}`,
          0,
          0,
        ),
      );
    }

    // Check if incomplete/failed - show after partial content.
    // For aborted/error tool calls, tool execution components show the error.
    // Length stops can happen before a tool call is complete, so surface them here too.
    const hasToolCalls = message.content.some((c) => c.type === "toolCall");
    this.hasToolCalls = hasToolCalls;
    if (message.stopReason === "length") {
      this.contentContainer.addChild(new Spacer(1));
      this.contentContainer.addChild(
        new Text(
          theme.fg(
            "error",
            "error: model stopped because it reached the maximum output token limit; the response may be incomplete",
          ),
          this.outputPad,
          0,
        ),
      );
    } else if (!hasToolCalls) {
      if (message.stopReason === "aborted") {
        const abortMessage =
          message.errorMessage && message.errorMessage !== "Request was aborted"
            ? message.errorMessage
            : "operation aborted";
        this.contentContainer.addChild(new Spacer(1));
        this.contentContainer.addChild(
          new Text(theme.fg("error", abortMessage), this.outputPad, 0),
        );
      } else if (message.stopReason === "error") {
        const errorMsg = message.errorMessage || "unknown error";
        this.contentContainer.addChild(new Spacer(1));
        this.contentContainer.addChild(
          new Text(theme.fg("error", `error: ${errorMsg}`), this.outputPad, 0),
        );
      }
    }
  }
}
