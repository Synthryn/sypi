import { describe, expect, it } from "vitest";
import { mountModels, provider, seededSource } from "./harness.tsx";

const NOTE = "This note runs long enough to wrap onto several rows of a phone-width sheet.";

describe("the sign-in form on a phone-width window", () => {
  it("keeps the save button in view however many notes the provider has", async () => {
    const source = seededSource();
    Object.assign(source, {
      providers: async () => ({
        ok: true,
        storageWarning: undefined,
        providers: [provider("noted", "Noted", "api-key", [], { notes: Array(8).fill(NOTE) })],
      }),
    });
    const m = await mountModels(source, {}, { columns: 45, rows: 60 });
    await m.actions.run("provider.login");
    await m.settle();
    await m.keys("Noted{Enter}");
    expect(m.frame()).toContain("Save key");
  });
});
