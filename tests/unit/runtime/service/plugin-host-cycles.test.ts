import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { writeFileSync } from "node:fs";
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

it("another plugin's crash recovery does not restart the old version an update drained", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      profiles.splice(1);
      profiles[0]?.packages.push({ origin: "fixture", packageId: "other", enabled: true });
      const hosts = new Map<string, ProcessPluginHost>();
      const starts: string[] = [];
      const real = ProcessPluginHost.start.bind(ProcessPluginHost);
      const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
        const host = await real(input);
        hosts.set(input.instance.package.id, host);
        const { major, minor, patch } = input.instance.package.version;
        starts.push(`${input.instance.package.id}@${major}.${minor}.${patch}`);
        return host;
      });
      const approve = async (artifact: { artifactPath: string; sha256: string }) =>
        management.approve(
          "user",
          (await management.review("user", artifact.artifactPath, artifact.sha256)).reviewId,
        );
      const host = (
        management as unknown as {
          host: {
            prepareUpdate(...args: unknown[]): Promise<void>;
            settleRecovery(): Promise<void>;
          };
        }
      ).host;
      const hold = runtime.generations.holdActivation.bind(runtime.generations);
      let holding: (() => void) | undefined;
      const held = vi.spyOn(runtime.generations, "holdActivation").mockImplementation(() => {
        const release = hold();
        const notify = holding;
        holding = undefined;
        notify?.();
        return release;
      });
      const drain = host.prepareUpdate.bind(host);
      const draining = vi.spyOn(host, "prepareUpdate").mockImplementation(async (...args) => {
        await drain(...args);
        // Another plugin dies once the old version is down; its recovery holds activation when
        // the update goes on to start the new version.
        const recovering = new Promise<void>((resolve) => (holding = resolve));
        starts.length = 0;
        await crash(hosts.get("other") as ProcessPluginHost);
        await recovering;
      });
      try {
        await approve({ artifactPath, sha256 });
        await approve(replacement("other"));
        await approve(
          replacement("managed", { schema: 1, concurrentGenerationWrites: false }, "0.2.0"),
        );
        expect(draining).toHaveBeenCalledOnce();
        // The recovery restarts only the crashed plugin; the update then starts its new version.
        expect(starts).toEqual(["other@0.1.1", "managed@0.2.0"]);
        expect(
          management
            .list()
            .packages.map(({ binding, state }) => [
              binding.manifest.identity.id,
              binding.manifest.identity.version,
              state,
            ]),
        ).toEqual(
          expect.arrayContaining([
            ["managed", "0.2.0", "active"],
            ["other", "0.1.1", "active"],
          ]),
        );
        // The new version is no longer the update's: its own crash restarts it.
        const updated = hosts.get("managed") as ProcessPluginHost;
        await crash(updated);
        await vi.waitFor(() => expect(hosts.get("managed")).not.toBe(updated), { timeout: 10000 });
        await host.settleRecovery();
        expect(management.list().packages.every(({ state }) => state === "active")).toBe(true);
      } finally {
        held.mockRestore();
        draining.mockRestore();
        started.mockRestore();
      }
    },
  );
}, 60000);

it("the old version an update restored after a refused archive restarts when it crashes", async () => {
  await managedFixture(async ({ management, artifactPath, sha256, replacement }) => {
    const hosts: ProcessPluginHost[] = [];
    const digests: string[] = [];
    const real = ProcessPluginHost.start.bind(ProcessPluginHost);
    const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
      const host = await real(input);
      hosts.push(host);
      digests.push(input.instance.package.digest);
      return host;
    });
    try {
      await management.approve(
        "user",
        (await management.review("user", artifactPath, sha256)).reviewId,
      );
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      // The archive changes after review: the update drains, refuses it and restores the old one.
      writeFileSync(artifact.artifactPath, "tampered");
      await expect(management.approve("user", review.reviewId)).rejects.toThrow(
        "artifact digest mismatch",
      );
      const restored = hosts.length;
      await crash(hosts[restored - 1] as ProcessPluginHost);
      await vi.waitFor(() => expect(hosts.length).toBeGreaterThan(restored), { timeout: 10000 });
      expect(digests.at(-1)).toBe(sha256);
    } finally {
      started.mockRestore();
    }
  });
}, 60000);
