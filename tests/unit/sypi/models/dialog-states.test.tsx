import { describe, expect, it } from "vitest";
import type { ModelListing, ModelsSource } from "../../../../apps/sypi/src/runtime/models.ts";
import { mountModels, seededSource } from "../features/models/harness.tsx";

function cardBounds(frame: string): { readonly top: number; readonly bottom: number } {
  const lines = frame.split("\n");
  return {
    // The sheet's border is the outermost one: the search field's sits inside it.
    top: lines.findIndex((line) => line.includes("╭")),
    bottom: lines.findLastIndex((line) => line.includes("╰")),
  };
}

describe("Model Dialog loading, error and fixed size", () => {
  it("shows Loading + Skeleton while pending, then keeps exact modal size when loaded and filtered", async () => {
    const base = seededSource();
    let resolveModels!: (value: ModelListing) => void;
    const pendingModels = new Promise<ModelListing>((resolve) => {
      resolveModels = resolve;
    });
    const source: ModelsSource = {
      ...base,
      models: () => pendingModels,
    };

    const m = await mountModels(
      source,
      { models: { catalogHintDismissed: true } },
      { columns: 120, rows: 31 },
    );
    const opening = m.actions.run("model.pick");
    await m.settle();

    const loadingFrame = m.frame();
    expect(loadingFrame).toContain("Loading models");
    // Skeleton renders placeholder block rows while models are loading.
    expect(loadingFrame).toContain("\u2591");
    const loadingBounds = cardBounds(loadingFrame);
    expect(loadingBounds.top).toBeGreaterThan(0);

    resolveModels(await base.models());
    await opening;
    await m.settle();

    const loadedFrame = m.frame();
    expect(loadedFrame).toContain("Groq Large");
    expect(loadedFrame).toContain("Alpha One");
    expect(cardBounds(loadedFrame)).toEqual(loadingBounds);

    await m.keys("alpha");
    const alphaFrame = m.frame();
    expect(alphaFrame).toContain("Alpha One");
    expect(alphaFrame).not.toContain("Groq Large");
    expect(alphaFrame).not.toContain("Groq Small");
    expect(cardBounds(alphaFrame)).toEqual(loadingBounds);

    await m.keys("{Control>}u{/Control}");
    const restoredFrame = m.frame();
    expect(restoredFrame).toContain("Groq Large");
    expect(restoredFrame).toContain("Alpha One");
    expect(cardBounds(restoredFrame)).toEqual(loadingBounds);
  });

  it("shows ErrorState with a working Retry button when listing models fails", async () => {
    const base = seededSource();
    let fail = true;
    const source: ModelsSource = {
      ...base,
      models: async () =>
        fail ? { ok: false, reason: "provider registry unavailable" } : base.models(),
    };

    const m = await mountModels(
      source,
      { models: { catalogHintDismissed: true } },
      { columns: 120, rows: 31 },
    );
    await m.actions.run("model.pick");
    await m.settle();

    const errorBounds = cardBounds(m.frame());
    expect(m.frame()).toContain("provider registry unavailable");
    expect(m.view.getByRole("button", { name: "Retry" })).toBeTruthy();

    fail = false;
    await m.view.user.press(m.view.getByRole("button", { name: "Retry" }));
    await m.settle();

    expect(m.frame()).toContain("Groq Large");
    expect(m.frame()).toContain("Alpha One");
    expect(cardBounds(m.frame())).toEqual(errorBounds);
  });
});
