import { describe, expect, it } from "vitest";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import type { ModelEntry } from "../../../../../apps/sypi/src/runtime/models.ts";
import { freshRoot, mountOnboarding } from "./harness.tsx";

const model = (id: string, name: string, contextWindow: number): ModelEntry => ({
  key: `credential-demo/${id}`,
  credentialId: "credential-demo",
  provider: "demo",
  providerLabel: "Demo provider",
  billing: "API billing",
  model: id,
  name,
  contextWindow,
  maxOutputTokens: null,
  tools: true,
  vision: null,
  efforts: [],
  thinking: [],
  pricing: null,
});

const source = () =>
  inMemoryModels({
    providers: [
      {
        id: "demo",
        flow: "api-key",
        label: "Demo provider",
        requires: [],
        secretOptional: false,
        accounts: [
          {
            credentialId: "credential-demo",
            accountId: "demo",
            model: "big",
            billing: "API billing",
          },
        ],
      },
    ],
    models: [model("big", "Big", 400_000), model("small", "Small", 200_000)],
  });

describe("minimal onboarding", () => {
  it("asks provider, model, then start, and saves the chosen model as default", async () => {
    const models = source();
    const m = await mountOnboarding(freshRoot('[ui]\nmode = "minimal"\n'), models);
    await m.settle();
    expect(m.frame()).toContain("Which provider do you use?");
    expect(m.frame()).toContain("Demo provider");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Which model should answer by default?");
    expect(m.frame()).toContain("400k context");
    await m.keys("{ArrowDown}{Enter}");
    expect(m.frame()).toContain("Press enter to start");
    expect(models.selected.map((s) => [s.entry.model, s.asDefault])).toEqual([["small", true]]);
  });
});
