import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { EventEmitter, once } from "node:events";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { createPluginRuntime } from "../../../../packages/runtime/src/plugins/runtime.ts";
import { PrivatePluginManagement } from "../../../../packages/runtime/src/service/plugin-management.ts";

const CLOSING =
  "SyPi is closing, so this plugin change didn't start. Try again after SyPi restarts.";

const dataDirectory = (stateDirectory: string) =>
  join(
    stateDirectory,
    createHash("sha256")
      .update(JSON.stringify(["runtime", "profile", "fixture", "managed", "managed"]))
      .digest("hex"),
  );

/** Once the activation has settled its hold is gone, so closing generations must resolve at once. */
const released = (generations: PluginGenerationRegistry) =>
  Promise.race([generations.close().then(() => "released"), delay(1_500).then(() => "stuck")]);
const LONG = { timeout: 30_000 };

it(
  "closing during a migration waits for the child to finish and leaves the data migrated",
  LONG,
  async () => {
    await managedFixture(
      async ({
        management,
        runtime,
        profiles,
        artifactPath,
        sha256,
        replacement,
        stateDirectory,
      }) => {
        profiles.splice(1);
        const initial = await management.review("user", artifactPath, sha256);
        await management.approve("user", initial.reviewId, "profile");
        const directory = dataDirectory(stateDirectory);
        writeFileSync(join(directory, "migration-input.txt"), "old");
        const update = replacement("managed", {
          schema: 2,
          concurrentGenerationWrites: true,
          migrateFrom: [1],
          migration: { kind: "process", command: "node", args: ["peer.mjs", "migrate-held"] },
        });
        const review = await management.review("user", update.artifactPath, update.sha256);
        const approval = management.approve("user", review.reviewId, "profile");
        // The marker file is the authority; poll it rather than trust fs.watch under load.
        while (!existsSync(join(directory, "migration-ready"))) await delay(25);
        let closed = 0;
        const first = runtime.close().then(() => closed++);
        const second = runtime.close().then(() => closed++);
        for (let turn = 0; turn < 20; turn++) await nextTurn();
        expect(closed).toBe(0);
        writeFileSync(join(directory, "migration-release"), "go");
        await Promise.allSettled([approval]);
        expect(await released(runtime.generations)).toBe("released");
        await Promise.all([first, second]);
        expect(closed).toBe(2);
        expect(readFileSync(join(directory, "migration-input.txt"), "utf8")).toBe("migrated: old");
        expect(await runtime.resources()).toEqual([]);
      },
    );
  },
);

it(
  "an update that reaches its migration after closing began runs no child and says why",
  LONG,
  async () => {
    await managedFixture(
      async ({
        management,
        runtime,
        profiles,
        artifactPath,
        sha256,
        replacement,
        stateDirectory,
        workspace,
        journal,
        consent,
      }) => {
        profiles.splice(1);
        const initial = await management.review("user", artifactPath, sha256);
        await management.approve("user", initial.reviewId, "profile");
        const version = management.list().packages[0]?.binding.manifest.identity.version;
        expect(version).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
        expect(version).not.toBe("0.1.1");
        const directory = dataDirectory(stateDirectory);
        writeFileSync(join(directory, "migration-input.txt"), "old");
        const update = replacement("managed", {
          schema: 2,
          concurrentGenerationWrites: false,
          migrateFrom: [1],
          migration: { kind: "process", command: "node", args: ["peer.mjs", "migrate"] },
        });
        const review = await management.review("user", update.artifactPath, update.sha256);
        const barrier = new EventEmitter();
        const unblocked = once(barrier, "release");
        // Pause inside the activation hold, after the hold is taken and before the migration step.
        const quiesce = Object.getOwnPropertyDescriptor(
          PluginGenerationRegistry.prototype,
          "quiesceWriters",
        )?.value as PluginGenerationRegistry["quiesceWriters"];
        const draining = vi
          .spyOn(PluginGenerationRegistry.prototype, "quiesceWriters")
          .mockImplementation(async function (this: PluginGenerationRegistry, ...args) {
            barrier.emit("entered");
            await unblocked;
            return quiesce.apply(this, args);
          });
        const entered = once(barrier, "entered");
        const approval = management.approve("user", review.reviewId, "profile");
        try {
          await entered;
          const closing = runtime.close();
          barrier.emit("release");
          await expect(approval).rejects.toMatchObject({ message: CLOSING });
          expect(await released(runtime.generations)).toBe("released");
          await closing;
        } finally {
          barrier.emit("release");
          draining.mockRestore();
        }
        expect(readFileSync(join(directory, "migration-input.txt"), "utf8")).toBe("old");
        expect(await runtime.resources()).toEqual([]);
        // The next start brings the old version back from the receipt that is still selected.
        const reopened = createPluginRuntime({
          stateDirectory,
          workspaceDirectory: workspace,
          runtimeId: "runtime",
          grants: journal.grants,
          consent: { enforcement: consent.enforcement, request: () => Promise.resolve(false) },
          hosted: () => true,
          profiles: () => profiles,
          purgeProfiles: () => profiles.map(({ profileId }) => profileId),
          activate() {},
        });
        try {
          await reopened.initialize([]);
          const listed = new PrivatePluginManagement({
            stateDirectory,
            workspaceDirectory: workspace,
            host: reopened.host,
          }).list().packages;
          expect(listed.map(({ binding }) => binding.manifest.identity.version)).toEqual([version]);
          expect((await reopened.resources()).map(({ packageId }) => packageId)).toEqual([
            "managed",
          ]);
          expect(readFileSync(join(directory, "migration-input.txt"), "utf8")).toBe("old");
        } finally {
          await reopened.close();
        }
      },
    );
  },
);

it("with nothing activating, close resolves at once and a later install is refused as closing", async () => {
  await managedFixture(async ({ management, runtime, profiles, artifactPath, sha256 }) => {
    profiles.splice(1);
    const review = await management.review("user", artifactPath, sha256);
    const outcome = await Promise.race([
      runtime.close().then(() => "closed"),
      nextTurn().then(() => "pending"),
    ]);
    expect(outcome).toBe("closed");
    await expect(management.approve("user", review.reviewId, "profile")).rejects.toMatchObject({
      message: CLOSING,
    });
    expect(await runtime.resources()).toEqual([]);
  });
});

it("closing twice at once stops each host once", async () => {
  await managedFixture(async ({ management, runtime, profiles, artifactPath, sha256 }) => {
    profiles.splice(1);
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, "profile");
    const stops = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
    try {
      await Promise.all([runtime.close(), runtime.close()]);
      await runtime.close();
      expect(stops).toHaveBeenCalledOnce();
    } finally {
      stops.mockRestore();
    }
  });
});
