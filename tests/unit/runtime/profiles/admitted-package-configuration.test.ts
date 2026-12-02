import { expect, it } from "vitest";
import { admittedPackageConfiguration } from "../../../../packages/runtime/src/profiles/plugin-packages.ts";

const profile = {
  profileId: "p",
  sections: {
    pluginConfiguration: {
      values: {
        hostSettings: [
          { origin: "local:a", packageId: "a", value: { mine: 1 } },
          { origin: "local:b", packageId: "b", value: { other: 2 } },
        ],
      },
    },
  },
};

it("reads only the asking package's settings from a whole admission snapshot or a bare profile", () => {
  const snapshot = { profile, revisions: [] };
  expect(admittedPackageConfiguration(snapshot, "p", "local:a", "a")).toEqual({ mine: 1 });
  expect(admittedPackageConfiguration(profile, "p", "local:b", "b")).toEqual({ other: 2 });
  expect(admittedPackageConfiguration(snapshot, "p", "local:c", "c")).toBeNull();
  expect(() => admittedPackageConfiguration(snapshot, "other", "local:a", "a")).toThrow(
    "invalid admitted plugin settings",
  );
});
