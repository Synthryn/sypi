import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { convertTools as convertGoogleTools } from "../src/api/google-shared.ts";
import { convertResponsesTools } from "../src/api/openai-responses-shared.ts";
import { streamSimple } from "../src/compat.ts";
import type { Context, Model, Tool } from "../src/types.ts";

/**
 * Mirrors the shipped edit tool: a TypeBox union of object members, which
 * serializes to {"anyOf": [...]} with no top-level "type". DeepSeek rejects
 * exactly this shape with HTTP 400.
 */
const editParameters = Type.Union(
  [
    Type.Object({ kind: Type.Literal("replace"), path: Type.String() }),
    Type.Object({ kind: Type.Literal("patch"), patch: Type.String() }),
  ],
  { description: "choose replace or patch" },
);

function makeEditTool(): Tool {
  return {
    name: "edit",
    description: "Edit files",
    parameters: editParameters,
  };
}

function makeOpenAICompletionsModel(): Model<"openai-completions"> {
  return {
    id: "deepseek-v4-flash",
    name: "DeepSeek V4 Flash",
    api: "openai-completions",
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
  };
}

interface CapturedPayload {
  tools?: Array<{ function: { name: string; parameters: Record<string, unknown> } }>;
}

class PayloadCaptured extends Error {}

async function captureOpenAICompletionsPayload(context: Context): Promise<CapturedPayload> {
  let captured: CapturedPayload | undefined;
  const stream = streamSimple(makeOpenAICompletionsModel(), context, {
    apiKey: "fake-key",
    onPayload: (payload) => {
      captured = payload as CapturedPayload;
      throw new PayloadCaptured();
    },
  });
  await stream.result();
  if (!captured) throw new Error("Expected payload capture");
  return captured;
}

describe("tool schema serialization for providers", () => {
  it("openai-completions (DeepSeek wire) emits a top-level type for a union schema", async () => {
    const payload = await captureOpenAICompletionsPayload({
      messages: [{ role: "user", content: "hello", timestamp: 1 }],
      tools: [makeEditTool()],
    });

    const parameters = payload.tools?.[0]?.function.parameters;
    expect(parameters).toBeDefined();
    expect(parameters?.type).toBe("object");
    expect(parameters?.anyOf).toHaveLength(2);
    expect(parameters?.description).toBe("choose replace or patch");
  });

  it("openai-completions leaves the shared schema object unmutated", async () => {
    expect(editParameters).not.toHaveProperty("type");
    await captureOpenAICompletionsPayload({
      messages: [{ role: "user", content: "hello", timestamp: 1 }],
      tools: [makeEditTool()],
    });
    expect(editParameters).not.toHaveProperty("type");
  });

  it("openai-completions passes an already-typed schema through unchanged", async () => {
    const objectParameters = Type.Object({ path: Type.String() });
    const payload = await captureOpenAICompletionsPayload({
      messages: [{ role: "user", content: "hello", timestamp: 1 }],
      tools: [{ name: "read", description: "Read a file", parameters: objectParameters }],
    });
    expect(payload.tools?.[0]?.function.parameters).toEqual(objectParameters);
  });

  it("openai responses emits a top-level type for a union schema", () => {
    const tools = convertResponsesTools([makeEditTool()]);
    const functionTool = tools[0] as Extract<(typeof tools)[number], { type: "function" }>;
    const parameters = functionTool.parameters as Record<string, unknown>;
    expect(parameters.type).toBe("object");
    expect(parameters.anyOf).toHaveLength(2);
  });

  it("google parametersJsonSchema emits a top-level type for a union schema", () => {
    const declarations = convertGoogleTools([makeEditTool()]);
    const parameters = declarations?.[0]?.functionDeclarations?.[0]?.parametersJsonSchema as
      | Record<string, unknown>
      | undefined;
    expect(parameters?.type).toBe("object");
    expect(parameters?.anyOf).toHaveLength(2);
  });

  it("google legacy parameters emit a top-level type for a union schema", () => {
    const declarations = convertGoogleTools([makeEditTool()], true);
    const parameters = declarations?.[0]?.functionDeclarations?.[0]?.parameters as
      | Record<string, unknown>
      | undefined;
    expect(parameters?.type).toBe("object");
    expect(parameters?.anyOf).toHaveLength(2);
  });
});
