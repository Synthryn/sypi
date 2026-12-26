import { describe, expect, it } from "vitest";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { TOUR_RUN } from "../../../../../apps/sypi/src/features/tour/model.ts";
import { freshRoot, mountOnboarding, type Mounted } from "./harness.tsx";

const STEPS = '[onboarding]\nsteps = "welcome,keys,done"\n';

const signedIn = (accounts: number) =>
  inMemoryModels({
    models: [],
    providers: [
      {
        id: "openrouter",
        flow: "api-key",
        label: "OpenRouter",
        requires: [],
        secretOptional: false,
        accounts: Array.from({ length: accounts }, () => ({
          credentialId: "c1",
          accountId: "work",
          model: "m1",
          billing: "API billing" as const,
        })),
      },
    ],
  });

const toLast = async (m: Mounted): Promise<string> => {
  for (const _ of [1, 2]) {
    await m.keys("{ArrowRight}");
    await m.settle();
  }
  return m.frame();
};

describe("the last step of setup", () => {
  it("is titled by whether a provider is connected", async () => {
    const ready = await toLast(await mountOnboarding(freshRoot(STEPS), signedIn(1)));
    expect(ready).toContain("You are all set");
    const waiting = await toLast(await mountOnboarding(freshRoot(STEPS), signedIn(0)));
    expect(waiting).toContain("Connect a provider to start");
  });

  it("marks a skipped step in the rail instead of ticking it", async () => {
    const m = await mountOnboarding(freshRoot(STEPS), signedIn(0));
    await m.keys("{ArrowRight}");
    await m.settle();
    await m.keys("s");
    await m.settle();
    expect(m.view.queryByRole("button", { name: /Go to step 2: .*\(skipped\)/u })).not.toBeNull();
    expect(m.view.queryByRole("button", { name: "Go to step 1: Welcome" })).not.toBeNull();
    // Going back and taking the step after all removes the mark.
    await m.keys("{ArrowLeft}");
    await m.settle();
    await m.keys("{ArrowRight}");
    await m.settle();
    expect(m.view.queryByRole("button", { name: /^Go to step 2: [^(]*$/u })).not.toBeNull();
  });

  it.each([["t"], ["the button"]])("starts the tour from %s and closes setup", async (by) => {
    const m = await mountOnboarding(freshRoot(STEPS), signedIn(0));
    let toured = 0;
    m.actions.register({ id: TOUR_RUN, title: "Tour", run: () => void (toured += 1) });
    expect(await toLast(m)).toContain("Take the tour");
    if (by === "t") await m.keys("t");
    else await m.view.user.press(m.view.getByText(/Take the tour/u));
    await m.settle();
    expect(toured).toBe(1);
    expect(m.frame()).toContain("TRANSCRIPT");
  });
});
