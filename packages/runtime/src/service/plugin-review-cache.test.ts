import { managedFixture } from "../../../../tests/helpers/plugin-management-fixture.ts";
import { expect, it } from "vitest";

async function median(run: () => Promise<unknown>, samples = 5): Promise<number> {
  const times: number[] = [];
  for (let index = 0; index < samples; index++) {
    const start = performance.now();
    await run();
    times.push(performance.now() - start);
  }
  return times.toSorted((a, b) => a - b)[Math.floor(samples / 2)] ?? 0;
}

it("review cost stays flat as installed packages grow", async () => {
  await managedFixture(async ({ management, replacement }) => {
    const probe = replacement("probe");
    const timings: Record<number, number> = {};
    let installed = 0;
    for (const target of [1, 10, 30]) {
      while (installed < target) {
        const artifact = replacement(`pkg${installed}`);
        const review = await management.review("user", artifact.artifactPath, artifact.sha256);
        await management.approve("user", review.reviewId);
        installed++;
      }
      await management.review("user", probe.artifactPath, probe.sha256);
      timings[target] = await median(() =>
        management.review("user", probe.artifactPath, probe.sha256),
      );
    }
    // Measured idle: ~3 ms at 1 package, ~8 ms at 30 (was ~5 and ~20+ with a 1 MB buffer per manifest).
    expect(timings[30]).toBeLessThan((timings[1] ?? 0) * 3 + 25);
  });
}, 240000);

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
