import { describe, expect, it } from "vitest";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { mountModels, provider } from "./harness.tsx";

describe("subscription sign-in", () => {
  it("signs in to a subscription with no model list, saying the model comes after", async () => {
    const source = inMemoryModels({
      models: [],
      providers: [
        provider("anthropic", "Anthropic subscription", "oauth", [], { modelAfterSignIn: true }),
      ],
    });
    const m = await mountModels(source, {}, { rows: 60 });
    await m.actions.run("provider.login");
    await m.settle();
    await m.keys("Anthropic{Enter}");
    expect(m.frame()).toContain(
      "You choose a model after sign-in; Anthropic subscription's default until then.",
    );
    expect(m.view.queryByRole("button", { name: /^Model/u })).toBeNull();
    await m.press(/Start sign-in/u);
    await m.view.user.press(m.view.getByRole("textbox", { name: /Code or final address/u }));
    await m.settle();
    await m.keys("the-code");
    await m.press(/Finish sign-in/u);
    expect(m.frame()).toContain("Signed in to Anthropic subscription.");
    const listed = await source.providers();
    expect(
      listed.ok && listed.providers.find((p) => p.id === "anthropic")?.accounts[0],
    ).toMatchObject({ model: "" });
  });
});
