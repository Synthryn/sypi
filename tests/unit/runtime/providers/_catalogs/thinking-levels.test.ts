import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dialectReasoning } from "../../../../../packages/protocol/src/model-controls.ts";
import { createModelCatalogs } from "../../../../../packages/runtime/src/providers/_catalogs/index.ts";

const URLS = {
  "models.dev": "https://models.dev/api.json",
  "pi.dev": "https://pi.dev/api/models",
  openrouter: "https://openrouter.ai/api/v1/models",
};

const directories: string[] = [];
const temporaryDirectory = () => {
  const directory = mkdtempSync(join(tmpdir(), "thinking-levels-"));
  directories.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function resolve(
  served: Record<string, unknown>,
  sources: ("provider" | "models.dev" | "pi.dev" | "openrouter")[],
  stateDirectory = temporaryDirectory(),
  offline = false,
) {
  const fetcher = (async (url: string) =>
    new Response(JSON.stringify(served[url] ?? {}))) as unknown as typeof fetch;
  const catalogs = createModelCatalogs({ stateDirectory, fetcher });
  const models = await catalogs.resolve({
    providerId: "anthropic",
    keys: undefined,
    listed: [
      {
        id: "claude-x",
        name: "X",
        contextWindow: null,
        maxOutputTokens: null,
        tools: null,
        vision: null,
        reasoning: null,
        pricing: null,
        source: "provider-list",
      },
    ],
    defaultModel: "claude-x",
    sources,
    offline,
  });
  return models.find((m) => m.id === "claude-x")?.reasoning;
}
const router = (extra: Record<string, unknown>) => ({
  data: [{ id: "anthropic/claude-x", name: "X", ...extra }],
});

describe("thinking levels the catalogs list", () => {
  it("pi.dev level keys become efforts; null levels and off are not efforts", async () => {
    const reasoning = await resolve(
      {
        [URLS["pi.dev"]]: {
          anthropic: {
            "claude-x": {
              reasoning: true,
              thinkingLevelMap: { off: "none", minimal: null, low: "lo", high: "hi" },
            },
          },
        },
      },
      ["provider", "pi.dev"],
    );
    expect(reasoning).toEqual({ efforts: ["low", "high"], thinking: ["on", "off"] });
  });

  it("an OpenRouter reasoning parameter alone offers the levels the dialect can phrase", async () => {
    const reasoning = await resolve(
      { [URLS.openrouter]: router({ supported_parameters: ["reasoning", "include_reasoning"] }) },
      ["provider", "openrouter"],
    );
    expect(reasoning?.efforts).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
    expect(dialectReasoning("messages", reasoning)?.efforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
  });

  it("another source's efforts win over the OpenRouter parameter", async () => {
    const reasoning = await resolve(
      {
        [URLS["models.dev"]]: {
          anthropic: {
            models: {
              "claude-x": {
                reasoning: true,
                reasoning_options: [{ type: "effort", values: ["low", "high"] }],
              },
            },
          },
        },
        [URLS.openrouter]: router({ supported_parameters: ["reasoning"] }),
      },
      ["provider", "models.dev", "openrouter"],
    );
    expect(reasoning?.efforts).toEqual(["low", "high"]);
  });

  it("include_reasoning alone is thinking on/off with no efforts", async () => {
    const reasoning = await resolve(
      { [URLS.openrouter]: router({ supported_parameters: ["include_reasoning"] }) },
      ["provider", "openrouter"],
    );
    expect(reasoning).toEqual({ efforts: [], thinking: ["on", "off"] });
  });

  it("a source saying the model has no reasoning controls beats the OpenRouter parameter", async () => {
    const reasoning = await resolve(
      {
        [URLS["pi.dev"]]: { anthropic: { "claude-x": { reasoning: false } } },
        [URLS.openrouter]: router({ supported_parameters: ["reasoning"] }),
      },
      ["provider", "pi.dev", "openrouter"],
    );
    expect(reasoning).toBeNull();
  });

  it("an OpenRouter reasoning record overrides its parameter list, even when it lists no controls", async () => {
    const reasoning = await resolve(
      {
        [URLS.openrouter]: router({
          reasoning: { supported_efforts: [], mandatory: true },
          supported_parameters: ["reasoning"],
        }),
      },
      ["provider", "openrouter"],
    );
    expect(reasoning).toBeNull();
  });

  it("the OpenRouter parameter hint survives the catalog cache", async () => {
    const state = temporaryDirectory();
    const served = { [URLS.openrouter]: router({ supported_parameters: ["include_reasoning"] }) };
    await resolve(served, ["provider", "openrouter"], state);
    const reasoning = await resolve({}, ["provider", "openrouter"], state, true);
    expect(reasoning).toEqual({ efforts: [], thinking: ["on", "off"] });
  });
});
