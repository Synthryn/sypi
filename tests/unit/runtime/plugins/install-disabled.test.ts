import { expect, it } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";

const enabledFor = (
  profile: { packages: { packageId: string; enabled: boolean }[] } | undefined,
  packageId: string,
) => profile?.packages.find((item) => item.packageId === packageId)?.enabled;

it("installs a package left off without ever enabling it for the profile, and enables the other by default", async () => {
  await managedFixture(
    async ({ management, profiles, replacement }) => {
      const profile = profiles.find((item) => item.profileId === "profile");
      const off = replacement("left-off");
      const on = replacement("turned-on");

      const offReview = await management.review("user", off.artifactPath, off.sha256);
      await management.approve("user", offReview.reviewId, "profile", { enable: false });
      expect(management.list().packages.map((item) => item.binding.manifest.identity.id)).toContain(
        "left-off",
      );
      expect(enabledFor(profile, "left-off")).toBeUndefined();

      const onReview = await management.review("user", on.artifactPath, on.sha256);
      await management.approve("user", onReview.reviewId, "profile");
      expect(enabledFor(profile, "turned-on")).toBe(true);
    },
    false,
    false,
    false,
    false,
    true,
  );
}, 30000);
