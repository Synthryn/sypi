import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

// Starts that keep failing for a few seconds (a loaded machine) must not halt the package for good.
it("a package whose restart fails several times in a row still comes back", async () => {
  await managedFixture(async ({ management, profiles, artifactPath, sha256 }) => {
    profiles.splice(1);
    const start = ProcessPluginHost.start.bind(ProcessPluginHost);
    const hosts: ProcessPluginHost[] = [];
    let refused = 0;
    const spy = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
      if (hosts.length > 0 && refused < 5) {
        refused++;
        throw new Error("spawn slow");
      }
      const host = await start(input);
      hosts.push(host);
      return host;
    });
    try {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
      const state = () => management.list().packages[0]?.state;
      expect(state()).toBe("active");
      // Crash the live host; the runtime restarts it on its own.
      await (hosts[0] as unknown as { session: { stop(): Promise<unknown> } }).session.stop();
      await eventually(() => {
        expect(refused).toBe(5);
        expect(hosts).toHaveLength(2);
        expect(state()).toBe("active");
      });
    } finally {
      spy.mockRestore();
    }
  });
}, 30_000);
