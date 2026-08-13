import { bindTheme, type ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";
import {
  estimateTokens,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type Usage,
} from "@synthryn/sypi-ai/compat";
import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupActiveHarnesses, createHarness } from "../../../../test/harness.ts";
import {
  createHomeBoard,
  createReviewBoard,
  type RefineHomeAction,
  type RefineReviewAction,
} from "./src/board.ts";
import {
  configuredModelLabel,
  parseModelReference,
  readRefineConfig,
  setConfiguredModel,
} from "./src/config.ts";
import { runRefineFlow } from "./src/flow.ts";
import { registerRefine } from "./src/index.ts";
import { stripRefineMarker } from "./src/marker.ts";
import {
  callRefineModel,
  extractAnchors,
  missingAnchors,
  normalizeRewrite,
  outputTokenLimit,
  REFINE_SYSTEM_PROMPT,
  sanitizePromptText,
  type CompleteRefine,
  usageSummary,
} from "./src/model.ts";
import { setModelReference } from "./src/picker.ts";

const TEST_USAGE: Usage = {
  input: 42,
  output: 18,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 60,
  cost: { input: 0.000_042, output: 0.000_18, cacheRead: 0, cacheWrite: 0, total: 0.000_222 },
};

const TEST_MODEL: Model<Api> = {
  id: "test-model",
  name: "Test Model",
  api: "test-api",
  provider: "test-provider",
  baseUrl: "https://models.invalid",
  reasoning: false,
  input: ["text"],
  cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 16_384,
  maxTokens: 4_096,
};

function assistant(
  text: string,
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: TEST_MODEL.api,
    provider: TEST_MODEL.provider,
    model: TEST_MODEL.id,
    usage: TEST_USAGE,
    stopReason,
    timestamp: 2_000,
  };
}

function pointerContext(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      pointerContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

afterEach(cleanupActiveHarnesses);

describe("explicit marker", () => {
  it("accepts one exact trailing token only", () => {
    expect(stripRefineMarker("tighten this -refine")).toBe("tighten this");
    expect(stripRefineMarker("tighten this\n-refine  ")).toBe("tighten this");
    expect(stripRefineMarker("-refine")).toBe("");
    expect(stripRefineMarker("mention -refine inside this sentence")).toBeUndefined();
    expect(stripRefineMarker("tighten this -refined")).toBeUndefined();
    expect(stripRefineMarker("tighten this-refine")).toBeUndefined();
  });
});

describe("model preference", () => {
  it("defaults to the session model and rejects malformed stored values", () => {
    expect(readRefineConfig(undefined)).toEqual({});
    expect(configuredModelLabel(undefined)).toBe("current session model");
    expect(readRefineConfig({ model: { provider: "openai", id: "gpt-test" } })).toEqual({
      model: { provider: "openai", id: "gpt-test" },
    });
    expect(readRefineConfig({ model: { provider: "openai" } })).toEqual({
      issue: "invalid refine.model; using the current session model",
    });
    expect(readRefineConfig({ model: { provider: "bad provider", id: "model" } })).toEqual({
      issue: "invalid refine.model; using the current session model",
    });
  });

  it("parses provider/model references without splitting model-owned slashes", () => {
    expect(parseModelReference("current")).toEqual({ kind: "current" });
    expect(parseModelReference("Current")).toEqual({ kind: "current" });
    expect(parseModelReference("openrouter/vendor/model-v2")).toEqual({
      kind: "model",
      selection: { provider: "openrouter", id: "vendor/model-v2" },
    });
    expect(parseModelReference("missing-separator")).toEqual({ kind: "invalid" });
  });

  it("updates only the profile-owned refine block", () => {
    let block: Readonly<Record<string, unknown>> | undefined = { another: true };
    const ctx = {
      updateScopedSettings: (
        name: string,
        update: (
          current: Readonly<Record<string, unknown>> | undefined,
        ) => Readonly<Record<string, unknown>>,
      ): Readonly<Record<string, unknown>> => {
        expect(name).toBe("refine");
        block = update(block);
        return block;
      },
    };
    setConfiguredModel(ctx, { provider: "openrouter", id: "vendor/model" });
    expect(block).toEqual({
      another: true,
      model: { provider: "openrouter", id: "vendor/model" },
    });
    setConfiguredModel(ctx, undefined);
    expect(block).toEqual({ another: true });
  });

  it("pins only a model present in the configured registry", () => {
    const notifications: string[] = [];
    let block: Readonly<Record<string, unknown>> | undefined;
    const ctx = {
      modelRegistry: {
        getAvailable: (): Model<Api>[] => [TEST_MODEL],
      },
      ui: {
        notify: (message: string): void => {
          notifications.push(message);
        },
      },
      updateScopedSettings: (
        _name: string,
        update: (
          current: Readonly<Record<string, unknown>> | undefined,
        ) => Readonly<Record<string, unknown>>,
      ): Readonly<Record<string, unknown>> => {
        block = update(block);
        return block;
      },
    } as unknown as ExtensionContext;
    setModelReference(ctx, "test-provider/test-model");
    expect(block).toEqual({ model: { provider: "test-provider", id: "test-model" } });
    setModelReference(ctx, "missing/model");
    expect(notifications.at(-1)).toContain("is not configured");
  });
});

describe("bounded rewrite call", () => {
  it("uses a compact isolated context, bounded output, and no cache retention", async () => {
    let receivedContext: Context | undefined;
    let receivedOptions: SimpleStreamOptions | undefined;
    const complete: CompleteRefine = (model, context, options): Promise<AssistantMessage> => {
      expect(model).toBe(TEST_MODEL);
      receivedContext = context;
      receivedOptions = options;
      return Promise.resolve(assistant("  Use `src/app.ts` in 2 steps.  "));
    };
    const controller = new AbortController();
    const result = await callRefineModel(
      "fix `src/app.ts` in 2 steps",
      TEST_MODEL,
      { apiKey: "test-key", headers: { "x-test": "one" }, env: { TEST_REGION: "local" } },
      controller.signal,
      { complete, now: () => 1_000 },
    );
    expect(result).toMatchObject({ status: "ok", rewrite: "Use `src/app.ts` in 2 steps." });
    expect(receivedContext).toEqual({
      systemPrompt: REFINE_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: "fix `src/app.ts` in 2 steps",
          timestamp: 1_000,
        },
      ],
    });
    expect(receivedOptions).toMatchObject({
      apiKey: "test-key",
      cacheRetention: "none",
      headers: { "x-test": "one" },
      env: { TEST_REGION: "local" },
      maxRetries: 0,
      temperature: 0,
      timeoutMs: 45_000,
    });
    expect(receivedOptions?.maxTokens).toBeGreaterThanOrEqual(192);
    expect(receivedOptions?.maxTokens).toBeLessThanOrEqual(1_024);
  });

  it("normalizes only an outer fence and reports terminal failure states", async () => {
    expect(normalizeRewrite("```markdown\nkeep this\n```")).toBe("keep this");
    expect(normalizeRewrite("prefix\n```ts\nconst x = 1\n```")).toContain("```ts");
    const failed = await callRefineModel("draft", TEST_MODEL, {}, new AbortController().signal, {
      complete: (): Promise<AssistantMessage> =>
        Promise.resolve({ ...assistant("", "error"), errorMessage: "provider refused" }),
      now: () => 1_000,
    });
    expect(failed).toEqual({ status: "error", message: "provider refused" });
  });

  it("removes terminal controls from model output before review or editor use", () => {
    expect(sanitizePromptText("safe\u001b]52;c;dGVzdA==\u0007\ntext\u0000\u202e")).toBe(
      "safe\ntext",
    );
  });

  it("caps output against both the model and extension ceilings", () => {
    expect(estimateTokens(REFINE_SYSTEM_PROMPT)).toBeLessThan(100);
    expect(outputTokenLimit("short", 80)).toBe(80);
    expect(outputTokenLimit("word ".repeat(10_000), 8_192)).toBe(1_024);
    expect(usageSummary(TEST_USAGE, false)).toBe("42 in · 18 out");
  });

  it("rejects a draft that cannot fit before opening a provider request", async () => {
    let called = false;
    const result = await callRefineModel(
      "draft",
      { ...TEST_MODEL, contextWindow: 64 },
      {},
      new AbortController().signal,
      {
        complete: (): Promise<AssistantMessage> => {
          called = true;
          return Promise.resolve(assistant("unreachable"));
        },
        now: () => 1_000,
      },
    );
    expect(result).toEqual({
      status: "error",
      message: "draft exceeds the Test Model context window; shorten it or choose another model",
    });
    expect(called).toBe(false);
  });

  it("surfaces lost high-confidence anchors", () => {
    const draft =
      'fix `src/app.ts` with "exact output" using ./fixtures/input.json and --strict in 2.4 steps';
    expect(extractAnchors(draft)).toEqual([
      "`src/app.ts`",
      '"exact output"',
      "./fixtures/input.json",
      "--strict",
      "2.4",
    ]);
    expect(
      missingAnchors(draft, 'fix `src/app.ts` with "exact output" and --strict in 2.4 steps'),
    ).toEqual(["./fixtures/input.json"]);
    expect(extractAnchors("don't change user's files")).toEqual([]);
    expect(extractAnchors("keep 'literal value' unchanged")).toEqual(["'literal value'"]);
  });
});

describe("review board", () => {
  it("keeps home choices width-safe with keyboard and pointer parity", () => {
    const harness = createHarness();
    const actions: Array<RefineHomeAction | undefined> = [];
    const board = createHomeBoard(bindTheme(harness.ctx.ui.theme), (action) =>
      actions.push(action),
    );
    const regions: RenderedRegion[] = [];
    const narrow = board.render(20, pointerContext(regions));
    expect(narrow.every((line) => visibleWidth(line) <= 20)).toBe(true);

    const model = regions.find((region) => region.id === "refine-home-1");
    if (model === undefined) throw new Error("test: model pointer region missing");
    model.handlePointer({ kind: "activate", column: model.column, row: model.row });
    board.handleInput?.("\x1b");
    expect(actions).toEqual(["model", undefined]);
  });

  it("stays within narrow terminals and exposes mouse actions", () => {
    const harness = createHarness();
    const actions: RefineReviewAction[] = [];
    const board = createReviewBoard(
      {
        original: "fix the unexpectedly long original draft without losing its details",
        rewrite: "Fix the draft while preserving its details.",
        model: "test-provider/test-model",
        usage: "42 in · 18 out",
        missing: [],
      },
      bindTheme(harness.ctx.ui.theme),
      () => undefined,
      (action) => actions.push(action),
    );
    const narrow = board.render(20);
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow.every((line) => visibleWidth(line) <= 20)).toBe(true);

    const regions: RenderedRegion[] = [];
    board.render(90, pointerContext(regions));
    const accept = regions.find((region) => region.id === "refine-review-0");
    if (accept === undefined) throw new Error("test: accept pointer region missing");
    accept.handlePointer({ kind: "activate", column: accept.column, row: accept.row });
    expect(actions).toEqual(["accept"]);
  });

  it("selects edit by default when an exact anchor disappeared", () => {
    const harness = createHarness();
    const actions: RefineReviewAction[] = [];
    const board = createReviewBoard(
      {
        original: "use ./input.json",
        rewrite: "Use the input file.",
        model: "current/test",
        usage: "1 in · 1 out",
        missing: ["./input.json"],
      },
      bindTheme(harness.ctx.ui.theme),
      () => undefined,
      (action) => actions.push(action),
    );
    board.handleInput?.("\r");
    expect(actions).toEqual(["edit"]);
  });
});

describe("extension loop", () => {
  it("registers one command, one settings route, no tool, and refines explicit input", async () => {
    const harness = createHarness();
    const drafts: string[] = [];
    await harness.load((api) =>
      registerRefine(api, {
        run: (draft): Promise<void> => {
          drafts.push(draft);
          return Promise.resolve();
        },
      }),
    );
    expect([...harness.commands.keys()]).toEqual(["refine"]);
    expect([...harness.settingsRoutes.keys()]).toEqual(["extension-refine-model"]);
    expect(harness.tools.size).toBe(0);

    await expect(
      harness.emit("input", {
        type: "input",
        text: "fix the race -refine",
        source: "interactive",
      }),
    ).resolves.toEqual([{ action: "handled" }]);
    expect(drafts).toEqual(["fix the race"]);

    await harness.commands.get("refine")?.handler("write better tests", harness.ctx);
    expect(drafts).toEqual(["fix the race", "write better tests"]);
  });

  it("ignores extension input and preserves images when refinement cannot handle them", async () => {
    const harness = createHarness();
    await harness.load(registerRefine);
    const image = { type: "image" as const, data: "AA==", mimeType: "image/png" };
    await expect(
      harness.emit("input", {
        type: "input",
        text: "describe this -refine",
        images: [image],
        source: "interactive",
      }),
    ).resolves.toEqual([{ action: "transform", text: "describe this", images: [image] }]);
    await expect(
      harness.emit("input", {
        type: "input",
        text: "nested -refine",
        source: "extension",
      }),
    ).resolves.toEqual([{ action: "continue" }]);
  });

  it("sends text unchanged when review UI is unavailable", async () => {
    const harness = createHarness();
    harness.hasUI = false;
    await harness.load(registerRefine);
    await expect(
      harness.emit("input", {
        type: "input",
        text: "safe draft -refine",
        source: "rpc",
      }),
    ).resolves.toEqual([{ action: "transform", text: "safe draft" }]);
    expect(harness.notifications.at(-1)?.message).toBe(
      "refine: review unavailable; input sent unchanged",
    );
  });

  it("refuses an empty marked draft with an actionable warning", async () => {
    const harness = createHarness();
    await harness.load(registerRefine);
    await expect(
      harness.emit("input", {
        type: "input",
        text: "-refine",
        source: "interactive",
      }),
    ).resolves.toEqual([{ action: "handled" }]);
    expect(harness.notifications.at(-1)?.message).toBe("refine: add a draft before -refine");
  });
});

interface FlowCapture {
  readonly editorValues: string[];
  readonly notifications: string[];
  readonly statuses: Array<readonly [string, string | undefined]>;
}

function flowContext(
  actions: RefineReviewAction[],
  settings?: Readonly<Record<string, unknown>>,
  available: Model<Api>[] = [TEST_MODEL],
): {
  readonly ctx: ExtensionContext;
  readonly capture: FlowCapture;
} {
  const capture: FlowCapture = { editorValues: [], notifications: [], statuses: [] };
  const ctx = {
    hasUI: true,
    mode: "rpc",
    model: TEST_MODEL,
    isIdle: (): boolean => true,
    readScopedSettings: (): Readonly<Record<string, unknown>> | undefined => settings,
    modelRegistry: {
      getApiKeyAndHeaders: (): Promise<{ readonly ok: true }> => Promise.resolve({ ok: true }),
      getAvailable: (): Model<Api>[] => available,
      isUsingOAuth: (): boolean => false,
    },
    ui: {
      setStatus: (key: string, value: string | undefined): void => {
        capture.statuses.push([key, value]);
      },
      setEditorText: (value: string): void => {
        capture.editorValues.push(value);
      },
      notify: (message: string): void => {
        capture.notifications.push(message);
      },
      select: (): Promise<string | undefined> => Promise.resolve(undefined),
      editor: (_title: string, prefill?: string): Promise<string | undefined> =>
        Promise.resolve(prefill),
      runBoard: (): Promise<{
        readonly route: "dialog";
        readonly value: RefineReviewAction;
      }> => Promise.resolve({ route: "dialog", value: actions.shift() ?? "keep" }),
    },
  } as unknown as ExtensionContext;
  return { ctx, capture };
}

describe("reviewed flow", () => {
  it("places only an accepted rewrite in the editor", async () => {
    const { ctx, capture } = flowContext(["accept"]);
    let calls = 0;
    await runRefineFlow("fix ./src/app.ts in 2 steps", ctx, {
      complete: (): Promise<AssistantMessage> => {
        calls += 1;
        return Promise.resolve(assistant("Fix ./src/app.ts in exactly 2 steps."));
      },
      now: () => 1_000,
    });
    expect(calls).toBe(1);
    expect(capture.editorValues).toEqual(["Fix ./src/app.ts in exactly 2 steps."]);
    expect(capture.notifications).toContain("refine: rewrite ready");
    expect(capture.statuses).toEqual([
      ["refine", "refine: rewriting with test-provider/test-model"],
      ["refine", undefined],
    ]);
  });

  it("uses a profile-selected configured model instead of the session model", async () => {
    const selected = { ...TEST_MODEL, provider: "selected-provider", id: "selected-model" };
    const { ctx, capture } = flowContext(
      ["accept"],
      { model: { provider: selected.provider, id: selected.id } },
      [selected],
    );
    await runRefineFlow("selected model draft", ctx, {
      complete: (model): Promise<AssistantMessage> => {
        expect(model).toBe(selected);
        return Promise.resolve(assistant("selected model rewrite"));
      },
      now: () => 1_000,
    });
    expect(capture.editorValues).toEqual(["selected model rewrite"]);
    expect(capture.statuses[0]?.[1]).toBe(
      "refine: rewriting with selected-provider/selected-model",
    );
  });

  it("restores the original after a retry followed by keep", async () => {
    const { ctx, capture } = flowContext(["retry", "keep"]);
    let calls = 0;
    await runRefineFlow("  original draft\n", ctx, {
      complete: (): Promise<AssistantMessage> => {
        calls += 1;
        return Promise.resolve(assistant(`rewrite ${calls}`));
      },
      now: () => 1_000,
    });
    expect(calls).toBe(2);
    expect(capture.editorValues).toEqual(["  original draft\n"]);
    expect(capture.notifications).toContain("refine: draft unchanged");
  });
});
