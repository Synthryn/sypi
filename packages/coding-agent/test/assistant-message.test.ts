import type { AssistantMessage } from "@synthryn/sypi-ai";
import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, test } from "vitest";
import {
  AssistantMessageComponent,
  splitAssistantToolTimeline,
} from "../src/modes/interactive/components/assistant-message.ts";
import { UserMessageComponent } from "../src/modes/interactive/components/user-message.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";

function createAssistantMessage(
  content: AssistantMessage["content"],
  overrides: Partial<Pick<AssistantMessage, "stopReason">> = {},
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-responses",
    provider: "openai",
    model: "gpt-4o-mini",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: overrides.stopReason ?? "stop",
    timestamp: Date.now(),
  };
}

describe("AssistantMessageComponent", () => {
  test("adds OSC 133 zone markers to assistant messages without tool calls", () => {
    initTheme("dark");

    const component = new AssistantMessageComponent(
      createAssistantMessage([{ type: "text", text: "hello" }]),
    );
    const lines = component.render(40);

    expect(lines).not.toHaveLength(0);
    expect(lines[0]).toContain(OSC133_ZONE_START);
    expect(lines[lines.length - 1].startsWith(OSC133_ZONE_END + OSC133_ZONE_FINAL)).toBe(true);
  });

  test("does not add OSC 133 zone markers when assistant message contains tool calls", () => {
    initTheme("dark");

    const component = new AssistantMessageComponent(
      createAssistantMessage([
        { type: "text", text: "calling tool" },
        { type: "toolCall", id: "tool-1", name: "read", arguments: { path: "file.txt" } },
      ]),
    );
    const rendered = component.render(60).join("\n");

    expect(rendered.includes(OSC133_ZONE_START)).toBe(false);
    expect(rendered.includes(OSC133_ZONE_END)).toBe(false);
    expect(rendered.includes(OSC133_ZONE_FINAL)).toBe(false);
  });

  test("removes command text duplicated by a structured tool call", () => {
    initTheme("dark");

    const component = new AssistantMessageComponent(
      createAssistantMessage([
        { type: "text", text: "$ ls -la" },
        { type: "toolCall", id: "tool-1", name: "scratch", arguments: { command: "ls -la" } },
      ]),
    );

    expect(stripAnsi(component.render(60).join("\n"))).not.toContain("ls -la");
  });

  test("keeps prose after a tool call for the result boundary", () => {
    initTheme("dark");

    const message = createAssistantMessage([
      { type: "text", text: "before" },
      { type: "toolCall", id: "tool-1", name: "scratch", arguments: { op: "path" } },
      { type: "text", text: "after" },
    ]);
    const timeline = splitAssistantToolTimeline(message);

    expect(timeline.hasToolCalls).toBe(true);
    expect(timeline.beforeTools.content).toEqual([{ type: "text", text: "before" }]);
    expect(timeline.afterToolCalls.get("tool-1")?.content).toEqual([
      { type: "text", text: "after" },
    ]);
  });

  test("renders length stops as visible errors", () => {
    initTheme("dark");

    const component = new AssistantMessageComponent(
      createAssistantMessage([{ type: "thinking", thinking: "private reasoning" }], {
        stopReason: "length",
      }),
      true,
    );
    const rendered = component.render(80).join("\n");

    expect(rendered).toContain("thinking …");
    expect(rendered).toContain("maximum output token limit");
    expect(rendered).toContain("response may be incomplete");
  });

  test("coalesces adjacent thinking blocks into one hidden thinking label", () => {
    initTheme("dark");

    const component = new AssistantMessageComponent(
      createAssistantMessage([
        { type: "thinking", thinking: "first thought" },
        { type: "thinking", thinking: "" },
        { type: "thinking", thinking: "second thought" },
        { type: "text", text: "answer" },
      ]),
      true,
    );
    const rendered = stripAnsi(component.render(80).join("\n"));

    expect(rendered.match(/thinking …/gu)).toHaveLength(1);
    expect(rendered).toContain("answer");
  });

  test("replaces the hidden streaming label with observable phases", () => {
    initTheme("dark");

    const component = new AssistantMessageComponent(undefined, true);
    component.setStreaming(true);
    component.updateContent(createAssistantMessage([]));

    expect(component.render(80)).toHaveLength(1);
    expect(component.render(20)).toHaveLength(1);
    expect(stripAnsi(component.render(80).join("\n"))).toContain("thinking · waiting for model");

    component.updateContent(
      createAssistantMessage([{ type: "thinking", thinking: "partial reasoning" }]),
    );
    expect(stripAnsi(component.render(80).join("\n"))).toContain("thinking · receiving reasoning");

    component.updateContent(
      createAssistantMessage([{ type: "toolCall", id: "tool-1", name: "bash", arguments: {} }]),
    );
    expect(stripAnsi(component.render(80).join("\n"))).toContain("thinking · preparing bash");

    component.setStreaming(false);
    component.updateContent(
      createAssistantMessage([{ type: "thinking", thinking: "settled reasoning" }]),
    );
    expect(stripAnsi(component.render(80).join("\n"))).toContain("thinking …");
  });

  test("bounds live thinking output and restores the full text when settled", () => {
    initTheme("dark");

    const thinking = `BEGIN_UNIQUE ${"x ".repeat(6000)} END_UNIQUE`;
    const message = createAssistantMessage([{ type: "thinking", thinking }]);
    const component = new AssistantMessageComponent();
    component.setStreaming(true);
    component.updateContent(message);

    const live = stripAnsi(component.render(80).join("\n"));
    expect(live).not.toContain("BEGIN_UNIQUE");
    expect(live).toContain("END_UNIQUE");

    component.setStreaming(false);
    component.updateContent(message);
    const settled = stripAnsi(component.render(80).join("\n"));
    expect(settled).toContain("BEGIN_UNIQUE");
    expect(settled).toContain("END_UNIQUE");
  });

  test("lets settled thinking use a wider transcript card", () => {
    initTheme("dark");

    const component = new AssistantMessageComponent(
      createAssistantMessage([{ type: "thinking", thinking: `thought ${"x ".repeat(80)}` }]),
    );
    const topBorder = component
      .render(140)
      .map(stripAnsi)
      .find((line) => line.startsWith("╭─") && line.includes("thinking"));

    expect(topBorder).toBeDefined();
    expect(visibleWidth(topBorder ?? "")).toBeGreaterThan(72);
    expect(visibleWidth(topBorder ?? "")).toBeLessThanOrEqual(140);
  });

  test("uses configured output padding for text and thinking", () => {
    initTheme("dark");

    const component = new AssistantMessageComponent(
      createAssistantMessage([
        { type: "text", text: "hello" },
        { type: "thinking", thinking: "reasoning" },
      ]),
      false,
      undefined,
      "Thinking...",
      1,
    );
    const lines = component.render(80).map((line) => stripAnsi(line));

    expect(lines.some((line) => line.includes(" hello"))).toBe(true);
    expect(lines.some((line) => line.includes(" reasoning"))).toBe(true);

    component.setOutputPad(0);
    const updatedLines = component.render(80).map((line) => stripAnsi(line));
    expect(updatedLines.some((line) => line.startsWith("hello"))).toBe(true);
    expect(updatedLines.some((line) => line.includes("│ reasoning"))).toBe(true);
  });

  test("uses configured output padding for user messages", () => {
    initTheme("dark");

    const paddedComponent = new UserMessageComponent("hello", undefined, 1);
    const paddedLines = paddedComponent.render(40).map((line) => stripAnsi(line));
    expect(paddedLines.some((line) => line.includes("│  hello"))).toBe(true);

    const unpaddedComponent = new UserMessageComponent("hello", undefined, 0);
    const unpaddedLines = unpaddedComponent.render(40).map((line) => stripAnsi(line));
    expect(unpaddedLines.some((line) => line.includes("│ hello"))).toBe(true);
  });
});
