import { expect, it } from "vitest";
import { BUILTIN_ICON_PACKS } from "../../../../apps/sypi/src/theme/icons/packs.ts";
import { ICON_IDS } from "../../../../apps/sypi/src/theme/tokens.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { ACTION_ICONS, actionIconId } from "../../../../apps/sypi/src/actions/action-icons.ts";
import { actionGlyph } from "../../../../apps/sypi/src/actions/icons.ts";
import { defaultCatalog, defaultMeta } from "../../../../apps/sypi/src/actions/defaults.ts";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";

it("every shipped action has a known semantic icon", () => {
  const catalog = defaultCatalog(testConfig());
  expect(catalog.actions).not.toHaveLength(0);
  for (const action of catalog.actions)
    expect(ICON_IDS, `${action.id} has no icon`).toContain(action.icon);
  expect(Object.entries(ACTION_ICONS)).not.toHaveLength(0);
  for (const [id, icon] of Object.entries(ACTION_ICONS)) expect(ICON_IDS, id).toContain(icon);
});

it("the new familiar commands exist with an icon each", () => {
  const catalog = defaultCatalog(testConfig());
  for (const [name, icon] of [
    ["logout", "signout"],
    ["copy", "copy"],
    ["permissions", "shield"],
    ["mcp", "plug"],
    ["bug", "bug"],
    ["status", "status"],
  ] as const)
    expect(catalog.bySlash(name)?.icon, name).toBe(icon);
  expect(defaultMeta(defaultConfig("/tmp").keys).length).toBeGreaterThan(0);
});

it("an unknown icon id falls back to the generic command glyph", () => {
  expect(actionIconId("no-such-icon")).toBe("command");
  expect(actionIconId(undefined)).toBe("command");
  expect(actionIconId("memory")).toBe("memory");
  const theme = buildCatalog(builtinThemes()).themes[0];
  if (theme === undefined) throw new Error("no theme");
  expect(actionGlyph(theme.icons, "no-such-icon")).toBe(theme.icons.command);
});

it("the nerd-font, ascii and emoji packs draw every semantic icon with a glyph", () => {
  for (const id of ["nerd-font", "ascii", "emoji"]) {
    const pack = BUILTIN_ICON_PACKS.find((p) => p.id === id);
    const missing = ICON_IDS.filter((icon) => (pack?.icons[icon] ?? "") === "");
    expect(missing, id).toEqual([]);
  }
});
