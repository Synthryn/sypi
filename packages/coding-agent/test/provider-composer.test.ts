import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider } from "@synthryn/sypi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { ModelConfig } from "../src/core/model-config.ts";
import { composeModelProvider, type ProviderConfigInput } from "../src/core/provider-composer.ts";

const PROVIDER_ID = "verbosity-test";
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function baseProvider(modelIds: readonly string[]) {
  const faux = fauxProvider({
    provider: PROVIDER_ID,
    api: "openai-completions",
    models: modelIds.map((id) => ({ id, name: id, reasoning: false })),
  });
  for (const model of faux.models) model.textVerbosity = "low";
  return faux.provider;
}

async function modelConfig(provider: Record<string, unknown> | undefined): Promise<ModelConfig> {
  if (provider === undefined) return ModelConfig.load(undefined);
  const dir = mkdtempSync(join(tmpdir(), "sypi-provider-composer-"));
  tempDirs.push(dir);
  const path = join(dir, "models.json");
  writeFileSync(path, JSON.stringify({ providers: { [PROVIDER_ID]: provider } }));
  const config = await ModelConfig.load(path);
  if (config.getError()) throw new Error(config.getError());
  return config;
}

function extensionModel(
  id: string,
  textVerbosity?: "low" | "medium" | "high",
): NonNullable<ProviderConfigInput["models"]>[number] {
  return {
    id,
    name: id,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096,
    ...(textVerbosity === undefined ? {} : { textVerbosity }),
  };
}

describe("provider composer textVerbosity", () => {
  it("applies provider, model, and override precedence without erasing inherited values", async () => {
    const config = await modelConfig({
      textVerbosity: "medium",
      models: [
        { id: "model-value", textVerbosity: "high" },
        { id: "preserved-value", textVerbosity: "high" },
      ],
      modelOverrides: {
        "override-value": { textVerbosity: "low" },
        "preserved-value": { name: "renamed" },
      },
    });
    const provider = composeModelProvider(
      PROVIDER_ID,
      baseProvider(["provider-value", "model-value", "override-value", "preserved-value"]),
      config,
      undefined,
    );
    const byId = new Map(provider.getModels().map((model) => [model.id, model]));

    expect(byId.get("provider-value")?.textVerbosity).toBe("medium");
    expect(byId.get("model-value")?.textVerbosity).toBe("high");
    expect(byId.get("override-value")?.textVerbosity).toBe("low");
    expect(byId.get("preserved-value")).toMatchObject({
      name: "renamed",
      textVerbosity: "high",
    });
  });

  it("lets extension values win before the final models.json override", async () => {
    const config = await modelConfig({
      textVerbosity: "low",
      modelOverrides: { overridden: { textVerbosity: "low" } },
    });
    const providerValues = composeModelProvider(
      PROVIDER_ID,
      baseProvider(["extension-provider", "overridden"]),
      config,
      { textVerbosity: "medium" },
    );
    const providerById = new Map(providerValues.getModels().map((model) => [model.id, model]));
    expect(providerById.get("extension-provider")?.textVerbosity).toBe("medium");
    expect(providerById.get("overridden")?.textVerbosity).toBe("low");

    const modelValue = composeModelProvider(
      PROVIDER_ID,
      baseProvider(["extension-model"]),
      await modelConfig({ textVerbosity: "low" }),
      { textVerbosity: "medium", models: [extensionModel("extension-model", "high")] },
    );
    expect(modelValue.getModels()[0]?.textVerbosity).toBe("high");
  });

  it("publishes refreshed extension models and preserves extension provider defaults", async () => {
    const provider = composeModelProvider(
      PROVIDER_ID,
      baseProvider(["refreshable"]),
      await modelConfig(undefined),
      {
        textVerbosity: "medium",
        models: [extensionModel("refreshable", "high")],
        refreshModels: async () => [extensionModel("refreshable")],
      },
    );
    expect(provider.getModels()[0]?.textVerbosity).toBe("high");
    if (!provider.refreshModels) throw new Error("expected refreshModels to be composed");

    await provider.refreshModels({
      allowNetwork: true,
      store: {
        read: async () => undefined,
        write: async () => {},
        delete: async () => {},
      },
    });

    expect(provider.getModels()[0]?.textVerbosity).toBe("medium");
  });
});
