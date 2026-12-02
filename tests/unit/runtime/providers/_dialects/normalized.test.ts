import { expect, it } from "vitest";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import { requestNormalized } from "../../../../../packages/runtime/src/providers/_dialects/normalized.ts";

it.each(["generate-content", "bedrock-converse"] as const)(
  "normalized %s retains system instructions and tool correlation",
  async (provider) => {
    const bodies: ControlObject[] = [];
    const request = requestNormalized({
      provider,
      selection: {
        accountId: "account",
        apiKey: "synthetic-secret",
        model: "synthetic-model",
        ...(provider === "bedrock-converse" ? { region: "us-east-1" } : {}),
      },
      request: {
        requestId: "next",
        modelId: "synthetic-model",
        options: { effort: null, maxOutputTokens: 32 },
        tools: [
          {
            target: { kind: "core", id: "read" },
            alias: "read",
            description: "Read a file",
            inputSchema: {
              type: "object",
              properties: {},
              required: [],
              additionalProperties: false,
            },
            schemaRevision: "1",
          },
        ],
        messages: [
          { kind: "system", text: "Profile instruction" },
          { kind: "system", text: "Skill instruction" },
          {
            kind: "tool-call",
            callId: "call-not-tool-name",
            tool: { kind: "core", id: "read" },
            arguments: {},
          },
          {
            kind: "tool-result",
            callId: "call-not-tool-name",
            result: { status: "completed", text: "file bytes", artifacts: [] },
          },
        ],
      },
      fetcher: async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("missing request body");
        bodies.push(JSON.parse(init.body) as ControlObject);
        return new Response("", { status: 503 });
      },
    });
    await expect(request).rejects.toThrow("model request");
    expect(bodies).toHaveLength(1);
    expect(
      provider === "generate-content" ? bodies[0]?.["systemInstruction"] : bodies[0]?.["system"],
    ).toEqual(
      provider === "generate-content"
        ? { parts: [{ text: "Profile instruction\nSkill instruction" }] }
        : [{ text: "Profile instruction\nSkill instruction" }],
    );
    const contents = bodies[0]?.["contents"];
    expect(provider === "generate-content" ? contents : null).toEqual(
      provider === "generate-content"
        ? [
            {
              role: "model",
              parts: [{ functionCall: { id: "call-not-tool-name", name: "read", args: {} } }],
            },
            {
              role: "user",
              parts: [
                {
                  functionResponse: {
                    id: "call-not-tool-name",
                    name: "read",
                    response: { status: "completed", text: "file bytes", artifacts: [] },
                  },
                },
              ],
            },
          ]
        : null,
    );
  },
);

it.each(["", "nonempty-secret"])(
  "anonymous normalized output keeps nonempty secret protection (%s)",
  async (apiKey) => {
    const result = requestNormalized({
      provider: "chat-completions",
      selection: { accountId: "account", apiKey, model: "synthetic-model" },
      ...(apiKey === ""
        ? {
            chat: {
              service: "local" as const,
              local: {
                endpoint: "http://127.0.0.1:9000/v1/chat/completions",
                responseMode: "json" as const,
                capabilities: "functions" as const,
              },
            },
          }
        : {}),
      request: {
        requestId: "local",
        modelId: "synthetic-model",
        messages: [{ kind: "user", text: "Hello" }],
        tools: [],
        options: { effort: null, maxOutputTokens: 32 },
      },
      fetcher: async () =>
        apiKey === ""
          ? new Response(
              JSON.stringify({
                id: "reply",
                object: "chat.completion",
                created: 1800000323,
                model: "synthetic-model",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "local reply" },
                    finish_reason: "stop",
                  },
                ],
              }),
              { headers: { "content-type": "application/json" } },
            )
          : new Response(
              `data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: apiKey }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
              { headers: { "content-type": "text/event-stream" } },
            ),
    }).then(
      (value) => ({ status: "completed", value }),
      (error: unknown) => {
        if (apiKey === "") throw error;
        return { status: "refused" };
      },
    );
    expect(await result).toMatchObject({ status: apiKey === "" ? "completed" : "refused" });
  },
);

it.each([false, true])(
  "late wire aliases require explicit retained call eligibility (%s)",
  async (retained) => {
    const offer = {
      target: { kind: "mcp" as const, selectionId: "lookup", toolId: "lookup" },
      alias: "lookup",
      description: "Lookup",
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
        additionalProperties: false as const,
      },
      schemaRevision: "1",
    };
    const bodies: ControlObject[] = [];
    const response = requestNormalized({
      provider: "chat-completions",
      selection: { accountId: "account", apiKey: "", model: "synthetic-model" },
      chat: {
        service: "local",
        local: {
          endpoint: "http://127.0.0.1:9000/v1/chat/completions",
          responseMode: "json",
          capabilities: "functions",
        },
      },
      request: {
        requestId: "late",
        modelId: "synthetic-model",
        messages: [{ kind: "user", text: "Continue" }],
        tools: [],
        options: { effort: null, maxOutputTokens: 32 },
      },
      historyTools: [offer],
      ...(retained ? { retainedTools: [offer] } : {}),
      fetcher: async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("missing body");
        bodies.push(JSON.parse(init.body) as ControlObject);
        return new Response(
          JSON.stringify({
            id: "reply",
            object: "chat.completion",
            created: 1800000323,
            model: "synthetic-model",
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "late-call",
                      type: "function",
                      function: { name: "lookup", arguments: "{}" },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        );
      },
    });
    const outcome = await response.catch((error: unknown) => {
      if (!(error instanceof Error)) throw error;
      return error.message;
    });
    expect(outcome).toEqual(
      retained
        ? {
            requestId: "late",
            finish: "tool-calls",
            output: [{ kind: "tool-call", callId: "late-call", tool: offer.target, arguments: {} }],
          }
        : "model returned an unselected tool",
    );
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.["tools"]).toEqual([]);
  },
);
