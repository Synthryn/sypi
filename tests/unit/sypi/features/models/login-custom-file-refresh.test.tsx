import { describe, expect, it } from "vitest";
import type { ModelsSource, ProviderEntry } from "../../../../../apps/sypi/src/runtime/models.ts";
import { mountModels, provider, seededSource } from "./harness.tsx";

const FILE = { enabled: true, path: "/home/me/providers.json", loaded: ["lab"], problems: [] };

/** A source whose provider list changes when the providers file is reloaded. */
function reloading() {
  const base = seededSource();
  let swapped = false;
  const source: ModelsSource = {
    ...base,
    providers: async () => {
      const listing = await base.providers();
      if (!listing.ok) return listing;
      const providers: readonly ProviderEntry[] = swapped
        ? [
            ...listing.providers.filter((entry) => entry.id !== "groq"),
            provider("newlab", "Newlab", "api-key"),
          ]
        : listing.providers;
      return { ...listing, providers, customFile: FILE };
    },
    customFile: async () => {
      swapped = true;
      return { ok: true, state: FILE };
    },
  };
  return source;
}

describe("provider list after reloading the providers file", () => {
  it("shows a provider the file added and drops the sign-out row of one it removed", async () => {
    const m = await mountModels(reloading(), {}, { rows: 60 });
    await m.actions.run("provider.login");
    await m.settle();
    expect(m.frame()).toContain("Sign out of Groq (default)");
    expect(m.frame()).not.toContain("Newlab");
    await m.keys("Reload the{Enter}");
    await m.keys("{Backspace}".repeat(10));
    expect(m.frame()).toContain("Newlab");
    expect(m.frame()).not.toContain("Sign out of Groq (default)");
  });
});
