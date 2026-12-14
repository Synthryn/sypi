import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { EventEmitter, once } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import { pluginManagementMethods } from "../../../../packages/client/src/plugins.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, watch } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PrivateEffectState } from "../../../../packages/runtime/src/plugins/effects.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { pluginStateWriterIdentity } from "../../../../packages/runtime/src/plugins/state-migration.ts";
import { InstallReceiptStore } from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import {
  openPrivateSubdirectory,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
it.each([
  { failure: "readiness", schema: 2 },
  { failure: "receipt", schema: 2 },
  { failure: "readiness", schema: 3 },
  { failure: "receipt", schema: 3 },
] as const)(
  "repacked old-schema approval stays refused after post-migration $failure failure and recovers to schema $schema",
  async ({ failure, schema }) => {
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
        const data = join(
          stateDirectory,
          createHash("sha256")
            .update(JSON.stringify(["runtime", "profile", "fixture", "managed", "managed"]))
            .digest("hex"),
          "migration-input.txt",
        );
        writeFileSync(data, "old");
        const update = replacement("managed", {
          schema: 2,
          concurrentGenerationWrites: true,
          migrateFrom: [1],
          migration: { kind: "process", command: "node", args: ["peer.mjs", "migrate"] },
        });
        const review = await management.review("user", update.artifactPath, update.sha256);
        const refused =
          failure === "readiness"
            ? vi.spyOn(ProcessPluginHost, "start").mockRejectedValue(new Error("readiness refused"))
            : vi.spyOn(InstallReceiptStore.prototype, "commit").mockImplementation(() => {
                throw new Error("publication refused");
              });
        try {
          await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
            "Data was migrated and not rolled back",
          );
        } finally {
          refused.mockRestore();
        }
        expect(readFileSync(data, "utf8")).toBe("migrated: old");
        const repacked = replacement("managed", { schema: 1, concurrentGenerationWrites: true });
        expect(repacked.sha256).not.toBe(sha256);
        const old = await management.review("user", repacked.artifactPath, repacked.sha256);
        await expect(management.approve("user", old.reviewId, "profile")).rejects.toThrow(
          "Data was migrated and not rolled back",
        );
        expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
        // Recover from the persisted schema, not the stale selected graph's schema.
        const compatible = replacement(
          "managed",
          {
            schema,
            concurrentGenerationWrites: true,
            ...(schema === 3
              ? {
                  migrateFrom: [2],
                  migration: {
                    kind: "process" as const,
                    command: "node",
                    args: ["peer.mjs", "migrate"],
                  },
                }
              : {}),
          },
          "0.1.2",
        );
        const permitted = await management.review(
          "user",
          compatible.artifactPath,
          compatible.sha256,
        );
        await management.approve("user", permitted.reviewId, "profile");
        expect(readFileSync(data, "utf8")).toBe(
          schema === 3 ? "migrated: migrated: old" : "migrated: old",
        );
        expect(runtime.dispatcher.discover({ profileId: "profile" })).not.toEqual([]);
      },
    );
  },
);

it("explicit purge clears a migration fence only after uninstall and data cleanup", async () => {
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
      const directory = join(
        stateDirectory,
        createHash("sha256")
          .update(JSON.stringify(["runtime", "profile", "fixture", "managed", "managed"]))
          .digest("hex"),
      );
      const data = join(directory, "migration-input.txt");
      writeFileSync(data, "old");
      const boundary = join(
        stateDirectory,
        `plugin-migration-${createHash("sha256")
          .update(JSON.stringify(["fixture", "managed"]))
          .digest("hex")}.json`,
      );
      const update = replacement("managed", {
        schema: 2,
        concurrentGenerationWrites: true,
        migrateFrom: [1],
        migration: { kind: "process", command: "node", args: ["peer.mjs", "migrate"] },
      });
      const review = await management.review("user", update.artifactPath, update.sha256);
      const commit = vi
        .spyOn(InstallReceiptStore.prototype, "commit")
        .mockImplementationOnce(() => {
          throw new Error("publication refused");
        });
      try {
        await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
          "Data was migrated and not rolled back",
        );
      } finally {
        commit.mockRestore();
      }
      expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
        status: "removed",
        remaining: [],
      });
      expect(existsSync(boundary)).toBe(true);
      expect(readFileSync(data, "utf8")).toBe("migrated: old");
      const old = await management.review("user", artifactPath, sha256);
      await expect(management.approve("user", old.reviewId, "profile")).rejects.toThrow(
        "Data was migrated and not rolled back",
      );
      expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
      const compatible = replacement("managed", { schema: 2, concurrentGenerationWrites: true });
      const recovery = await management.review("user", compatible.artifactPath, compatible.sha256);
      await management.approve("user", recovery.reviewId, "profile");
      const lease = runtime.generations.acquire(management.list().generation, "resource", "purge");
      try {
        expect(await management.remove("fixture", "managed", "cancel", true, true)).toMatchObject({
          status: "removal-incomplete",
        });
        expect(existsSync(boundary)).toBe(true);
        expect(existsSync(data)).toBe(true);
      } finally {
        lease.release();
      }
      const purge = vi
        .spyOn(PrivateEffectState.prototype, "purgePackage")
        .mockReturnValueOnce(["document deletion incomplete"]);
      try {
        expect(await management.remove("fixture", "managed", "cancel", true, true)).toEqual({
          status: "removal-incomplete",
          remaining: ["document deletion incomplete"],
        });
        expect(existsSync(boundary)).toBe(true);
        expect(existsSync(data)).toBe(true);
      } finally {
        purge.mockRestore();
      }
      const historical = join(stateDirectory, "a".repeat(64));
      mkdirSync(historical, { mode: 0o700 });
      const removed = await management.remove("fixture", "managed", "cancel", true, true);
      expect(existsSync(boundary)).toBe(false);
      expect(removed).toEqual({
        status: "removed",
        remaining: ["unattributed historical directories may remain"],
      });
      expect(existsSync(directory)).toBe(false);
      expect(existsSync(historical)).toBe(true);
      const fresh = await management.review("user", artifactPath, sha256);
      await management.approve("user", fresh.reviewId, "profile");
      expect(existsSync(data)).toBe(false);
      expect(runtime.dispatcher.discover({ profileId: "profile" })).not.toEqual([]);
    },
  );
});

it("purge deletes migrated executable data for an inadmissible profile before old-schema reinstall", async () => {
  await managedFixture(
    async ({
      management,
      runtime,
      profiles,
      inadmissibleProfiles,
      artifactPath,
      sha256,
      replacement,
      stateDirectory,
    }) => {
      profiles.splice(1);
      const initial = await management.review("user", artifactPath, sha256);
      await management.approve("user", initial.reviewId, "profile");
      const directory = join(
        stateDirectory,
        createHash("sha256")
          .update(JSON.stringify(["runtime", "profile", "fixture", "managed", "managed"]))
          .digest("hex"),
      );
      const data = join(directory, "migration-input.txt");
      writeFileSync(data, "old");
      const update = replacement("managed", {
        schema: 2,
        concurrentGenerationWrites: true,
        migrateFrom: [1],
        migration: { kind: "process", command: "node", args: ["peer.mjs", "migrate"] },
      });
      const review = await management.review("user", update.artifactPath, update.sha256);
      await management.approve("user", review.reviewId, "profile");
      expect(readFileSync(data, "utf8")).toBe("migrated: old");

      // A vanished credential binding removes admission, not the durable profile identity.
      inadmissibleProfiles.add("profile");
      await runtime.refresh();
      expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
      expect(await management.remove("fixture", "managed", "cancel", true, true)).toEqual({
        status: "removed",
        remaining: [],
      });
      expect(existsSync(directory)).toBe(false);

      inadmissibleProfiles.delete("profile");
      const fresh = await management.review("user", artifactPath, sha256);
      await management.approve("user", fresh.reviewId, "profile");
      expect(runtime.dispatcher.discover({ profileId: "profile" })).not.toEqual([]);
      expect(existsSync(data)).toBe(false);
    },
  );
});

it("a fenced unchanged package does not block another package's schema migration", async () => {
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
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profile.packages.push({ origin: "fixture", packageId: "unrelated", enabled: true });
      const initial = await management.review("user", artifactPath, sha256);
      await management.approve("user", initial.reviewId, "profile");
      const other = replacement("unrelated");
      const installed = await management.review("user", other.artifactPath, other.sha256);
      await management.approve("user", installed.reviewId, "profile");
      const data = (id: string) =>
        join(
          stateDirectory,
          createHash("sha256")
            .update(JSON.stringify(["runtime", "profile", "fixture", id, id]))
            .digest("hex"),
          "migration-input.txt",
        );
      writeFileSync(data("managed"), "fenced data");
      writeFileSync(data("unrelated"), "unrelated data");
      const state = {
        schema: 2,
        concurrentGenerationWrites: true,
        migrateFrom: [1],
        migration: { kind: "process" as const, command: "node", args: ["peer.mjs", "migrate"] },
      };
      const update = replacement("managed", state);
      const review = await management.review("user", update.artifactPath, update.sha256);
      const commit = vi
        .spyOn(InstallReceiptStore.prototype, "commit")
        .mockImplementationOnce(() => {
          throw new Error("publication refused");
        });
      try {
        await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
          "Data was migrated and not rolled back",
        );
      } finally {
        commit.mockRestore();
      }
      const updateOther = replacement("unrelated", state, "0.1.2");
      const reviewedOther = await management.review(
        "user",
        updateOther.artifactPath,
        updateOther.sha256,
      );
      await management.approve("user", reviewedOther.reviewId, "profile");
      expect(readFileSync(data("managed"), "utf8")).toBe("migrated: fenced data");
      expect(readFileSync(data("unrelated"), "utf8")).toBe("migrated: unrelated data");
      expect([
        ...new Set(
          runtime.dispatcher.discover({ profileId: "profile" }).map(({ key }) => key.packageId),
        ),
      ]).toEqual(["unrelated"]);
      expect(
        management
          .list()
          .packages.find(({ binding }) => binding.manifest.identity.id === "managed"),
      ).toMatchObject({ state: "failed" });
    },
  );
});

it("ordinary saves retain non-concurrent migrated hosts with an excluded enabled profile", async () => {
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
      const initial = await management.review("user", artifactPath, sha256);
      await management.approve("user", initial.reviewId, "profile");
      const data = join(
        stateDirectory,
        createHash("sha256")
          .update(JSON.stringify(["runtime", "profile", "fixture", "managed", "managed"]))
          .digest("hex"),
        "migration-input.txt",
      );
      writeFileSync(data, "old");
      const update = replacement("managed", {
        schema: 2,
        concurrentGenerationWrites: false,
        migrateFrom: [1],
        migration: { kind: "process", command: "node", args: ["peer.mjs", "migrate"] },
      });
      const review = await management.review("user", update.artifactPath, update.sha256);
      await management.approve("user", review.reviewId, "profile");
      const selected = runtime.generations.current().bindings;
      expect(selected.map(({ instance }) => instance.profileId)).toEqual(["profile"]);
      expect(profiles[1]?.packages[0]?.enabled).toBe(true);
      const quiesce = vi.spyOn(runtime.generations, "quiesceWriters");
      try {
        const profile = profiles[0];
        if (!profile) throw new Error("profile missing");
        profile.configRevision = "ordinary-save";
        await runtime.refresh({ retainUnchangedHosts: true });
        // Explicit refresh also retains this non-concurrent writer instead of replacing it.
        await runtime.refresh();
        expect(quiesce).not.toHaveBeenCalled();
        expect(runtime.generations.current().bindings).toEqual(selected);
        expect(runtime.dispatcher.discover({ profileId: "profile" })).not.toEqual([]);
        expect(runtime.dispatcher.discover({ profileId: "other" })).toEqual([]);
      } finally {
        quiesce.mockRestore();
      }
    },
  );
});

it("unrelated enablement retains a non-concurrent executable and its lifetime writer", async () => {
  await managedFixture(async ({ management, runtime, profiles, replacement }) => {
    profiles.splice(1);
    const profile = profiles[0];
    if (!profile) throw new Error("profile missing");
    const started = vi.spyOn(ProcessPluginHost, "start");
    const observations = vi.spyOn(ProcessPluginHost.prototype, "observe");
    try {
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      await management.approve("user", review.reviewId, profile.profileId);
      const original = runtime.generations.current().bindings[0]?.instance;
      const record = runtime.dispatcher
        .discover({ profileId: "profile" })
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!original || !record) throw new Error("original host missing");
      expect(runtime.generations.drainStatus(original.generation).leases).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ owner: original.instanceId, purpose: "state-writer" }),
        ]),
      );
      const unrelated = replacement("memory");
      const next = await management.review("user", unrelated.artifactPath, unrelated.sha256);
      await management.approve("user", next.reviewId, profile.profileId);
      expect(started).toHaveBeenCalledTimes(1);
      const memoryBinding = { origin: "fixture", packageId: "memory", enabled: true };
      profiles.push({
        profileId: "other",
        configRevision: "other-config",
        config: {},
        packages: [memoryBinding],
      });
      await runtime.refresh();
      expect(started).toHaveBeenCalledTimes(2);
      expect(
        runtime.dispatcher
          .discover({ profileId: "profile" })
          .filter(({ descriptor }) => descriptor.kind === "command"),
      ).toHaveLength(1);
      expect(
        runtime.dispatcher
          .discover({ profileId: "other" })
          .filter(({ descriptor }) => descriptor.kind === "command"),
      ).toHaveLength(1);
      const result = await runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        {},
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "saved-bindings",
          submissionId: "retained-host",
          clientId: "user",
          admittedConfig: { saved: true },
          permissionCeiling: ["state.read"],
        },
      ).completed;
      expect(result).toMatchObject({
        status: "completed",
        output: { scope: { generation: original.generation, configRevision: "saved-bindings" } },
      });
      const graphRevision = runtime.generations.current().graph.revision;
      expect(graphRevision).not.toBe(original.generation);
      runtime.events.publish({
        origin: {
          profileId: "profile",
          configRevision: "saved-bindings",
          submissionId: "fresh-run",
        },
        admittedConfig: { saved: true },
        event: {
          eventId: "after-explicit-refresh",
          revision: "1",
          phase: "run.settled",
          outcome: "completed",
          relatedId: null,
          subject: { kind: "none" },
          context: {
            kind: "operation",
            scope: {
              runtimeId: "runtime",
              historyId: "history",
              sessionId: "session",
              profileId: "profile",
              configRevision: "saved-bindings",
              generation: graphRevision,
              runId: "fresh-run",
              operationId: "fresh-run",
            },
          },
        },
      });
      await runtime.events.settleConnection(original.instanceId);
      expect(observations.mock.calls.map(([params]) => params)).toEqual([
        expect.objectContaining({
          instanceId: original.instanceId,
          event: expect.objectContaining({ eventId: "after-explicit-refresh" }),
        }),
      ]);
      memoryBinding.enabled = false;
      await runtime.refresh({ retainUnchangedHosts: true });
      memoryBinding.enabled = true;
      profile.configRevision = "saved-bindings";
      await runtime.refresh({ retainUnchangedHosts: true });
      await management.setEnabled("fixture", "memory", "project", true);
      expect(started).toHaveBeenCalledTimes(3);
      expect(runtime.generations.current().bindings).toEqual(
        expect.arrayContaining([expect.objectContaining({ instance: original })]),
      );
    } finally {
      started.mockRestore();
      observations.mockRestore();
    }
  });
}, 15000);

it("a retained writer withdrawn during readiness cannot start an unfenced replacement", async () => {
  await managedFixture(async ({ management, runtime, profiles, replacement }) => {
    profiles.splice(1);
    const started = vi.spyOn(ProcessPluginHost, "start");
    try {
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      await management.approve("user", review.reviewId, "profile");
      const originalHost = await started.mock.results[0]?.value;
      if (!originalHost) throw new Error("original host missing");
      const generation = runtime.generations.current().graph.revision;
      // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
      const prepare = InstallReceiptStore.prototype.prepare;
      const preparing = vi
        .spyOn(InstallReceiptStore.prototype, "prepare")
        .mockImplementation(function (this: InstallReceiptStore, ...args) {
          const result = prepare.call(this, ...args);
          queueMicrotask(() => originalHost.fence());
          return result;
        });
      try {
        await expect(runtime.refresh()).rejects.toThrow(
          "retained writer became unavailable before readiness",
        );
        expect(started).toHaveBeenCalledTimes(1);
        expect(runtime.generations.current().graph.revision).toBe(generation);
      } finally {
        preparing.mockRestore();
      }
    } finally {
      started.mockRestore();
    }
  });
});

it("staging another review cannot hide a draining update", async () => {
  await managedFixture(async ({ management, profiles, artifactPath, sha256, replacement }) => {
    profiles.splice(1);
    const first = await management.review("user", artifactPath, sha256);
    await management.approve("user", first.reviewId, "profile");
    const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
    const review = await management.review("user", artifact.artifactPath, artifact.sha256);
    const barrier = new EventEmitter();
    const released = once(barrier, "release");
    const shutdown = Object.getOwnPropertyDescriptor(ProcessPluginHost.prototype, "shutdown")
      ?.value as ProcessPluginHost["shutdown"];
    const stopping = vi
      .spyOn(ProcessPluginHost.prototype, "shutdown")
      .mockImplementation(async function (this: ProcessPluginHost, ...args) {
        barrier.emit("entered");
        await released;
        return shutdown.apply(this, args);
      });
    const entered = once(barrier, "entered");
    const approval = management.approve("user", review.reviewId, "profile");
    await entered;
    try {
      await management.review("other", artifact.artifactPath, artifact.sha256);
      expect(management.list().packages[0]?.update?.state).toBe("draining");
    } finally {
      barrier.emit("release");
      await approval;
      stopping.mockRestore();
    }
  });
});

it.each(["archive", "readiness"] as const)(
  "post-drain %s refusal preserves the selected revision and restores usable bindings",
  async (failure) => {
    await managedFixture(
      async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
        profiles.splice(1);
        const first = await management.review("user", artifactPath, sha256);
        await management.approve("user", first.reviewId, "profile");
        await management.setEnabled("fixture", "managed", "project", true);
        const original = runtime.generations.current().bindings[0];
        if (!original) throw new Error("original binding missing");
        const generation = management.list().generation;
        const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
        const review = await management.review("user", artifact.artifactPath, artifact.sha256);
        const start = ProcessPluginHost.start.bind(ProcessPluginHost);
        const startup = vi
          .spyOn(ProcessPluginHost, "start")
          .mockImplementation((input) =>
            input.instance.package.digest === artifact.sha256
              ? Promise.reject(new Error("replacement readiness refused"))
              : start(input),
          );
        if (failure === "archive") writeFileSync(artifact.artifactPath, "tampered");
        const profile = profiles[0];
        if (!profile) throw new Error("profile missing");
        profile.configRevision = "later-config";
        profile.config = { later: true };
        try {
          await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
            failure === "archive" ? "artifact digest mismatch" : "replacement readiness refused",
          );
          expect(management.list().generation).toBe(generation);
          expect(runtime.generations.current().graph.revision).toBe(generation);
          expect(runtime.generations.current().bindings[0]).toMatchObject({
            config: original.config,
            instance: {
              profileId: original.instance.profileId,
              configRevision: original.instance.configRevision,
            },
          });
          expect(management.list().packages[0]).toMatchObject({
            binding: { sha256 },
            state: "active",
            update: { state: "refused" },
          });
          expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ descriptor: expect.objectContaining({ kind: "command" }) }),
            ]),
          );
        } finally {
          startup.mockRestore();
        }
      },
    );
  },
);

it("published update cleanup failure stays committed without restoration", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      profiles.splice(1);
      const first = await management.review("user", artifactPath, sha256);
      await management.approve("user", first.reviewId, "profile");
      const before = management.list().generation;
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      const commit = Object.getOwnPropertyDescriptor(InstallReceiptStore.prototype, "commit")
        ?.value as InstallReceiptStore["commit"];
      const publication = vi
        .spyOn(InstallReceiptStore.prototype, "commit")
        .mockImplementation(function (this: InstallReceiptStore, ...args) {
          commit.apply(this, args);
          throw new Error("committed cleanup failure");
        });
      try {
        await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
          "cleanup",
        );
        expect(management.list().generation).not.toBe(before);
        expect(management.list().packages[0]).toMatchObject({
          binding: { sha256: artifact.sha256 },
          state: "active",
          update: { state: "done", reason: "committed cleanup failure" },
        });
        expect(runtime.generations.current().graph.revision).toBe(management.list().generation);
        const peer = pluginManagementMethods(async () => management.list());
        expect((await peer.listPlugins()).packages[0]?.update).toMatchObject({
          state: "done",
          reason: "committed cleanup failure",
        });
      } finally {
        publication.mockRestore();
      }
    },
  );
});

it("pre-drain preserves standalone observer writes and already queued deliveries", async () => {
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
    }) => {
      profiles.splice(1);
      const first = await management.review("user", artifactPath, sha256);
      await management.approve("user", first.reviewId, "profile");
      const barrier = new EventEmitter();
      const released = once(barrier, "release");
      const observe = Object.getOwnPropertyDescriptor(ProcessPluginHost.prototype, "observe")
        ?.value as ProcessPluginHost["observe"];
      const observation = vi
        .spyOn(ProcessPluginHost.prototype, "observe")
        .mockImplementation(async function (this: ProcessPluginHost, ...args) {
          barrier.emit("entered");
          await released;
          // The held observer is released after the drain starts; the real plugin round trip then needs
          // load headroom, since a deadline cancellation here stalls the drain until the test times out.
          return observe.call(this, { ...args[0], remainingMs: 10000 }, args[1]);
        });
      const entered = once(barrier, "entered");
      // The plugin subscribes its observers one by one after approval; an event published before its
      // config.changed observer exists is simply not delivered, which left the held observer never entered.
      const { subscriptions } = runtime.events as unknown as {
        subscriptions: Map<string, { record: { descriptor: { phase?: string } } }>;
      };
      await vi.waitFor(
        () =>
          expect(
            [...subscriptions.values()].some(
              ({ record }) => record.descriptor.phase === "config.changed",
            ),
          ).toBe(true),
        { timeout: 10000 },
      );
      for (const eventId of ["first-write", "queued-write"])
        runtime.events.publish({
          origin: { profileId: "profile", configRevision: "config", submissionId: null },
          admittedConfig: {},
          event: {
            phase: "config.changed",
            eventId,
            revision: "1",
            outcome: "completed",
            relatedId: "consent-write",
            subject: { kind: "none" },
            context: {
              kind: "configuration",
              runtimeId: "runtime",
              profileId: "profile",
              configRevision: "config",
            },
          },
        });
      await entered;
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      const approval = management.approve("user", review.reviewId, "profile");
      try {
        await vi.waitFor(() =>
          expect(management.list().packages[0]?.update?.state).toBe("draining"),
        );
        expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
        let settled = false;
        const settling = management
          .settleUpdate("fixture", "managed", "cancel", "user", "profile")
          .then(() => {
            settled = true;
            return undefined;
          });
        // Flush the settlement promise chain while the observer remains explicitly held.
        await nextTurn();
        expect(settled).toBe(false);
        barrier.emit("release");
        await approval;
        await settling;
        expect(observation).toHaveBeenCalledTimes(2);
        const state = new PrivateEffectState(stateDirectory, workspace);
        const values = state
          .packageData("fixture", "managed")
          .files.map(({ path }) => JSON.parse(readFileSync(path, "utf8")).value);
        expect(values).toEqual(["observed", "observed"]);
      } finally {
        barrier.emit("release");
        await approval.catch(() => {});
        observation.mockRestore();
      }
    },
    false,
    false,
    true,
  );
});

it.each(["readiness", "receipt", "refusal cleanup"] as const)(
  "fences migration admissions and preserves authority and warning after %s failure",
  async (failure) => {
    await managedFixture(
      async ({
        management,
        runtime,
        artifactPath,
        sha256,
        replacement,
        stateDirectory,
        workspace,
        profiles,
      }) => {
        const started: { host: ProcessPluginHost; profileId: string }[] = [];
        const start = ProcessPluginHost.start.bind(ProcessPluginHost);
        const startup = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
          const host = await start(input);
          started.push({ host, profileId: input.instance.profileId });
          return host;
        });
        try {
          const initial = await management.review("user", artifactPath, sha256);
          await management.approve("user", initial.reviewId, "profile");
          const oldGeneration = management.list().generation;
          const directory = started.find(({ profileId }) => profileId === "profile")?.host
            .stateDirectory;
          if (!directory) throw new Error("authorized state directory missing");
          const inactiveDirectory = join(
            stateDirectory,
            createHash("sha256")
              .update(JSON.stringify(["runtime", "inactive", "fixture", "managed", "managed"]))
              .digest("hex"),
          );
          mkdirSync(inactiveDirectory, { mode: 0o700 });
          const directories = [
            ...started.map(({ host }) => host.stateDirectory),
            inactiveDirectory,
          ];
          for (const path of directories) writeFileSync(join(path, "migration-input.txt"), "old");
          profiles.push({
            profileId: "inactive",
            configRevision: "inactive",
            config: {},
            packages: [{ origin: "fixture", packageId: "managed", enabled: false }],
          });
          const documents = ["profile", "other", "inactive"].map((profileId) => {
            const owner = [profileId, "fixture", "managed", "managed", "data"];
            const path = join(
              openPrivateSubdirectory(stateDirectory, workspace, "plugin-effects"),
              `${createHash("sha256").update(JSON.stringify(owner)).digest("hex")}.json`,
            );
            writePrivateJsonAtomic(path, { owner, revision: "old", value: profileId }, 4096);
            return path;
          });
          const unrelatedOwner = ["profile", "fixture", "another-plugin", "another-plugin", "data"];
          const unrelated = join(
            openPrivateSubdirectory(stateDirectory, workspace, "plugin-effects"),
            `${createHash("sha256").update(JSON.stringify(unrelatedOwner)).digest("hex")}.json`,
          );
          writePrivateJsonAtomic(unrelated, { owner: unrelatedOwner, value: "unrelated" }, 4096);
          const update = replacement("managed", {
            schema: 2,
            concurrentGenerationWrites: true,
            migrateFrom: [1],
            migration: { kind: "process", command: "node", args: ["peer.mjs", "migrate-held"] },
          });
          const review = await management.review("user", update.artifactPath, update.sha256);
          const barrier = new EventEmitter();
          const ready = once(barrier, "ready");
          const watcher = watch(directory, () => {
            if (existsSync(join(directory, "migration-ready"))) barrier.emit("ready");
          });
          // fs.watch can drop events under heavy host load; the marker file is the authority.
          const poll = setInterval(() => {
            if (existsSync(join(directory, "migration-ready"))) barrier.emit("ready");
          }, 25);
          const commit = Object.getOwnPropertyDescriptor(InstallReceiptStore.prototype, "commit")
            ?.value as InstallReceiptStore["commit"];
          const receipt = vi
            .spyOn(InstallReceiptStore.prototype, "commit")
            .mockImplementation(function (this: InstallReceiptStore, ...args) {
              if (failure !== "readiness") throw new Error("receipt publication refused");
              return commit.apply(this, args);
            });
          startup.mockImplementation(async (input) => {
            if (failure === "readiness") throw new Error("candidate readiness refused");
            return start(input);
          });
          const shutdown = Object.getOwnPropertyDescriptor(ProcessPluginHost.prototype, "shutdown")
            ?.value as ProcessPluginHost["shutdown"];
          const cleanup = vi
            .spyOn(ProcessPluginHost.prototype, "shutdown")
            .mockImplementation(function (this: ProcessPluginHost, ...args) {
              if (failure === "refusal cleanup" && args[0] === "failed")
                throw new Error("candidate refusal cleanup failed");
              return shutdown.apply(this, args);
            });
          const commitsBefore = receipt.mock.calls.length;
          const approval = management
            .approve("user", review.reviewId, "profile")
            .catch((error: unknown) => error);
          let refreshed = false;
          let refreshing: Promise<string> | undefined;
          try {
            await Promise.race([
              ready,
              approval.then((error: unknown) => {
                throw error;
              }),
            ]);
            expect(documents.map((path) => JSON.parse(readFileSync(path, "utf8")))).toMatchObject([
              { value: "migrated: profile" },
              { value: "other" },
              { value: "inactive" },
            ]);
            expect(readFileSync(unrelated, "utf8")).not.toContain("migrated:");
            await expect(
              management.setEnabled("fixture", "managed", "project", true),
            ).rejects.toThrow("Another plugin change is in progress; try again when it finishes.");
            // The refresh plans first (approving each package's receipt), then waits for the turn the
            // migration holds instead of admitting anything beside it.
            const planned = vi.spyOn(InstallReceiptStore.prototype, "approve");
            refreshing = runtime.refresh().then(
              () => {
                refreshed = true;
                return "settled";
              },
              (refreshError: unknown) => {
                refreshed = true;
                return refreshError instanceof Error ? refreshError.message : String(refreshError);
              },
            );
            await vi.waitFor(() => expect(planned).toHaveBeenCalled());
            await nextTurn();
            expect(refreshed).toBe(false);
            expect(management.list().generation).toBe(oldGeneration);
            expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
          } finally {
            clearInterval(poll);
            watcher.close();
            writeFileSync(join(directory, "migration-release"), "release");
            // A failed check above must still let the held migration and the queued refresh finish
            // before teardown deletes their directories.
            await approval;
            await refreshing;
          }
          expect(await refreshing).toContain(
            {
              readiness: "settled",
              receipt: "receipt publication refused",
              "refusal cleanup": "Data was migrated and not rolled back",
            }[failure],
          );
          // Receipt publications by the update and the queued refresh together, and whether the
          // refresh's admission replaced the old generation once the migration let go of the turn.
          expect({
            publications: receipt.mock.calls.length - commitsBefore,
            generationMoved: management.list().generation !== oldGeneration,
          }).toEqual(
            {
              readiness: { publications: 1, generationMoved: true },
              receipt: { publications: 2, generationMoved: false },
              "refusal cleanup": { publications: 1, generationMoved: false },
            }[failure],
          );
          const error = await approval;
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toContain("Data was migrated and not rolled back");
          expect((error as Error).message).toContain(
            failure === "refusal cleanup" ? "candidate refusal cleanup failed" : "refused",
          );
          expect(management.list().packages[0]?.update).toMatchObject({
            state: "refused",
            reason: expect.stringContaining("Data was migrated and not rolled back"),
          });
          expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
          receipt.mockRestore();
          cleanup.mockRestore();
          startup.mockRestore();
          const refreshFailure = await runtime.refresh().then(
            () => undefined,
            (refreshError: unknown) =>
              refreshError instanceof Error ? refreshError.message : String(refreshError),
          );
          expect(refreshFailure?.includes("Data was migrated and not rolled back")).toBe(
            failure === "refusal cleanup" ? true : undefined,
          );
          expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
          expect(management.list().packages[0]?.remaining.join(" ")).toContain(
            "Previous-version hosts remain stopped",
          );
        } finally {
          vi.restoreAllMocks();
        }
      },
    );
  },
);

it.each([
  { schema: 1, concurrentGenerationWrites: false, refusal: null, migration: undefined },
  {
    schema: 2,
    concurrentGenerationWrites: true,
    refusal: "plugin state schema change 1 -> 2",
    migration: undefined,
  },
  { schema: 1, concurrentGenerationWrites: true, refusal: null, migration: undefined },
  { schema: 2, concurrentGenerationWrites: true, refusal: null, migration: "migrate" },
  {
    schema: 2,
    concurrentGenerationWrites: true,
    refusal: "plugin state migration failed",
    migration: "migrate-fail",
  },
])(
  "managed replacement preserves a held old write with state $schema/$concurrentGenerationWrites/$migration",
  async ({ schema, concurrentGenerationWrites, refusal, migration }) => {
    const hosts: ProcessPluginHost[] = [];
    const start = ProcessPluginHost.start.bind(ProcessPluginHost);
    const started = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
      const host = await start(input);
      hosts.push(host);
      return host;
    });
    try {
      await managedFixture(
        async ({
          management,
          runtime,
          artifactPath,
          sha256,
          replacement,
          stateDirectory,
          workspace,
          profiles,
        }) => {
          const review = await management.review("user", artifactPath, sha256);
          await management.approve("user", review.reviewId, "profile");
          const oldGeneration = management.list().generation;
          const oldHost = hosts[0];
          const record = runtime.dispatcher
            .discover({ profileId: "profile" })
            .find(({ descriptor }) => descriptor.kind === "command");
          if (!oldHost || !record) throw new Error("old command missing");
          const migrationDirectories: string[] = [];
          if (migration) {
            const inactive = "inactive";
            profiles.push({
              profileId: inactive,
              configRevision: "inactive-config",
              config: {},
              packages: [{ origin: "fixture", packageId: "managed", enabled: false }],
            });
            const inactiveDirectory = join(
              stateDirectory,
              createHash("sha256")
                .update(JSON.stringify(["runtime", inactive, "fixture", "managed", "managed"]))
                .digest("hex"),
            );
            mkdirSync(inactiveDirectory, { mode: 0o700 });
            migrationDirectories.push(
              ...hosts.map((host) => host.stateDirectory),
              inactiveDirectory,
            );
            for (const path of migrationDirectories)
              writeFileSync(join(path, "migration-input.txt"), "old executable state");
          }
          const invoked = vi.spyOn(oldHost, "invoke");
          let serial = 0;
          const invoke = (input: Parameters<PluginCommandDispatcher["invoke"]>[1]) =>
            runtime.dispatcher.invoke(
              { registrationId: record.registrationId, expectedRevision: record.revision },
              input,
              {
                identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
                profileId: "profile",
                configRevision: "config",
                submissionId: `state-${++serial}`,
                clientId: "user",
                admittedConfig: {},
                permissionCeiling: ["state.read", "state.write"],
              },
            ).completed;
          const late = invoke({
            request: {
              method: "host.effect.admit",
              holdEffect: "late",
              params: {
                remainingMs: 10000,
                effect: {
                  kind: "state.compare-exchange",
                  key: "late",
                  expectedRevision: null,
                  value: "old late write",
                },
              },
            },
          });
          const barrier = await invoke({ effectBarrier: "late" });
          expect(barrier).toMatchObject({
            status: "completed",
            output: { actionId: expect.any(String) },
          });
          const originalScope = invoked.mock.calls[0]?.[1];
          if (!originalScope) throw new Error("held invocation scope missing");
          const artifact = replacement("managed", {
            schema,
            concurrentGenerationWrites,
            ...(migration
              ? {
                  migrateFrom: [1],
                  migration: {
                    kind: "process" as const,
                    command: "node",
                    args: ["peer.mjs", migration],
                  },
                }
              : {}),
          });
          const update = await management.review("user", artifact.artifactPath, artifact.sha256);
          expect(
            update.label.includes(
              "this update changes the plugin's stored data format; your data will be migrated by the plugin",
            ),
          ).toBe(Boolean(migration));
          try {
            const approving = management.approve("user", update.reviewId, "profile");
            if (!concurrentGenerationWrites || migration) {
              await vi.waitFor(() => {
                if (management.list().packages[0]?.update?.state !== "draining")
                  throw new Error("update not draining");
              });
              await oldHost.invoke(
                "release-before-drain",
                originalScope,
                { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
                { arguments: { releaseEffect: "late" } },
              );
              await late;
            }
            const outcome = await approving.then(
              () => null,
              (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );
            expect(outcome === null).toBe(refusal === null);
            expect(outcome ?? "").toContain(refusal ?? "");
            expect(management.list().generation === oldGeneration).toBe(refusal !== null);
            expect(hosts).toHaveLength(migration ? (refusal ? 2 : 3) : refusal ? 2 : 4);
            expect(management.list().packages[0]?.update?.state).toBe(
              refusal ? "refused" : concurrentGenerationWrites && !migration ? "draining" : "done",
            );
            expect(
              migrationDirectories.map((path) =>
                readFileSync(join(path, "migration-input.txt"), "utf8"),
              ),
            ).toEqual(
              migration
                ? [
                    refusal ? "old executable state" : "migrated: old executable state",
                    "old executable state",
                    "old executable state",
                  ]
                : [],
            );
            if (migration && refusal) {
              return;
            }
            // Old executables retain writable directories, even during compatible overlap.
            const quiescence = runtime.generations
              .quiesceWriters(
                oldGeneration,
                pluginStateWriterIdentity(stateDirectory, { origin: "fixture", id: "managed" }),
                0,
              )
              .then((release) => {
                release();
                return null;
              });
            await expect(quiescence).rejects.toThrow("state migration blocked by lease");
          } finally {
            if (concurrentGenerationWrites && !migration) {
              await oldHost.invoke(
                "release-late",
                originalScope,
                { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
                { arguments: { releaseEffect: "late" } },
              );
              await late;
            }
          }
          expect(await late).toMatchObject({
            status: "completed",
            output: { result: { status: "completed", effects: "known" } },
          });
          const readRecord = runtime.dispatcher
            .discover({ profileId: "profile" })
            .find(({ descriptor }) => descriptor.kind === "command");
          if (!readRecord) throw new Error("selected command missing");
          const read = await runtime.dispatcher.invoke(
            { registrationId: readRecord.registrationId, expectedRevision: readRecord.revision },
            {},
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId: "read-late",
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: ["state.read"],
            },
          ).completed;
          expect(read).toMatchObject({ status: "completed" });
          const state = new PrivateEffectState(stateDirectory, workspace);
          const file = state.packageData("fixture", "managed").files[0];
          if (!file) throw new Error("late state document missing");
          expect(JSON.parse(readFileSync(file.path, "utf8"))).toMatchObject({
            value: migration === "migrate" ? "migrated: old late write" : "old late write",
            mutation: { generation: oldGeneration },
          });
        },
      );
    } finally {
      started.mockRestore();
    }
  },
  15000,
);
it("same-digest reapproval cannot cancel work admitted afterward", async () => {
  await managedFixture(async ({ management, runtime, profiles, artifactPath, sha256 }) => {
    profiles.splice(1);
    for (let approval = 0; approval < 2; approval++) {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
    }
    const record = runtime.dispatcher
      .discover({ profileId: "profile" })
      .find(({ descriptor }) => descriptor.kind === "command");
    if (!record) throw new Error("command missing");
    const barrier = new EventEmitter();
    const release = once(barrier, "release");
    const entered = once(barrier, "entered");
    const invoking = vi
      .spyOn(ProcessPluginHost.prototype, "invoke")
      .mockImplementation(async () => {
        barrier.emit("entered");
        await release;
        return { status: "completed", output: null };
      });
    const cancelling = vi.spyOn(ProcessPluginHost.prototype, "cancel");
    try {
      const work = runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        {},
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "config",
          submissionId: "later",
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: [],
        },
      ).completed;
      await entered;
      expect(management.list().packages[0]?.update).toMatchObject({
        state: "done",
        runs: 0,
        writers: 0,
      });
      await management.settleUpdate("fixture", "managed", "cancel", "user", "profile");
      expect(cancelling).not.toHaveBeenCalled();
      barrier.emit("release");
      expect(await work).toMatchObject({ status: "completed" });
    } finally {
      barrier.emit("release");
      invoking.mockRestore();
      cancelling.mockRestore();
    }
  });
});

it("failed old executable restart preserves unrelated hosts and frozen contracts", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      profiles.splice(1);
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      const initial = await management.review("user", artifactPath, sha256);
      await management.approve("user", initial.reviewId, "profile");
      profile.packages.push({ origin: "fixture", packageId: "memory", enabled: true });
      const memory = replacement("memory");
      const memoryReview = await management.review("user", memory.artifactPath, memory.sha256);
      await management.approve("user", memoryReview.reviewId, "profile");
      const healthy = runtime.generations
        .current()
        .bindings.find(({ instance }) => instance.package.id === "memory");
      const command = runtime.dispatcher
        .discover({ profileId: "profile" })
        .find(({ key, descriptor }) => key.packageId === "memory" && descriptor.kind === "command");
      if (!healthy || !command) throw new Error("unrelated command missing");
      const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      const restarting = vi
        .spyOn(ProcessPluginHost, "start")
        .mockRejectedValue(new Error("restart refused"));
      const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
      try {
        await expect(management.approve("user", review.reviewId, "profile")).rejects.toThrow(
          "restart refused",
        );
        expect(shutdown).toHaveBeenCalledTimes(1);
        expect(runtime.dispatcher.discover({ profileId: "profile" })).toContainEqual(command);
        expect(
          await runtime.dispatcher.invoke(
            { registrationId: command.registrationId, expectedRevision: command.revision },
            {},
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId: "healthy",
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: [],
            },
          ).completed,
        ).toMatchObject({ status: "completed" });
      } finally {
        restarting.mockRestore();
        shutdown.mockRestore();
      }
    },
  );
});
