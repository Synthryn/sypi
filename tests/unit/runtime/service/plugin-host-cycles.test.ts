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

it("a user's review, enable and approve wait out an automatic crash recovery", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const hosts: ProcessPluginHost[] = [];
    const real = ProcessPluginHost.start.bind(ProcessPluginHost);
    const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (...args) => {
      const host = await real(...args);
      hosts.push(host);
      return host;
    });
    const hold = runtime.generations.holdActivation.bind(runtime.generations);
    let holding: (() => void) | undefined;
    const held = vi.spyOn(runtime.generations, "holdActivation").mockImplementation(() => {
      const release = hold();
      const notify = holding;
      holding = undefined;
      notify?.();
      return release;
    });
    // Resolves while the recovery started by a crash holds activation and the host is down.
    const crashAndRecover = async () => {
      const recovering = new Promise<void>((resolve) => (holding = resolve));
      await crash(hosts.at(-1) as ProcessPluginHost);
      await recovering;
    };
    const approve = async () =>
      management.approve("user", (await management.review("user", artifactPath, sha256)).reviewId);
    try {
      await approve();
      await crashAndRecover();
      await management.setEnabled("fixture", "managed", "project", true);
      await crashAndRecover();
      await approve();
      // A review taken before the crash, approved while the recovery runs.
      const { reviewId } = await management.review("user", artifactPath, sha256);
      await crashAndRecover();
      await management.approve("user", reviewId);
      expect(management.list().packages[0]?.state).toBe("active");
    } finally {
      held.mockRestore();
      started.mockRestore();
    }
  });
}, 60000);
