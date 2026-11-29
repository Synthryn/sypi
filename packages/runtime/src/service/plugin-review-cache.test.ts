import { managedFixture } from "../../../../tests/helpers/plugin-management-fixture.ts";
import { expect, it } from "vitest";

it("install, update and removal each show up in the next review, never a stale manifest", async () => {
  await managedFixture(async ({ management, replacement }) => {
    const probe = replacement("probe");
    const versions = async () => {
      const review = await management.review("user", probe.artifactPath, probe.sha256);
      const declared =
        review.impact.status === "inspection-only" ? review.impact.declared : undefined;
      return Object.fromEntries(
        (declared?.manifests ?? []).map(({ identity }) => [identity.id, identity.version]),
      );
    };
    const install = async (artifact: { artifactPath: string; sha256: string }) => {
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      await management.approve("user", review.reviewId);
    };
    expect(await versions()).toEqual({ probe: "0.1.1" });
    await install(replacement("alpha"));
    expect(await versions()).toEqual({ alpha: "0.1.1", probe: "0.1.1" });
    await install(replacement("alpha", undefined, "0.2.0"));
    expect(await versions()).toEqual({ alpha: "0.2.0", probe: "0.1.1" });
    await management.remove("fixture", "alpha", "cancel", true);
    expect(await versions()).toEqual({ probe: "0.1.1" });
  });
}, 60000);
