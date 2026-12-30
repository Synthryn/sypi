import { describe, expect, it } from "vitest";
import type { ProviderEntry } from "../../../../../apps/sypi/src/runtime/models.ts";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { freshRoot, mountOnboarding } from "./harness.tsx";

const entry = (id: string, flow: ProviderEntry["flow"], label: string): ProviderEntry => ({
  id,
  flow,
  label,
  requires: [],
  secretOptional: false,
  accounts: [],
});

/** One provider offering two ways in, as the catalogue lists a key and a subscription. */
const source = () =>
  inMemoryModels({
    models: [],
    providers: [
      entry("zai", "api-key", "Z.AI Coding Plan"),
      entry("zai", "oauth", "Z.AI Coding Plan subscription"),
      entry("openrouter", "api-key", "OpenRouter"),
    ],
  });

const open = async () => {
  const m = await mountOnboarding(
    freshRoot('[onboarding]\nsteps = "welcome,provider,done"\n'),
    source(),
  );
  await m.keys("{ArrowRight}");
  await m.settle();
  return m;
};

describe("the provider step", () => {
  it("filters as one types without a click, leaving the rows that match", async () => {
    const m = await open();
    await m.keys("openrouter");
    await m.settle();
    expect(m.frame()).toContain("OpenRouter");
    expect(m.frame()).not.toContain("Z.AI Coding Plan");
  });

  it("takes a typed key without a click once a provider's sign-in opens", async () => {
    const m = await open();
    await m.keys("openrouter");
    await m.settle();
    await m.view.user.press(m.view.getByText(/› OpenRouter/u));
    await m.settle();
    await m.view.user.press(m.view.getByText("Sign in"));
    await m.settle();
    await m.keys("sk-or-1");
    await m.settle();
    expect(m.frame()).toContain("*".repeat(7));
  });
});
