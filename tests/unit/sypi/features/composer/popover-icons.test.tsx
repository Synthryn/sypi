import { expect, it } from "vitest";
import { defaultCatalog } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { applyIconPack } from "../../../../../apps/sypi/src/theme/icons/apply.ts";
import { BUILTIN_ICON_PACKS } from "../../../../../apps/sypi/src/theme/icons/packs.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { mount } from "./harness.tsx";
import { slashCandidates } from "../../../../../apps/sypi/src/features/composer/providers.ts";

it("a slash row has no icon: the name and the other names, then the description at the right", async () => {
  const { view } = await mount();
  try {
    await view.user.keyboard("/exi");
    const row = view
      .frame()
      .split("\n")
      .find((line) => line.includes("/exit"));
    expect(row).toMatch(/│[\s▐]*\/exit\s+\/quit \/q\s+Quit SyPi[\s▌]*│/u);
  } finally {
    await view.unmount();
  }
});

it("the icon the row names is drawn from the active pack", () => {
  const catalog = buildCatalog(builtinThemes());
  const theme = catalog.themes[0];
  if (theme === undefined) throw new Error("no theme");
  const { config } = applyIconPack(
    theme,
    testConfig({ appearance: { icons: "ascii" } }),
    BUILTIN_ICON_PACKS,
  );
  const [row] = slashCandidates(defaultCatalog(config).actions, "exi", config.composer);
  expect(row?.icon).toBe("exit");
  expect(config.icons[row?.icon ?? ""]).toBe("<");
});

it("the new familiar commands complete", async () => {
  const { view } = await mount();
  try {
    await view.user.keyboard("/log");
    expect(view.frame()).toContain("/logout");
  } finally {
    await view.unmount();
  }
});
