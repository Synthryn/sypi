import { fauxAssistantMessage } from "@synthryn/sypi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import type { InlineExtension, ResourceLoader } from "../../src/index.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "../utilities.ts";
import { createHarness, getMessageText, type Harness } from "./harness.ts";

const orphanProviderExtension: InlineExtension = (api) => {
  api.registerProvider("orphan-ext", {
    baseUrl: "https://orphan.test/v1",
    apiKey: "orphan-key",
    api: "openai-completions",
    models: [
      {
        id: "orphan-model",
        name: "Orphan Model",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
  });
};

/** Loader whose extension set is recomputed by reload, like the real loader. */
async function switchingResourceLoader(
  reloadFactories: () => InlineExtension[],
): Promise<ResourceLoader> {
  let current = await createTestExtensionsResult([orphanProviderExtension]);
  return {
    ...createTestResourceLoader({ extensionsResult: current }),
    getExtensions: () => current,
    reload: async () => {
      current = await createTestExtensionsResult(reloadFactories());
    },
  };
}

describe("AgentSession reload provider survival", () => {
  const harnesses: Harness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.cleanup();
    }
  });

  it("keeps a non-builtin provider registered across reload", async () => {
    const harness = await createHarness();
    harnesses.push(harness);

    harness.setResponses([fauxAssistantMessage("before reload")]);
    await harness.session.prompt("first");

    await harness.session.reload();

    // A resetApiProviders() in reload() wipes the faux (non-builtin) provider,
    // so this prompt would fail with a missing-provider error instead of
    // consuming the queued response.
    harness.setResponses([fauxAssistantMessage("after reload")]);
    await harness.session.prompt("second");

    const assistantMessages = harness.session.messages.filter(
      (message) => message.role === "assistant",
    );
    expect(assistantMessages).toHaveLength(2);
    const lastMessage = assistantMessages[1];
    if (!lastMessage || lastMessage.role !== "assistant") {
      throw new Error("expected an assistant reply after reload");
    }
    expect(getMessageText(lastMessage)).toBe("after reload");
    expect(lastMessage.stopReason).toBe("stop");
    expect(lastMessage.errorMessage).toBeUndefined();
    expect(harness.getPendingResponseCount()).toBe(0);
  });

  it("unregisters a provider whose extension did not survive reload", async () => {
    const harness = await createHarness({
      resourceLoader: await switchingResourceLoader(() => []),
    });
    harnesses.push(harness);

    expect(harness.session.modelRuntime.getModel("orphan-ext", "orphan-model")).toBeDefined();

    await harness.session.reload();

    expect(harness.session.modelRuntime.getModel("orphan-ext", "orphan-model")).toBeUndefined();
  });

  it("keeps a provider whose extension re-registers it on reload", async () => {
    const harness = await createHarness({
      resourceLoader: await switchingResourceLoader(() => [orphanProviderExtension]),
    });
    harnesses.push(harness);

    await harness.session.reload();

    expect(harness.session.modelRuntime.getModel("orphan-ext", "orphan-model")).toBeDefined();
  });
});
