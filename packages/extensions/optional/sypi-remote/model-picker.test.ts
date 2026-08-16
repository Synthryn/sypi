import { describe, expect, it } from "vitest";
import {
  filterModelCatalog,
  modelCatalogMatchesActive,
  modelCatalogMatchesSession,
  modelFor,
  modelInputLabel,
  modelKey,
  normalizeModelCatalog,
} from "./web/model-picker.js";

describe("remote model picker catalog", () => {
  it("keeps DeepSeek and OpenRouter host availability distinct", () => {
    const catalog = normalizeModelCatalog({
      sessionId: "session-1",
      active: { provider: "openrouter", id: "deepseek/deepseek-chat" },
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          configured: false,
          models: [{ id: "deepseek-chat", name: "DeepSeek Chat", available: false }],
        },
        {
          id: "openrouter",
          name: "OpenRouter",
          configured: true,
          models: [
            {
              id: "deepseek/deepseek-chat",
              name: "DeepSeek Chat",
              input: ["text", "image"],
              available: true,
            },
          ],
        },
      ],
    });

    expect(catalog.active).toEqual({ provider: "openrouter", id: "deepseek/deepseek-chat" });
    expect(catalog.providers[0]).toMatchObject({
      id: "deepseek",
      configured: false,
      available: false,
      reason: "configure on host",
    });
    expect(catalog.providers[1]).toMatchObject({
      id: "openrouter",
      configured: true,
      available: true,
      reason: "available",
    });
    expect(modelFor(catalog, "openrouter", "deepseek/deepseek-chat")?.available).toBe(true);
    expect(modelInputLabel(catalog.providers[1]?.models[0]?.input ?? [])).toBe("text · image");
    expect(modelKey("openrouter", "deepseek/deepseek-chat")).toBe(
      "openrouter\u0000deepseek/deepseek-chat",
    );
  });

  it("normalizes malformed and empty host responses without exposing raw values", () => {
    expect(normalizeModelCatalog(null)).toEqual({
      sessionId: "",
      active: undefined,
      providers: [],
    });
    expect(modelCatalogMatchesSession(normalizeModelCatalog({ sessionId: "" }), "session-2")).toBe(
      false,
    );
    expect(
      modelCatalogMatchesSession(normalizeModelCatalog({ sessionId: "session-2" }), "session-2"),
    ).toBe(true);
    expect(
      modelCatalogMatchesSession(normalizeModelCatalog({ sessionId: "session-old" }), "session-2"),
    ).toBe(false);
    expect(
      normalizeModelCatalog({
        sessionId: "session-2",
        active: { provider: "", id: "secret" },
        providers: [
          null,
          { id: "", name: "hidden", models: [{ id: "bad" }] },
          { id: "radius", configured: true, models: [{ id: "r1", available: false }] },
        ],
      }),
    ).toEqual({
      sessionId: "session-2",
      active: undefined,
      providers: [
        {
          id: "radius",
          name: "radius",
          configured: true,
          available: false,
          reason: "unavailable on host",
          models: [{ id: "r1", name: "r1", input: [], available: false, provider: "radius" }],
        },
      ],
    });
  });

  it("detects an active model changed by the host without trusting malformed refs", () => {
    const catalog = normalizeModelCatalog({
      sessionId: "session-4",
      active: { provider: "openrouter", id: "deepseek/deepseek-chat" },
      providers: [],
    });

    expect(
      modelCatalogMatchesActive(catalog, {
        provider: "openrouter",
        id: "deepseek/deepseek-chat",
      }),
    ).toBe(true);
    expect(
      modelCatalogMatchesActive(catalog, {
        provider: "deepseek",
        id: "deepseek-chat",
      }),
    ).toBe(false);
    expect(modelCatalogMatchesActive(catalog, undefined)).toBe(false);

    const empty = normalizeModelCatalog({ sessionId: "session-4" });
    expect(modelCatalogMatchesActive(empty, undefined)).toBe(true);
    expect(modelCatalogMatchesActive(empty, { provider: "", id: "secret" })).toBe(true);
  });

  it("filters many models by provider or model text while keeping list work bounded", () => {
    const providers = Array.from({ length: 300 }, (_providerValue, providerIndex) => ({
      id: `provider-${providerIndex}`,
      name: `Provider ${providerIndex}`,
      configured: true,
      models: Array.from({ length: 20 }, (_modelValue, modelIndex) => ({
        id: `model-${providerIndex}-${modelIndex}`,
        name: `Model ${providerIndex} ${modelIndex}`,
        available: true,
      })),
    }));
    const catalog = normalizeModelCatalog({ sessionId: "session-3", providers });
    expect(catalog.providers).toHaveLength(256);
    expect(catalog.providers[255]?.models).toHaveLength(20);
    expect(filterModelCatalog(catalog, "provider 42 ").map((provider) => provider.id)).toEqual([
      "provider-42",
    ]);
    expect(filterModelCatalog(catalog, "model-255-19")).toEqual([
      expect.objectContaining({
        id: "provider-255",
        models: [expect.objectContaining({ id: "model-255-19" })],
      }),
    ]);
  });
});
