import { createProvider } from "@synthryn/sypi-ai";
import { describe, expect, it, vi } from "vitest";
import { withRemoteCatalog } from "../src/core/remote-catalog-provider.ts";

function provider() {
  return createProvider({
    id: "test-provider",
    auth: { apiKey: { name: "Test", resolve: async () => ({ auth: {} }) } },
    models: [
      {
        id: "static",
        name: "static",
        api: "openai-completions",
        provider: "test-provider",
        baseUrl: "https://example.test/v1",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1_000,
        maxTokens: 100,
      },
    ],
    api: {
      stream: () => {
        throw new Error("not used");
      },
      streamSimple: () => {
        throw new Error("not used");
      },
    },
  });
}

describe("remote catalog provider", () => {
  it("preserves the bundled provider without network authority", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const bundled = provider();
    const constrained = withRemoteCatalog(bundled);

    expect(constrained).toBe(bundled);
    expect(constrained.getModels()).toEqual(bundled.getModels());
    expect(constrained.refreshModels).toBe(bundled.refreshModels);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
