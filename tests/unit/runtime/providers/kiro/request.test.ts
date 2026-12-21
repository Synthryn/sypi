import { describe, expect, it } from "vitest";
import type {
  ProviderPrepareInput,
  ToolOffer,
} from "../../../../../packages/protocol/src/plugin-customization-contract.ts";
import { buildKiroRequest } from "../../../../../packages/runtime/src/providers/kiro/request.ts";

const read: ToolOffer = {
  target: { kind: "core", id: "read" },
  alias: "read_file",
  description: "Read a file",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: [],
    additionalProperties: false,
  },
  schemaRevision: "1",
};

function input(over: Partial<ProviderPrepareInput> = {}): ProviderPrepareInput {
  return {
    requestId: "r1",
    modelId: "claude-x",
    messages: [
      { kind: "system", text: "Be brief." },
      { kind: "user", text: "open a.txt" },
      { kind: "assistant", text: "Opening." },
      { kind: "tool-call", callId: "c1", tool: read.target, arguments: { path: "a.txt" } },
      {
        kind: "tool-result",
        callId: "c1",
        result: { status: "completed", text: "hello", artifacts: [] },
      },
    ],
    tools: [read],
    options: { effort: null, maxOutputTokens: 4096 },
    ...over,
  };
}

describe("kiro request body", () => {
  it("maps system prompt, tool call and tool result into alternating turns", () => {
    const body = buildKiroRequest(input(), { conversationId: "conv", profileArn: "arn:p" });
    const state = body.conversationState;
    expect(state.conversationId).toBe("conv");
    expect(body.profileArn).toBe("arn:p");
    expect(state.history).toEqual([
      {
        userInputMessage: {
          content: "Be brief.\n\nopen a.txt",
          modelId: "claude-x",
          origin: "KIRO_CLI",
        },
      },
      {
        assistantResponseMessage: {
          content: "Opening.",
          toolUses: [{ name: "read_file", toolUseId: "c1", input: { path: "a.txt" } }],
        },
      },
    ]);
    expect(state.currentMessage.userInputMessage).toEqual({
      content: "",
      modelId: "claude-x",
      origin: "KIRO_CLI",
      userInputMessageContext: {
        tools: [
          {
            toolSpecification: {
              name: "read_file",
              description: "Read a file",
              inputSchema: { json: read.inputSchema },
            },
          },
        ],
        toolResults: [{ content: [{ text: "hello" }], status: "success", toolUseId: "c1" }],
      },
    });
  });

  it("marks failed results as errors and declares retired tools used in history", () => {
    const body = buildKiroRequest(input({ tools: [] }), {
      conversationId: "c",
      historyTools: [read],
    });
    const context = body.conversationState.currentMessage.userInputMessage.userInputMessageContext;
    expect(context?.tools?.map((tool) => tool.toolSpecification.name)).toEqual(["read_file"]);
    const failed = buildKiroRequest(
      input({
        messages: [
          { kind: "user", text: "go" },
          { kind: "tool-call", callId: "c1", tool: read.target, arguments: {} },
          {
            kind: "tool-result",
            callId: "c1",
            result: { status: "failed", text: "boom", artifacts: [] },
          },
        ],
      }),
      { conversationId: "c" },
    );
    expect(
      failed.conversationState.currentMessage.userInputMessage.userInputMessageContext
        ?.toolResults?.[0]?.status,
    ).toBe("error");
  });

  it("rejects history naming a tool nobody offered", () => {
    expect(() => buildKiroRequest(input({ tools: [] }), { conversationId: "c" })).toThrow(
      /unselected/,
    );
  });

  it("sends thinking fields per control and omits them without one", () => {
    const withEffort = (effort: string | null) =>
      input({ options: { effort, maxOutputTokens: 1000 } });
    const adaptive = { mode: "adaptive", suppressWhenOff: true } as const;
    expect(
      buildKiroRequest(withEffort("high"), { conversationId: "c", thinking: adaptive })
        .additionalModelRequestFields,
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
      max_tokens: 1000,
    });
    expect(
      buildKiroRequest(withEffort(null), { conversationId: "c", thinking: adaptive })
        .additionalModelRequestFields,
    ).toEqual({ thinking: { type: "disabled" } });
    expect(
      buildKiroRequest(withEffort(null), {
        conversationId: "c",
        thinking: { mode: "effort", suppressWhenOff: true },
      }).additionalModelRequestFields,
    ).toEqual({ reasoning: { effort: "none" } });
    expect(
      buildKiroRequest(withEffort("high"), { conversationId: "c" }).additionalModelRequestFields,
    ).toBeUndefined();
  });
});
