import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { modelsFeature } from "../../../../apps/sypi/src/features/models/index.tsx";
import { profilesFeature } from "../../../../apps/sypi/src/features/profiles/index.tsx";
import { seededSource } from "../features/models/harness.tsx";
import { testAdmin } from "../features/profiles/harness.tsx";
import { mountShell } from "./testing.tsx";

const done = { ok: true } as const;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** The shell with the real profile and model pickers behind the header's chips. */
async function mountChips() {
  const root = mkdtempSync(join(tmpdir(), "sypi-header-chips-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  const settings = new Settings({ registry: SETTINGS, home, pollMs: 30, debounceMs: 10 });
  const m = await mountShell([
    profilesFeature({ settings, home, admin: testAdmin() }),
    modelsFeature({
      source: seededSource(),
      bindRole: () => done,
      saveRecent: () => undefined,
      savePresets: () => done,
      setTier: () => done,
      setModelTier: () => done,
      setContextWindow: () => done,
      setSources: () => done,
      dismissCatalogHint: () => done,
    }),
  ]);
  m.app.set((state) => ({
    ...state,
    runtime: { profile: "Default", workspace: "/work", model: "Groq Large" },
  }));
  await m.settle();
  cleanups.push(async () => {
    await m.stop();
    settings.close();
    rmSync(root, { recursive: true, force: true });
  });
  return m;
}

describe("the header's chips", () => {
  it("open the profile editor and the model picker when pressed", async () => {
    const m = await mountChips();
    expect(m.view.frame()).not.toContain("Be brief.");
    await m.view.user.press(m.view.getByText("Default"));
    await m.settle();
    expect(m.view.frame()).toContain("Be brief.");
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).not.toContain("Choose model");
    await m.view.user.press(m.view.getByText("Groq Large"));
    await m.settle();
    expect(m.view.frame()).toContain("Choose model");
  });
});
