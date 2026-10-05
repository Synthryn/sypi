import { expect, it } from "vitest";
import { parseAppearanceSettingsPatch } from "./appearance-settings.ts";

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
