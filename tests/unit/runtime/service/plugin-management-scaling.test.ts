import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { expect, it, vi } from "vitest";

// Each approval re-checks every installed package. Copying the selected generation or reparsing
// the receipts file per package made installing the 64th plugin cost about a second of CPU.
it("an approval copies the selected generation and parses receipts a fixed number of times", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, profiles, replacement }) => {
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profiles.splice(1);
      const copies = vi.spyOn(runtime.generations, "current");
      const parse = vi.spyOn(JSON, "parse");
      const counts: { copies: number; parses: number }[] = [];
      try {
        for (const packageId of ["managed", ...Array.from({ length: 7 }, (_, i) => `fill${i}`)]) {
          if (packageId !== "managed")
            profile.packages.push({ origin: "fixture", packageId, enabled: true });
          const artifact =
            packageId === "managed" ? { artifactPath, sha256 } : replacement(packageId);
          const review = await management.review("user", artifact.artifactPath, artifact.sha256);
          copies.mockClear();
          parse.mockClear();
          await management.approve("user", review.reviewId, profile.profileId);
          counts.push({
            copies: copies.mock.calls.length,
            parses: parse.mock.calls.filter(
              ([text]) => typeof text === "string" && text.includes('"transactions"'),
            ).length,
          });
        }
      } finally {
        parse.mockRestore();
        copies.mockRestore();
      }
      // The management service and the runtime each hold a receipt store, so each sees the
      // other's writes as outside changes: a fixed few parses, never one per installed package.
      expect(counts[0]?.parses).toBeLessThanOrEqual(3);
      expect(counts).toEqual(Array.from({ length: 8 }, () => counts[0]));
    },
  );
}, 60000);
