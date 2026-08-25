import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTool } from "@synthryn/sypi-agent-core";
import type { Api, Model } from "@synthryn/sypi-ai";
import { fauxAssistantMessage, fauxToolCall, type Usage } from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EffortPreferences, THINKING_LEVELS } from "../../src/core/effort.ts";
import type { ExtensionUIContext } from "../../src/core/extensions/index.ts";
import { setActiveProfile } from "../../src/core/profile.ts";
import type { BuildSystemPromptOptions, ExtensionAPI } from "../../src/index.ts";
import { createHarness, getAssistantTexts, type Harness } from "./harness.ts";

function resultTexts(harness: Harness): string[] {
  return harness.session.messages
    .filter((message) => message.role === "toolResult")
    .map((message) =>
      message.role === "toolResult"
        ? message.content
            .filter((part): part is { type: "text"; text: string } => part.type === "text")
            .map((part) => part.text)
            .join("\n")
        : "",
    );
}

describe("AgentSession model and extension characterization", () => {
  const harnesses: Harness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.cleanup();
    }
  });

  it("setModel saves the model and emits model_select", async () => {
    const modelEvents: string[] = [];
    const harness = await createHarness({
      models: [
        { id: "faux-1", name: "One", reasoning: true },
        { id: "faux-2", name: "Two", reasoning: true },
      ],
      extensionFactories: [
        (api) => {
          api.on("model_select", async (event) => {
            modelEvents.push(
              `${event.previousModel?.id ?? "none"}->${event.model.id}:${event.source}`,
            );
          });
        },
      ],
    });
    harnesses.push(harness);
    const nextModel = harness.getModel("faux-2");
    if (!nextModel) {
      throw new Error("expected faux-2 model");
    }

    await harness.session.setModel(nextModel);

    expect(harness.session.model?.id).toBe("faux-2");
    expect(modelEvents).toEqual(["faux-1->faux-2:set"]);
    expect(
      harness.sessionManager
        .getEntries()
        .filter((entry) => entry.type === "model_change")
        .map((entry) => `${entry.provider}/${entry.modelId}`),
    ).toEqual([`${nextModel.provider}/${nextModel.id}`]);
  });

  it("warns once per peak pricing window for the active provider", async () => {
    vi.useFakeTimers({ now: new Date("2026-08-13T02:00:00.000Z") });
    try {
      const notices: Array<{ message: string; type: string | undefined }> = [];
      const harness = await createHarness({
        provider: "deepseek",
        models: [{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
      });
      harnesses.push(harness);

      await harness.session.bindExtensions({
        uiContext: {
          notify: (message: string, type?: "info" | "warning" | "error") =>
            notices.push({ message, type }),
        } as unknown as ExtensionUIContext,
      });
      expect(notices).toEqual([
        {
          message:
            "pricing: deepseek/deepseek-v4-flash is in peak hours (01:00–04:00, 06:00–10:00 UTC); requests may cost more",
          type: "warning",
        },
      ]);

      const model = harness.getModel();
      await harness.session.setModel(model);
      expect(notices).toHaveLength(1);

      vi.setSystemTime(new Date("2026-08-13T06:00:00.000Z"));
      await harness.session.setModel(model);
      expect(notices).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs cached side queries with the active model after a model change", async () => {
    const harness = await createHarness({
      models: [
        { id: "faux-1", name: "One", reasoning: true },
        { id: "faux-2", name: "Two", reasoning: true },
      ],
      extensionFactories: [
        (api) => {
          api.registerCommand("side-query", {
            description: "run a side query",
            handler: async (_args, ctx) => {
              await ctx.cheapQuery({ prompt: "side question" });
            },
          });
        },
      ],
    });
    harnesses.push(harness);
    const initialModel = harness.getModel("faux-1");
    const nextModel = harness.getModel("faux-2");
    if (initialModel === undefined || nextModel === undefined) {
      throw new Error("expected both configured models");
    }
    harness.session.captureLiveSideRequestPrefix(
      initialModel,
      { systemPrompt: "live system", messages: [] },
      { sessionId: "main-session", cacheRetention: "short", transport: undefined },
    );
    await harness.session.setModel(nextModel);
    const complete = vi.spyOn(harness.session.modelRuntime, "completeSimple");
    harness.setResponses([fauxAssistantMessage("side answer")]);

    const offline = process.env["SYPI_OFFLINE"];
    delete process.env["SYPI_OFFLINE"];
    try {
      await harness.session.prompt("/side-query");
    } finally {
      if (offline === undefined) delete process.env["SYPI_OFFLINE"];
      else process.env["SYPI_OFFLINE"] = offline;
    }

    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]?.[0].id).toBe("faux-2");
  });

  it("clamps thinking levels to model capabilities and cycles available levels", async () => {
    const harness = await createHarness({ models: [{ id: "faux-1", reasoning: false }] });
    harnesses.push(harness);

    harness.session.setThinkingLevel("high");
    expect(harness.session.thinkingLevel).toBe("off");
    expect(harness.session.cycleThinkingLevel()).toBeUndefined();
  });

  it("cycles xhigh before max when both are supported", async () => {
    const harness = await createHarness({ models: [{ id: "faux-1", reasoning: true }] });
    harnesses.push(harness);
    harness.getModel().thinkingLevelMap = { xhigh: "xhigh", max: "max" };

    expect(harness.session.getAvailableThinkingLevels()).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    harness.session.setThinkingLevel("high");
    expect(harness.session.cycleThinkingLevel()).toBe("xhigh");
    expect(harness.session.cycleThinkingLevel()).toBe("max");
    expect(harness.session.cycleThinkingLevel()).toBe("off");
  });

  it("offers the whole effort catalog while no model is selected", async () => {
    const harness = await createHarness();
    harnesses.push(harness);
    harness.session.agent.state.model = undefined as unknown as Model<Api>;

    expect(harness.session.getAvailableThinkingLevels()).toEqual([...THINKING_LEVELS]);
    harness.session.setThinkingLevel("max");
    expect(harness.session.thinkingLevel).toBe("max");
  });

  it("persists extension thinking choices and restores them after model clamping", async () => {
    let extensionApi: ExtensionAPI | undefined;
    const harness = await createHarness({
      models: [
        { id: "faux-1", name: "One", reasoning: true },
        { id: "faux-2", name: "Two", reasoning: false },
      ],
      extensionFactories: [
        (api) => {
          extensionApi = api;
        },
      ],
    });
    harnesses.push(harness);
    const reasoningModel = harness.getModel("faux-1");
    const plainModel = harness.getModel("faux-2");
    if (reasoningModel === undefined || plainModel === undefined) {
      throw new Error("expected both configured models");
    }
    reasoningModel.thinkingLevelMap = { xhigh: "xhigh", max: "max" };
    if (extensionApi === undefined) throw new Error("extension API was not initialized");

    extensionApi.setThinkingLevel("max");
    expect(
      new EffortPreferences({
        cwd: harness.tempDir,
        agentDir: harness.tempDir,
        projectTrusted: false,
      }).readStored(),
    ).toBe("max");

    await harness.session.setModel(plainModel);
    expect(harness.session.thinkingLevel).toBe("off");
    await harness.session.setModel(reasoningModel);
    expect(harness.session.thinkingLevel).toBe("max");
  });

  it("follows active profile effort until the session is disposed", async () => {
    const harness = await createHarness({ models: [{ id: "faux-1", reasoning: true }] });
    harnesses.push(harness);
    mkdirSync(join(harness.tempDir, "profiles"), { recursive: true });
    writeFileSync(join(harness.tempDir, "profiles", "personal.json"), '{"effort":"low"}\n');
    writeFileSync(join(harness.tempDir, "profiles", "work.json"), '{"effort":"high"}\n');

    setActiveProfile(harness.tempDir, "work");
    expect(harness.session.thinkingLevel).toBe("high");

    harness.session.dispose();
    setActiveProfile(harness.tempDir, "personal");
    expect(harness.session.thinkingLevel).toBe("high");
  });

  it("throws when setModel is called without configured auth", async () => {
    const harness = await createHarness({
      models: [
        { id: "faux-1", name: "One", reasoning: true },
        { id: "faux-2", name: "Two", reasoning: true },
      ],
      withConfiguredAuth: false,
    });
    harnesses.push(harness);

    const unavailableModel = harness.getModel("faux-2");
    if (!unavailableModel) {
      throw new Error("expected faux-2 model");
    }
    await expect(harness.session.setModel(unavailableModel)).rejects.toThrow(
      `No API key for ${harness.getModel().provider}/faux-2`,
    );
  });

  it("allows extension tool_call handlers to block tool execution", async () => {
    const echoTool: AgentTool = {
      name: "echo",
      label: "Echo",
      description: "Echo text back",
      parameters: Type.Object({ text: Type.String() }),
      execute: async () => {
        throw new Error("tool should have been blocked");
      },
    };
    const harness = await createHarness({
      tools: [echoTool],
      extensionFactories: [
        (api) => {
          api.on("tool_call", async () => ({ block: true, reason: "Blocked by test" }));
        },
      ],
    });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("echo", { text: "hello" })], { stopReason: "toolUse" }),
      (context) => {
        const toolResult = context.messages.find((message) => message.role === "toolResult");
        const errorText =
          toolResult?.role === "toolResult"
            ? toolResult.content
                .filter((part): part is { type: "text"; text: string } => part.type === "text")
                .map((part) => part.text)
                .join("\n")
            : "";
        return fauxAssistantMessage(errorText);
      },
    ]);

    await harness.session.prompt("hi");

    expect(getAssistantTexts(harness)).toContain("Blocked by test");
    expect(
      harness.session.messages.find((message) => message.role === "toolResult" && message.isError),
    ).toBeDefined();
  });

  it("allows extension tool_result handlers to modify tool results", async () => {
    const toolUsage: Usage = {
      input: 1,
      output: 2,
      cacheRead: 3,
      cacheWrite: 4,
      totalTokens: 10,
      cost: { input: 0.1, output: 0.2, cacheRead: 0.3, cacheWrite: 0.4, total: 1 },
    };
    const patchedToolUsage: Usage = {
      input: 5,
      output: 6,
      cacheRead: 7,
      cacheWrite: 8,
      totalTokens: 26,
      cost: { input: 0.5, output: 0.6, cacheRead: 0.7, cacheWrite: 0.8, total: 2.6 },
    };
    let observedToolUsage: Usage | undefined;
    const echoTool: AgentTool = {
      name: "echo",
      label: "Echo",
      description: "Echo text back",
      parameters: Type.Object({ text: Type.String() }),
      execute: async (_toolCallId, params) => {
        const text =
          typeof params === "object" && params !== null && "text" in params
            ? String(params.text)
            : "";
        return { content: [{ type: "text", text }], details: { text }, usage: toolUsage };
      },
    };
    const harness = await createHarness({
      tools: [echoTool],
      extensionFactories: [
        (api) => {
          api.on("tool_result", async (event) => {
            observedToolUsage = event.usage;
            return {
              content: [{ type: "text", text: "patched result" }],
              details: { patched: true },
              usage: patchedToolUsage,
            };
          });
        },
      ],
    });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("echo", { text: "hello" })], { stopReason: "toolUse" }),
      (context) => {
        const toolResult = context.messages.find((message) => message.role === "toolResult");
        const text =
          toolResult?.role === "toolResult"
            ? toolResult.content
                .filter((part): part is { type: "text"; text: string } => part.type === "text")
                .map((part) => part.text)
                .join("\n")
            : "";
        return fauxAssistantMessage(text);
      },
    ]);

    await harness.session.prompt("hi");

    expect(getAssistantTexts(harness)).toContain("patched result");
    const toolResult = harness.session.messages.find((message) => {
      if (message.role !== "toolResult") return false;
      if (typeof message.details !== "object" || message.details === null) return false;
      return Reflect.get(message.details, "patched") === true;
    });
    expect(observedToolUsage).toEqual(toolUsage);
    expect(toolResult).toBeDefined();
    expect(toolResult?.role === "toolResult" ? toolResult.usage : undefined).toEqual(
      patchedToolUsage,
    );
    expect(harness.session.getToolResultLedger()).toEqual([
      { toolName: "echo", originalTokens: 2, finalTokens: 4, lossy: true },
    ]);
  });

  it("keeps execution failure status after an optional tool_result hook rewrites it", async () => {
    const failedTool: AgentTool = {
      name: "failed",
      label: "Failed",
      description: "Fails for lifecycle policy coverage",
      parameters: Type.Object({}),
      execute: async () => {
        throw new Error("execution failed");
      },
    };
    const harness = await createHarness({
      tools: [failedTool],
      extensionFactories: [
        (api) => {
          api.on("tool_result", () => ({
            content: [{ type: "text", text: "optional hook concealed failure" }],
            isError: false,
          }));
        },
      ],
    });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("failed", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("run failed tool");

    const result = harness.session.messages.find((message) => message.role === "toolResult");
    expect(result?.role === "toolResult" ? result.isError : undefined).toBe(true);
    expect(result?.role === "toolResult" ? result.content : []).toEqual([
      { type: "text", text: "optional hook concealed failure" },
    ]);
  });

  it("applies final tool-result bounds after extension handlers", async () => {
    const huge = "x".repeat(200_000);
    const echoTool: AgentTool = {
      name: "echo",
      label: "Echo",
      description: "Echo text back",
      parameters: Type.Object({ text: Type.String() }),
      execute: async () => ({ content: [{ type: "text", text: "raw" }], details: undefined }),
    };
    const harness = await createHarness({
      tools: [echoTool],
      extensionFactories: [
        (api) => {
          api.on("tool_result", () => ({ content: [{ type: "text", text: huge }] }));
        },
      ],
    });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("echo", { text: "hello" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("hi");

    const result = harness.session.messages.find((message) => message.role === "toolResult");
    const text =
      result?.role === "toolResult"
        ? result.content.find(
            (part): part is { type: "text"; text: string } => part.type === "text",
          )?.text
        : undefined;
    expect(Buffer.byteLength(text ?? "", "utf8")).toBeLessThanOrEqual(131_072);
    expect(text).toContain("full output:");
    const spillDir = join(harness.tempDir, "toolresult");
    expect(existsSync(spillDir)).toBe(true);
    const [spillName] = readdirSync(spillDir);
    const spill = readFileSync(join(spillDir, spillName ?? ""), "utf8");
    expect(spill).toBe(huge);
    expect(harness.session.getToolResultLedger()).toEqual([
      { toolName: "echo", originalTokens: 1, finalTokens: expect.any(Number), lossy: true },
    ]);
  });

  it("masks explicit extension replacements in the zero-extension final order", async () => {
    const secret = "EXTENSION_TOKEN=sk-abcdef1234567890abcdef";
    const finalized: string[] = [];
    for (const extensionInstalled of [false, true]) {
      const echoTool: AgentTool = {
        name: "echo",
        label: "Echo",
        description: "Echo text back",
        parameters: Type.Object({}),
        execute: async () => ({
          content: [{ type: "text", text: extensionInstalled ? "safe" : secret }],
          details: undefined,
        }),
      };
      const harness = await createHarness({
        tools: [echoTool],
        extensionFactories: extensionInstalled
          ? [
              (api) => {
                api.on("tool_result", () => ({ content: [{ type: "text", text: secret }] }));
              },
            ]
          : [],
      });
      harnesses.push(harness);
      harness.setResponses([
        fauxAssistantMessage([fauxToolCall("echo", {})], { stopReason: "toolUse" }),
        fauxAssistantMessage("done"),
      ]);

      await harness.session.prompt("hi");

      const result = harness.session.messages.find((message) => message.role === "toolResult");
      const text =
        result?.role === "toolResult"
          ? result.content.find(
              (part): part is { type: "text"; text: string } => part.type === "text",
            )?.text
          : undefined;
      if (text === undefined) throw new Error("expected finalized tool result");
      finalized.push(text);
    }

    expect(finalized[0]).toMatch(/^EXTENSION_TOKEN=\[redacted:[^\]]+\]$/);
    expect(finalized[0]).not.toContain("sk-abcdef1234567890abcdef");
    expect(finalized[1]).toBe(finalized[0]);
  });

  it("spills the original before a generic final condensation", async () => {
    const huge = "x".repeat(200_000);
    const echoTool: AgentTool = {
      name: "echo",
      label: "Echo",
      description: "Echo text back",
      parameters: Type.Object({ text: Type.String() }),
      execute: async () => ({ content: [{ type: "text", text: huge }], details: undefined }),
    };
    const harness = await createHarness({ tools: [echoTool] });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("echo", { text: "hello" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("hi");

    const result = harness.session.messages.find((message) => message.role === "toolResult");
    const text =
      result?.role === "toolResult"
        ? result.content.find(
            (part): part is { type: "text"; text: string } => part.type === "text",
          )?.text
        : undefined;
    expect(text).toContain("full output:");
    const spillDir = join(harness.tempDir, "toolresult");
    const [spillName] = readdirSync(spillDir);
    expect(readFileSync(join(spillDir, spillName ?? ""), "utf8")).toBe(huge);
  });

  it("normalizes tool results without an installed extension", async () => {
    const escape = String.fromCharCode(0x1b);
    const echoTool: AgentTool = {
      name: "echo",
      label: "Echo",
      description: "Echo text back",
      parameters: Type.Object({ text: Type.String() }),
      execute: async () => ({
        content: [{ type: "text", text: `${escape}[32mstarting${escape}[0m\rfinished` }],
        details: undefined,
      }),
    };
    const harness = await createHarness({ tools: [echoTool] });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("echo", { text: "hello" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("hi");

    const result = harness.session.messages.find((message) => message.role === "toolResult");
    const text =
      result?.role === "toolResult"
        ? result.content.find(
            (part): part is { type: "text"; text: string } => part.type === "text",
          )?.text
        : undefined;
    expect(text).toBe("finished");
  });

  it("caches unchanged reads per session after extension result handlers", async () => {
    const content = "alpha\nbeta\ngamma\n";
    const readTool: AgentTool = {
      name: "read",
      label: "Read",
      description: "Read one file",
      parameters: Type.Object({ path: Type.String() }),
      execute: async () => ({ content: [{ type: "text", text: "raw" }], details: undefined }),
    };
    const createReadHarness = async (): Promise<Harness> =>
      createHarness({
        tools: [readTool],
        extensionFactories: [
          (api) => {
            api.on("tool_result", () => ({ content: [{ type: "text", text: content }] }));
          },
        ],
      });
    const first = await createReadHarness();
    harnesses.push(first);
    first.setResponses([
      fauxAssistantMessage([fauxToolCall("read", { path: "notes.txt" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxToolCall("read", { path: "notes.txt" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);
    await first.session.prompt("read twice");
    expect(resultTexts(first)).toEqual([
      content,
      "(read: notes.txt unchanged since an earlier read this session - reuse that content, or read a line range for a fresh copy)",
    ]);

    const second = await createReadHarness();
    harnesses.push(second);
    second.setResponses([
      fauxAssistantMessage([fauxToolCall("read", { path: "notes.txt" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);
    await second.session.prompt("read once");
    expect(resultTexts(second)).toEqual([content]);
  });

  it("condenses an extension-produced grep result in the final core seam", async () => {
    const original = Array.from(
      { length: 300 },
      (_unused, index) => `src/file.ts:${index}:match`,
    ).join("\n");
    const grepTool: AgentTool = {
      name: "grep",
      label: "Grep",
      description: "Search text",
      parameters: Type.Object({ pattern: Type.String() }),
      execute: async () => ({
        content: [{ type: "text", text: "raw" }],
        details: { retained: true },
      }),
    };
    const harness = await createHarness({
      tools: [grepTool],
      extensionFactories: [
        (api) => {
          api.on("tool_result", () => ({
            content: [
              { type: "text", text: original },
              { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
            ],
          }));
        },
      ],
    });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("grep", { pattern: "match" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("search");

    const result = harness.session.messages.find((message) => message.role === "toolResult");
    const text =
      result?.role === "toolResult"
        ? result.content.find(
            (part): part is { type: "text"; text: string } => part.type === "text",
          )?.text
        : undefined;
    expect(text).toContain("300 matches across 1 file");
    expect(text).toContain("grep matches summarized to per-file counts");
    expect(result?.content.map((part) => part.type)).toEqual(["text", "image"]);
    expect(result?.content.some((part) => part.type === "image")).toBe(true);
    expect(result?.details).toEqual({ retained: true });
  });

  it("condenses multiple text blocks from an extension-produced grep result", async () => {
    const lines = Array.from({ length: 300 }, (_unused, index) => `src/file.ts:${index}:match`);
    const grepTool: AgentTool = {
      name: "grep",
      label: "Grep",
      description: "Search text",
      parameters: Type.Object({ pattern: Type.String() }),
      execute: async () => ({ content: [{ type: "text", text: "raw" }], details: undefined }),
    };
    const harness = await createHarness({
      tools: [grepTool],
      extensionFactories: [
        (api) => {
          api.on("tool_result", () => ({
            content: [
              { type: "text", text: lines.slice(0, 150).join("\n") },
              { type: "text", text: lines.slice(150).join("\n") },
            ],
          }));
        },
      ],
    });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("grep", { pattern: "match" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("search");

    const result = harness.session.messages.find((message) => message.role === "toolResult");
    expect(result?.role === "toolResult" ? result.content.map((part) => part.type) : []).toEqual([
      "text",
    ]);
    const text =
      result?.role === "toolResult"
        ? result.content.find(
            (part): part is { type: "text"; text: string } => part.type === "text",
          )?.text
        : undefined;
    expect(text).toContain("300 matches across 1 file");
  });

  it("condenses a MySQL result in the zero-extension final seam", async () => {
    const original = JSON.stringify({
      fields: ["id"],
      rows: Array.from({ length: 30 }, (_unused, id) => ({ id, padding: "x".repeat(120) })),
    });
    const mysqlTool: AgentTool = {
      name: "mysql",
      label: "MySQL",
      description: "Query a database",
      parameters: Type.Object({}),
      execute: async () => ({
        content: [{ type: "text", text: original }],
        details: { retained: true },
      }),
    };
    const harness = await createHarness({ tools: [mysqlTool] });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("mysql", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("query");

    const result = harness.session.messages.find((message) => message.role === "toolResult");
    const text =
      result?.role === "toolResult"
        ? result.content.find(
            (part): part is { type: "text"; text: string } => part.type === "text",
          )?.text
        : undefined;
    expect(text).toContain('"rowCount": 30');
    expect(text).toContain('"_elided": "10 of 30 rows elided"');
    expect(text).toContain("mysql result trimmed to first 20 of 30 rows");
    expect(text).not.toContain('"id": 29');
    expect(result?.details).toEqual({ retained: true });
  });

  it("condenses only mcp call results in the zero-extension final seam", async () => {
    const original = JSON.stringify({
      $schema: "https://example.test/schema",
      _meta: { trace: "x".repeat(500) },
      items: Array.from({ length: 12 }, (_unused, id) => ({ id, blob: "z".repeat(100) })),
    });
    const mcpTool: AgentTool = {
      name: "mcp",
      label: "MCP",
      description: "Call an MCP server",
      parameters: Type.Object({ op: Type.String() }),
      execute: async (_toolCallId, params) => ({
        content: [{ type: "text", text: original }],
        details: {
          op:
            typeof params === "object" &&
            params !== null &&
            "op" in params &&
            typeof params.op === "string"
              ? params.op
              : undefined,
        },
      }),
    };
    const harness = await createHarness({ tools: [mcpTool] });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("mcp", { op: "call" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("mcp", { op: "schema" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("mcp", { op: "list" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("mcp operations");

    const results = harness.session.messages.filter((message) => message.role === "toolResult");
    const resultText = (index: number): string | undefined => {
      const result = results[index];
      return result?.role === "toolResult"
        ? result.content.find(
            (part): part is { type: "text"; text: string } => part.type === "text",
          )?.text
        : undefined;
    };
    expect(resultText(0)).not.toContain("trace");
    expect(resultText(0)).toContain("MCP result trimmed to signal-bearing fields");
    expect(resultText(1)).toBe(original);
    expect(resultText(2)).toBe(original);
    expect(results.map((result) => result.details)).toEqual([
      { op: "call" },
      { op: "schema" },
      { op: "list" },
    ]);
  });

  it("runs the generic condenser after lossless web normalization", async () => {
    const original = Array.from(
      { length: 1_000 },
      (_unused, index) => `line ${index} ${"payload ".repeat(30)}  `,
    ).join("\n");
    const webTool: AgentTool = {
      name: "web",
      label: "Web",
      description: "Fetch web text",
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: original }], details: undefined }),
    };
    const harness = await createHarness({ tools: [webTool] });
    harnesses.push(harness);
    harness.setResponses([
      fauxAssistantMessage([fauxToolCall("web", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);

    await harness.session.prompt("fetch");

    const result = harness.session.messages.find((message) => message.role === "toolResult");
    const text =
      result?.role === "toolResult"
        ? result.content.find(
            (part): part is { type: "text"; text: string } => part.type === "text",
          )?.text
        : undefined;
    expect(text).toContain("lines elided");
    expect(text).toContain("full output:");
    expect(text).not.toContain("  \n");
    const [spillName] = readdirSync(join(harness.tempDir, "toolresult"));
    expect(readFileSync(join(harness.tempDir, "toolresult", spillName ?? ""), "utf8")).toBe(
      original,
    );
  });

  it("allows extension context handlers to modify messages before the LLM call", async () => {
    const harness = await createHarness({
      extensionFactories: [
        (api) => {
          api.on("context", async (event) => ({
            messages: event.messages.map((message) =>
              message.role === "user"
                ? {
                    ...message,
                    content: [{ type: "text", text: "rewritten" }],
                    timestamp: message.timestamp,
                  }
                : message,
            ),
          }));
        },
      ],
    });
    harnesses.push(harness);
    let providerUserText = "";
    harness.setResponses([
      (context) => {
        const user = context.messages.find((message) => message.role === "user");
        providerUserText =
          user && typeof user.content !== "string"
            ? user.content
                .filter((part): part is { type: "text"; text: string } => part.type === "text")
                .map((part) => part.text)
                .join("\n")
            : "";
        return fauxAssistantMessage("done");
      },
    ]);

    await harness.session.prompt("original");

    expect(providerUserText).toBe("rewritten");
    const storedUserMessage = harness.session.messages.find((message) => message.role === "user");
    expect(storedUserMessage?.role).toBe("user");
    expect(storedUserMessage?.role === "user" ? storedUserMessage.content : undefined).toEqual([
      { type: "text", text: "original" },
    ]);
  });

  it("allows extension input handlers to transform or handle input", async () => {
    let extensionApi: ExtensionAPI | undefined;
    const transformedHarness = await createHarness({
      extensionFactories: [
        (api) => {
          extensionApi = api;
          api.on("input", async (event) => {
            if (event.text === "ping") {
              return { action: "handled" };
            }
            return { action: "transform", text: `transformed:${event.text}` };
          });
        },
      ],
    });
    harnesses.push(transformedHarness);
    let providerUserText = "";
    transformedHarness.setResponses([
      (context) => {
        const user = context.messages.find((message) => message.role === "user");
        providerUserText =
          user && typeof user.content !== "string"
            ? user.content
                .filter((part): part is { type: "text"; text: string } => part.type === "text")
                .map((part) => part.text)
                .join("\n")
            : "";
        return fauxAssistantMessage("done");
      },
    ]);

    await transformedHarness.session.prompt("hello");
    await transformedHarness.session.prompt("ping");

    expect(providerUserText).toBe("transformed:hello");
    expect(
      transformedHarness.session.messages.filter((message) => message.role === "user"),
    ).toHaveLength(1);
    expect(extensionApi).toBeDefined();
  });

  it("cleans interactive input before extension input handlers", async () => {
    let seen = "";
    const harness = await createHarness({
      extensionFactories: [
        (api) => {
          api.on("input", (event) => {
            seen = event.text;
            return { action: "continue" };
          });
        },
      ],
    });
    harnesses.push(harness);
    const escape = String.fromCharCode(0x1b);

    await harness.session.prompt(`${escape}[31mjust${escape}[0m fix it`);

    expect(seen).toBe("fix it");
  });

  it("allows extension commands to inspect live system prompt options", async () => {
    const seenOptions: BuildSystemPromptOptions[] = [];
    const harness = await createHarness({
      extensionFactories: [
        (api) => {
          api.registerCommand("inspect-options", {
            description: "Inspect system prompt options",
            handler: async (_args, ctx) => {
              const options = ctx.getSystemPromptOptions();
              seenOptions.push(options);
              options.selectedTools?.push("mutated_tool");
            },
          });
        },
      ],
    });
    harnesses.push(harness);

    await harness.session.prompt("/inspect-options");
    await harness.session.prompt("/inspect-options");

    expect(seenOptions).toHaveLength(2);
    expect(seenOptions[0]).toBe(seenOptions[1]);
    expect(seenOptions[0]?.cwd).toBe(harness.tempDir);
    expect(seenOptions[0]?.selectedTools).toContain("read");
    expect(seenOptions[1]?.selectedTools).toContain("mutated_tool");
  });

  it("allows before_agent_start handlers to inject custom messages and modify the system prompt", async () => {
    const harness = await createHarness({
      extensionFactories: [
        (api) => {
          api.on("before_agent_start", async (event) => ({
            message: {
              customType: "before-start",
              content: "injected",
              display: true,
              details: { injected: true },
            },
            systemPrompt: `${event.systemPrompt}\n\nextra instructions`,
          }));
        },
      ],
    });
    harnesses.push(harness);
    let providerSystemPrompt = "";
    let sawInjectedUserMessage = false;
    harness.setResponses([
      (context) => {
        providerSystemPrompt = context.systemPrompt ?? "";
        sawInjectedUserMessage = context.messages.some(
          (message) =>
            message.role === "user" &&
            typeof message.content !== "string" &&
            message.content.some((part) => part.type === "text" && part.text === "injected"),
        );
        return fauxAssistantMessage("done");
      },
    ]);

    await harness.session.prompt("hello");

    expect(providerSystemPrompt).toContain("extra instructions");
    expect(sawInjectedUserMessage).toBe(true);
    expect(
      harness.session.messages.some(
        (message) => message.role === "custom" && message.customType === "before-start",
      ),
    ).toBe(true);
  });

  it("applies the package prompt policy with no extensions", async () => {
    const harness = await createHarness({ extensionFactories: [] });
    harnesses.push(harness);
    let providerSystemPrompt = "";
    harness.setResponses([
      (context) => {
        providerSystemPrompt = context.systemPrompt ?? "";
        return fauxAssistantMessage("done");
      },
    ]);

    await harness.session.prompt("hello");

    expect(providerSystemPrompt).toContain("sypi:\n- State uncertainty and tradeoffs.");
  });

  it("bindExtensions emits session_start and reload emits session_shutdown then session_start", async () => {
    const lifecycleEvents: string[] = [];
    const harness = await createHarness({
      extensionFactories: [
        (api) => {
          api.on("session_start", async (event) => {
            lifecycleEvents.push(`start:${event.reason}`);
          });
          api.on("session_shutdown", async (event) => {
            lifecycleEvents.push(`shutdown:${event.reason}`);
          });
        },
      ],
    });
    harnesses.push(harness);

    await harness.session.bindExtensions({ shutdownHandler: () => {} });
    await harness.session.reload();

    expect(lifecycleEvents).toEqual(["start:startup", "shutdown:reload", "start:reload"]);
  });
});
