import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { expect, it, vi } from "vitest";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

const crash = (host: ProcessPluginHost) =>
  (host as unknown as { session: { stop(): Promise<unknown> } }).session.stop();

it("a host that dies while its restart is publishing is still restarted or reported", async () => {
  await managedFixture(async ({ management, artifactPath, sha256 }) => {
    const hosts: ProcessPluginHost[] = [];
    const real = ProcessPluginHost.start.bind(ProcessPluginHost);
    const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (...args) => {
      const host = await real(...args);
      hosts.push(host);
      return host;
    });
    try {
      await management.approve(
        "user",
        (await management.review("user", artifactPath, sha256)).reviewId,
      );
      // Kill every replacement the moment it exists: the second crash lands while the first
      // recovery is still running, and the third after its last attempt.
      for (let round = 0; round < 3; round++) {
        const before = hosts.length;
        await crash(hosts[before - 1] as ProcessPluginHost);
        await vi.waitFor(() => expect(hosts.length).toBeGreaterThan(before), { timeout: 10000 });
      }
      await new Promise((r) => setTimeout(r, 6000));
      const item = management.list().packages[0];
      expect(
        item?.state === "active" || item?.remaining?.some((r) => r.includes("restart it to retry")),
      ).toBe(true);
    } finally {
      started.mockRestore();
    }
  });
}, 120000);
