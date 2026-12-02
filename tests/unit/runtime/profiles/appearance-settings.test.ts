import { expect, it } from "vitest";
import {
  parseAppearanceSettingsPatch,
  validateSidebarLayout,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";

it("private sidebar patches reject unsupported or ambiguous layouts before mutation", () => {
  const module = {
    key: "core.runtime-context",
    visible: false,
    side: "right",
    position: 31,
    expanded: false,
  };
  expect(
    parseAppearanceSettingsPatch({
      profileId: "layout",
      updates: { sidebar: { version: 1, modules: [module] } },
    }),
  ).toMatchObject({ updates: { sidebar: { modules: [module] } } });
  expect(parseAppearanceSettingsPatch({ profileId: "layout", clear: ["sidebar"] })).toEqual({
    profileId: "layout",
    clear: ["sidebar"],
  });
  // test-lint-allow vacuous-universal: iterates a fixed literal list of invalid sidebars.
  for (const sidebar of [
    { version: 2, modules: [] },
    { version: 1, modules: [module, module] },
    { version: 1, modules: [{ ...module, key: "unknown" }] },
    ...[-1, 32, 0.5, Infinity, NaN].map((position) => ({
      version: 1,
      modules: [{ ...module, position }],
    })),
    { version: 1, modules: [{ ...module, visible: "false" }] },
    { version: 1, modules: [{ ...module, extra: true }] },
    { version: 1 },
  ])
    expect(
      parseAppearanceSettingsPatch({ profileId: "layout", updates: { sidebar } }),
    ).toBeUndefined();
  expect(validateSidebarLayout({ version: 2, modules: [] })).toEqual({
    status: "invalid",
    reason: "unsupported-sidebar-version",
  });
  expect(validateSidebarLayout(undefined)).toEqual({ status: "absent" });
});

it("accepts supported appearance values and rejects unowned controls", () => {
  expect(
    parseAppearanceSettingsPatch({
      profileId: "private-profile",
      updates: {
        colors: { canvas: "#12aBef", border: "#010203" },
        contrast: "high",
        spacing: "compact",
        textDisplay: "ascii",
      },
      clear: ["colors.muted"],
    }),
  ).toEqual({
    profileId: "private-profile",
    updates: {
      colors: { canvas: "#12aBef", border: "#010203" },
      contrast: "high",
      spacing: "compact",
      textDisplay: "ascii",
    },
    clear: ["colors.muted"],
  });

  for (const invalid of [
    {
      profileId: "private-profile",
      updates: { colors: { canvas: "red" }, contrast: "high" },
    },
    { profileId: "private-profile", updates: { spacing: "roomy" } },
    {
      profileId: "private-profile",
      updates: { textDisplay: "ascii" },
      clear: ["textDisplay"],
    },
    {
      profileId: "private-profile",
      updates: { textDisplay: "ascii" },
      permissionRequests: { shell: true },
    },
  ]) {
    expect(parseAppearanceSettingsPatch(invalid)).toBeUndefined();
  }
});

it("validates independent rail preferences and approval module contents at the private patch boundary", () => {
  const rails = { left: { width: 32, collapsed: true }, right: { width: 24, collapsed: false } };
  const sidebar = {
    version: 1,
    rails,
    modules: [{ key: "core.approvals", visible: true, side: "right", position: 1, expanded: true }],
  };
  expect(parseAppearanceSettingsPatch({ profileId: "layout", updates: { sidebar } })).toEqual({
    profileId: "layout",
    updates: { sidebar },
  });
  // test-lint-allow vacuous-universal: iterates a fixed literal list of invalid rails.
  for (const invalid of [
    { left: rails.left },
    { ...rails, extra: rails.left },
    ...[-10, 15, 41, 1000.5, 20.5].map((width) => ({
      ...rails,
      left: { width, collapsed: false },
    })),
    { ...rails, left: { width: NaN, collapsed: true } },
    { ...rails, left: { width: Infinity, collapsed: true } },
    { ...rails, left: { width: "32", collapsed: true } },
    { ...rails, left: { width: 32, collapsed: "true" } },
    { ...rails, left: { ...rails.left, extra: true } },
  ]) {
    expect(
      parseAppearanceSettingsPatch({
        profileId: "layout",
        updates: { sidebar: { ...sidebar, rails: invalid } },
      }),
    ).toBeUndefined();
  }
  for (const width of [16, 40]) {
    expect(
      validateSidebarLayout({
        ...sidebar,
        rails: { left: { width, collapsed: false }, right: { width, collapsed: true } },
      }).status,
    ).toBe("valid");
  }
});

it("module expansion private patches accept booleans only", () => {
  for (const expanded of [false, true, "false", 0, null]) {
    const hostLayout = [
      {
        slot: "left",
        collapsed: false,
        contents: [{ origin: "fixture", packageId: "panels", contributionId: "sidebar", expanded }],
      },
    ];
    const parsed = parseAppearanceSettingsPatch({ profileId: "layout", updates: { hostLayout } });
    expect(parsed).toEqual(
      typeof expanded === "boolean" ? { profileId: "layout", updates: { hostLayout } } : undefined,
    );
  }
});
