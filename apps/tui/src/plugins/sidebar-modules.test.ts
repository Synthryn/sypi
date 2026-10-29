import { expect, it } from "vitest";
import type { PluginSlotSelection } from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import { managedFixture } from "../../../../tests/helpers/plugin-management-fixture.ts";
import { changeLayoutPreference } from "../profiles/plugin-layout-preferences.ts";
import { pluginHostViewport } from "./layout-viewport.ts";

it("installed sidebar packages retain independent expansion across disable and compact composition", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profiles.splice(1);
      profile.packages.push({ origin: "fixture", packageId: "second", enabled: true });
      for (const artifact of [{ artifactPath, sha256 }, replacement("second")]) {
        const review = await management.review("user", artifact.artifactPath, artifact.sha256);
        await management.approve("user", review.reviewId, "profile");
      }
      const first = { origin: "fixture", packageId: "managed", contributionId: "sidebar" };
      const second = { ...first, packageId: "second" };
      let preferences: readonly PluginSlotSelection[] = [
        { slot: "left", contents: [first, second], collapsed: false },
      ];
      preferences = changeLayoutPreference(preferences, first, "collapse");
      expect(preferences[0]?.contents).toEqual([{ ...first, expanded: false }, second]);
      const saved = structuredClone(preferences);
      const modules = () =>
        runtime.dispatcher
          .discover("profile")
          .filter(({ descriptor }) => descriptor.kind === "layout")
          .map(({ key }) => key.packageId)
          .sort();
      expect(modules()).toEqual(["managed", "second"]);
      await management.setEnabled("fixture", "managed", "project", false);
      expect(modules()).toEqual(["second"]);
      expect(preferences).toEqual(saved);
      await management.setEnabled("fixture", "managed", "project", true);
      expect(modules()).toEqual(["managed", "second"]);
      preferences = changeLayoutPreference(preferences, first, "right");
      expect(preferences.find((slot) => slot.slot === "right")?.contents).toEqual([
        { ...first, expanded: false },
      ]);
      expect(preferences.find((slot) => slot.slot === "left")?.contents).toEqual([second]);
      preferences = changeLayoutPreference(preferences, first, "expand");
      expect(preferences.find((slot) => slot.slot === "right")?.contents).toEqual([
        { ...first, expanded: true },
      ]);
      const occupied = { left: true, right: true };
      expect(pluginHostViewport({ columns: 40, rows: 40 }, occupied)).toEqual({
        columns: 40,
        rows: 40,
      });
      expect(pluginHostViewport({ columns: 160, rows: 19 }, occupied)).toEqual({
        columns: 160,
        rows: 19,
      });
      expect(pluginHostViewport({ columns: 160, rows: 40 }, occupied)).toEqual({
        columns: 80,
        rows: 40,
      });
    },
    false,
    false,
    false,
    false,
    false,
    false,
    true,
  );
}, 15000);
