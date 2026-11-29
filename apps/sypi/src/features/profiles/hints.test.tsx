import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../config/definitions.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

async function openPage(m: Awaited<ReturnType<typeof mountProfiles>>): Promise<void> {
  await m.actions.run("profile.pick");
  await m.settle();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await m.settle();
}

describe("profile editor key hints", () => {
  it("keeps the key hints on one row and leaves the least important out, Esc stays", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 60 });
    await openPage(m);
    expect(m.frame().replaceAll(/\s+/gu, " ")).toContain("Esc close");
    expect(m.frame().replaceAll(/\s+/gu, " ")).not.toContain("v client settings");
  });

  it("wraps the key hints onto more rows when the one-row setting is off", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 60 });
    await openPage(m);
    m.settings.set(SETTINGS.get("layout.hintsOneRow") as never, false);
    await m.settle();
    expect(m.frame().replaceAll(/\s+/gu, " ")).toContain("v client settings \u00b7 Esc close");
  });
});
