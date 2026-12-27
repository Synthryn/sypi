import { describe, expect, it } from "vitest";
import { composerFeature } from "../../../../apps/sypi/src/features/composer/index.ts";
import { focusFeature } from "../../../../apps/sypi/src/shell/focus.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { mountShell } from "./testing.tsx";

describe("focus mode", () => {
  it.each(["full", "zen"] as const)("%s mode offers the palette to the pointer", async (mode) => {
    const t = await mountShell([composerFeature], { ui: { mode } }, { columns: 100, rows: 30 });
    const label = testConfig().responsive.menuLabel;
    expect(t.view.getByRole("button", { name: label })).toBeTruthy();
    await t.stop();
  });

  it("is left with the pointer", async () => {
    const t = await mountShell([composerFeature, focusFeature], {}, { columns: 100, rows: 30 });
    await t.actions.run("focus.toggle");
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: "Leave focus mode" }));
    await t.settle();
    expect(t.app.get().focus).toBe(false);
    expect(t.view.queryByRole("button", { name: "Leave focus mode" })).toBeNull();
    await t.stop();
  });
});
