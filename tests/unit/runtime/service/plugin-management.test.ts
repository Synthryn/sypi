import { managedFixture, commandBarrier } from "../../../helpers/plugin-management-fixture.ts";
import { EventEmitter, once } from "node:events";
import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { setPluginSandbox } from "../../../../packages/runtime/src/plugins/sandbox-placement.ts";
import * as installationPlan from "../../../../packages/runtime/src/plugins/install-plan.ts";
import { pluginManagementMethods } from "../../../../packages/client/src/plugins.ts";
import { createHash } from "node:crypto";
import { createSync } from "tar";
import { existsSync, renameSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import {
  activateLocalGraph,
  type LocalActivationInput,
} from "../../../../packages/runtime/src/plugins/activation.ts";
import { InstallReceiptStore } from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../../packages/runtime/src/service/application/types.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";

it("three sequential installs and repeated enable save refreshes retire drained hosts within capacity", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, profiles, replacement }) => {
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profiles.splice(1);
      const started = vi.spyOn(ProcessPluginHost, "start");
      try {
        for (const packageId of ["managed", "memory", "plan"]) {
          if (packageId !== "managed")
            profile.packages.push({ origin: "fixture", packageId, enabled: true });
          const artifact =
            packageId === "managed" ? { artifactPath, sha256 } : replacement(packageId);
          const review = await management.review("user", artifact.artifactPath, artifact.sha256);
          await management.approve("user", review.reviewId, profile.profileId);
          expect(
            runtime.dispatcher
              .discover({ profileId: "profile" })
              .filter(({ descriptor }) => descriptor.kind === "command"),
          ).toHaveLength(profile.packages.length);
        }
        const generation = runtime.generations.current().graph.revision;
        const retained = runtime.generations.acquire(generation, "invocation", "held work");
        try {
          await runtime.refresh();
          expect(runtime.generations.drainStatus(generation).retired).toBe(false);
          expect(started.mock.calls[0]?.[0].ledger.snapshot().instances).toBe(6);
        } finally {
          retained.release();
        }
        await eventually(() =>
          expect(runtime.generations.drainStatus(generation).retired).toBe(true),
        );
        for (let index = 0; index < 3; index++) {
          await management.setEnabled("fixture", "plan", "project", true);
          profile.configRevision = `saved-${index}`;
          await runtime.refresh();
          expect(started.mock.calls[0]?.[0].ledger.snapshot().instances).toBe(3);
        }
      } finally {
        started.mockRestore();
      }
    },
  );
});

it("names a refused plugin by its display name", async () => {
  await managedFixture(async ({ management, replacement }) => {
    const named = replacement("named", undefined, undefined, { displayName: "Named Helper" });
    const review = await management.review("user", named.artifactPath, named.sha256);
    await management.approve("user", review.reviewId);
    await expect(management.settleUpdate("fixture", "named", "drain", "user")).rejects.toThrow(
      "Named Helper has no update waiting to finish here; check it in Extensions.",
    );
    await management.remove("fixture", "named", "cancel", false);
    await expect(management.setEnabled("fixture", "named", "project", true)).rejects.toThrow(
      "Named Helper was removed; review it again before turning it on.",
    );
  });
});

it("runs every enabled plugin when a profile enables more than 64", async () => {
  await managedFixture(
    async ({
      management,
      runtime,
      workspace,
      stateDirectory,
      artifactPath,
      profiles,
      replacement,
    }) => {
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profiles.splice(1);
      const installed = ["managed", ...Array.from({ length: 63 }, (_, index) => `fill${index}`)];
      const packageIds = [...installed, "last"];
      // Installed in one graph: approving them one at a time re-activates every earlier package.
      const store = new InstallReceiptStore({ stateDirectory, workspaceDirectory: workspace });
      const packages = installed.map((packageId) => {
        const artifact = replacement(packageId);
        const manifest = JSON.parse(
          readFileSync(join(artifactPath, "..", "source", "plugin-manifest.json"), "utf8"),
        ) as PluginManifest;
        const review = { manifest, sha256: artifact.sha256 };
        return {
          artifactPath: artifact.artifactPath,
          review,
          approvalReceipt: store.approve(review, "private-user"),
        };
      });
      const { host } = runtime as unknown as {
        host: { activation: Omit<LocalActivationInput, "packages" | "requested"> };
      };
      const activated = await activateLocalGraph(store, {
        ...host.activation,
        packages,
        requested: packages.map(({ review }) => review.manifest.identity),
      });
      store.acknowledge(activated.transactionId);
      // The 65th goes through review and approval, beside everything installed before it.
      const last = replacement("last");
      const review = await management.review("user", last.artifactPath, last.sha256);
      await management.approve("user", review.reviewId);
      profile.packages = profile.packages.filter(({ packageId }) => packageId !== "last");
      profile.packages.push(
        ...packageIds
          .slice(1)
          .map((packageId) => ({ origin: "fixture", packageId, enabled: true })),
      );
      // Enabled only now: 65 hosts already running beside their replacements would pass the
      // 128 observer subscriptions the runtime holds.
      await runtime.refresh();
      const commands = runtime.dispatcher
        .discover({ profileId: "profile" })
        .filter(({ descriptor }) => descriptor.kind === "command");
      expect(commands).toHaveLength(65);
      expect(new Set(commands.map((record) => record.package.id))).toEqual(new Set(packageIds));
    },
  );
});

it("reports JS memory and recent CPU for a running thread package and nothing for a stopped one", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
    const profile = profiles[0];
    if (!profile) throw new Error("profile missing");
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, profile.profileId);
    const [first] = await runtime.resources();
    // A Node package runs in a thread: its memory is that thread's JS heap.
    expect(first).toMatchObject({ origin: "fixture", packageId: "managed", memoryScope: "js" });
    expect(first?.memoryBytes).toBeGreaterThan(0);
    // CPU needs a second reading to have an interval to measure.
    expect(first?.cpuPermille).toBeUndefined();
    expect((await runtime.resources())[0]?.cpuPermille).toBeGreaterThanOrEqual(0);
    await management.setEnabled("fixture", "managed", "project", false);
    expect(await runtime.resources()).toEqual([]);
  });
});

it("a restart that recommits the same packages keeps a pending review approvable", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, replacement }) => {
    await management.approve(
      "user",
      (await management.review("user", artifactPath, sha256)).reviewId,
    );
    const next = replacement(undefined, undefined, "0.2.0");
    const pending = await management.review("user", next.artifactPath, next.sha256);
    const before = management.list().generation;
    // A crash recovery re-activates the installed graph under a new revision.
    await runtime.refresh();
    expect(management.list().generation).not.toBe(before);
    await management.approve("user", pending.reviewId);
    expect(management.list().packages.map(({ binding }) => binding.sha256)).toContain(next.sha256);

    const stale = await management.review("user", artifactPath, sha256);
    const other = replacement("other-package");
    await management.approve(
      "user",
      (await management.review("user", other.artifactPath, other.sha256)).reviewId,
    );
    await expect(management.approve("user", stale.reviewId)).rejects.toThrow(
      "Plugins changed since you reviewed; review again.",
    );
  });
});

it("an in-place update of another package voids a pending review", async () => {
  await managedFixture(async ({ management, replacement }) => {
    const approve = async (artifact: { artifactPath: string; sha256: string }) =>
      management.approve(
        "user",
        (await management.review("user", artifact.artifactPath, artifact.sha256)).reviewId,
      );
    await approve(replacement("other-package"));
    const third = replacement("third-package");
    const pending = await management.review("user", third.artifactPath, third.sha256);
    // Same origin and id, new content: the reviewed graph is no longer the installed one.
    await approve(replacement("other-package", undefined, "0.2.0"));
    await expect(management.approve("user", pending.reviewId)).rejects.toThrow(
      "Plugins changed since you reviewed; review again.",
    );
  });
});

it("install review approval activates once and new admissions use the new generation", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
    expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
    const review = await management.review("user", artifactPath, sha256);
    expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
    await management.approve("user", review.reviewId);
    const record = runtime.dispatcher
      .discover({ profileId: "profile" })
      .find(({ descriptor }) => descriptor.kind === "command");
    if (!record) throw new Error("installed command missing");
    const invoke = (submissionId: string) =>
      runtime.dispatcher.invoke(
        {
          registrationId: record.registrationId,
          expectedRevision: record.revision,
        },
        {},
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "config",
          submissionId,
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: ["state.read"],
        },
      );
    expect(await invoke("first").completed).toMatchObject({
      status: "completed",
      output: { scope: { generation: management.list().generation } },
    });
    await expect(management.approve("user", review.reviewId)).rejects.toThrow(
      "This review is no longer open; review the plugin again.",
    );
    expect(runtime.dispatcher.discover({ profileId: "profile" })).toHaveLength(3);
    const other = runtime.dispatcher.discover({ profileId: "other" });
    expect(other).toHaveLength(3);
    expect(other.map((item) => item.registrationId)).not.toContain(record.registrationId);
    const profile = profiles[0];
    if (!profile) throw new Error("profile missing");
    profile.configRevision = "config-edited";
    const next = runtime.dispatcher.invoke(
      { registrationId: record.registrationId, expectedRevision: record.revision },
      {},
      {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config-edited",
        submissionId: "after-edit",
        clientId: "user",
        admittedConfig: { edited: true },
        permissionCeiling: ["state.read"],
      },
    );
    expect(await next.completed).toMatchObject({
      status: "completed",
      output: { scope: { configRevision: "config-edited" } },
    });
  });
});

it.each(["drain", "cancel"] as const)(
  "remove through management drains or cancels and reports removed (%s)",
  async (mode) => {
    await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      await commandBarrier(runtime.dispatcher);
      expect(runtime.dispatcher.discover({ profileId: "profile" })).toHaveLength(3);
      const result = management.remove("fixture", "managed", mode);
      expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
      expect(runtime.events.hasConsumers, JSON.stringify(await result)).toBe(false);
      expect(await result).toEqual({ status: "removed", remaining: [] });
      expect(runtime.events.hasConsumers).toBe(false);
      expect(management.list().packages).toEqual([]);
      expect(runtime.dispatcher.registry.discover()).toEqual([]);
    });
  },
);

it("replacement digest requires fresh approval and truthful live state follows enablement", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, replacement }) => {
    const first = await management.review("user", artifactPath, sha256);
    const installed = await management.approve("user", first.reviewId);
    expect(installed.packages[0]).toMatchObject({ state: "active", remaining: [] });
    const next = replacement();
    const review = await management.review("user", next.artifactPath, next.sha256);
    expect(management.list().generation).toBe(installed.generation);
    expect(management.list().packages[0]?.binding.sha256).toBe(sha256);
    await expect(management.approve("other", review.reviewId)).rejects.toThrow(
      "This review is no longer open; review the plugin again.",
    );
    const updated = await management.approve("user", review.reviewId);
    expect(updated.generation).not.toBe(installed.generation);
    expect(updated.packages[0]?.binding.sha256).toBe(next.sha256);
    expect(
      (await management.setEnabled("fixture", "managed", "project", false)).packages[0],
    ).toMatchObject({ state: "disabled", enabled: false, remaining: [] });
    expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
    expect(
      (await management.setEnabled("fixture", "managed", "project", true)).packages[0],
    ).toMatchObject({ state: "active", enabled: true, remaining: [] });
  });
});

it("artifact bytes changed after review cannot be approved and install nothing", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, replacement }) => {
    const review = await management.review("user", artifactPath, sha256);
    const reviewed = readFileSync(artifactPath);
    writeFileSync(artifactPath, readFileSync(replacement().artifactPath));
    await expect(management.approve("user", review.reviewId)).rejects.toThrow(
      "artifact digest mismatch",
    );
    expect(management.list().packages).toEqual([]);
    expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
    // The consumed review cannot be retried; restored bytes need a fresh review.
    writeFileSync(artifactPath, reviewed);
    await expect(management.approve("user", review.reviewId)).rejects.toThrow(
      "This review is no longer open; review the plugin again.",
    );
    const fresh = await management.review("user", artifactPath, sha256);
    expect((await management.approve("user", fresh.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });
  });
});

it("profile activation is explicit and project disable still wins", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
    const other = profiles[1];
    if (!other) throw new Error("other profile missing");
    other.packages = [];
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, "profile");
    expect(runtime.dispatcher.discover({ profileId: "profile" }).length).toBeGreaterThan(0);
    expect(runtime.dispatcher.discover({ profileId: "other" })).toEqual([]);
    other.config = {
      profileId: "other",
      sections: {
        pluginConfiguration: {
          values: {
            hostSelections: {
              tools: [{ origin: "fixture", packageId: "managed", contributionId: "status" }],
            },
          },
        },
      },
    };
    await runtime.refresh();
    expect(runtime.dispatcher.discover({ profileId: "other" })).toEqual([]);
    other.packages = [{ origin: "fixture", packageId: "managed", enabled: true }];
    await runtime.refresh();
    expect(runtime.dispatcher.discover({ profileId: "other" }).length).toBeGreaterThan(0);
    await management.setEnabled("fixture", "managed", "project", false);
    await runtime.refresh();
    expect(runtime.dispatcher.discover({ profileId: "profile" })).toEqual([]);
    expect(runtime.dispatcher.discover({ profileId: "other" })).toEqual([]);
  });
});

it("upgrade enables existing installs once for only the current profile and discloses it", async () => {
  await managedFixture(async ({ management, artifactPath, sha256, profiles }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId);
    for (const profile of profiles) profile.packages = [];
    const enabled: string[] = [];
    management.migrateProfiles("profile", (origin, packageId) => {
      profiles[0]?.packages.push({ origin, packageId, enabled: true });
      enabled.push(packageId);
    });
    management.migrateProfiles("other", () => {
      throw new Error("migration repeated");
    });
    expect(enabled).toEqual(["managed"]);
    expect(profiles[0]?.packages).toEqual([
      { origin: "fixture", packageId: "managed", enabled: true },
    ]);
    expect(profiles[1]?.packages).toEqual([]);
    expect(management.list().packages[0]?.label).toContain("enabled only for profile profile");
  });
});

it("the review says what plugins.sandbox opens to a package, from what it declares", async () => {
  await managedFixture(async ({ management, replacement }) => {
    setPluginSandbox(true);
    try {
      const label = async (overrides: Partial<PluginManifest>) => {
        const { artifactPath, sha256 } = replacement("managed", undefined, "0.1.1", overrides);
        return (await management.review("user", artifactPath, sha256)).label;
      };
      const [none, listens, prepares] = [
        await label({ requestedCapabilities: [] }),
        await label({ requestedCapabilities: [], machineUse: { listen: ["a port"] } }),
        await label({ requestedCapabilities: ["command.prepare"] }),
      ];
      expect(none).toContain(
        "sandbox: it cannot read your files, use the network, start programs, write into the workspace",
      );
      expect(listens).toContain(
        "sandbox: it can read your files except hidden folders, use the network; it cannot start programs, write into the workspace",
      );
      expect(prepares).toContain(
        "sandbox: it can read your files except hidden folders, start programs, write into the workspace; it cannot use the network",
      );
    } finally {
      setPluginSandbox(false);
    }
  });
});

it("a fresh install never carries the upgrade note and is not migrated later", async () => {
  await managedFixture(async ({ management, artifactPath, sha256 }) => {
    management.migrateProfiles("profile", () => {
      throw new Error("nothing to migrate");
    });
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId);
    management.migrateProfiles("profile", () => {
      throw new Error("migration repeated for a later install");
    });
    const label = management.list().packages[0]?.label;
    expect(label).toContain("Full user access");
    expect(label).not.toContain("Upgrade");
    // With plugins.sandbox on, an unofficial package is not described as having full access.
    setPluginSandbox(true);
    try {
      expect(management.list().packages[0]?.label).toContain("operating-system sandbox");
    } finally {
      setPluginSandbox(false);
    }
  });
});

it("installing another package leaves a running unrelated host untouched", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, profiles, replacement }) => {
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profiles.splice(1);
      const first = await management.review("user", artifactPath, sha256);
      await management.approve("user", first.reviewId, profile.profileId);
      const before = await runtime.resources();
      expect(before).toHaveLength(1);
      const started = vi.spyOn(ProcessPluginHost, "start");
      try {
        profile.packages.push({ origin: "fixture", packageId: "later", enabled: true });
        const artifact = replacement("later");
        const second = await management.review("user", artifact.artifactPath, artifact.sha256);
        await management.approve("user", second.reviewId, profile.profileId);
        expect(started.mock.calls.map(([options]) => options.instance.package.id)).toEqual([
          "later",
        ]);
        expect((await runtime.resources()).map((item) => item.packageId).toSorted()).toEqual([
          "later",
          "managed",
        ]);
      } finally {
        started.mockRestore();
      }
    },
  );
});

it("removal without uninstall retains bytes for explicit subsequent uninstall", async () => {
  await managedFixture(async ({ management, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId);
    expect(await management.remove("fixture", "managed", "drain", false)).toEqual({
      status: "removed",
      remaining: [],
    });
    expect(management.list().packages[0]).toMatchObject({ state: "disabled", enabled: false });
    expect(await management.remove("fixture", "managed", "cancel", true)).toEqual({
      status: "removed",
      remaining: [],
    });
    expect(management.list().packages).toEqual([]);
  });
});

it("uninstall keeps data for reinstall and purge waits for removal then deletes only package namespaces", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, stateDirectory, workspace }) => {
      const store = new PrivateEffectState(stateDirectory, workspace);
      const ledger = new PluginEffectLedger(
        { current: () => ({ epoch: 0, allowed: true }) },
        { "state.read": store, "state.compare-exchange": store },
        () => 0,
      );
      const scopes = [
        ["profile", "fixture", "managed", "notes"],
        ["other-profile", "fixture", "managed", "history"],
        ["profile", "fixture", "other-package", "notes"],
        ["profile", "other-origin", "managed", "notes"],
      ] as const;
      const occurrences = scopes.map(([profileId, origin, id, stateNamespace], index) =>
        ledger.issue({
          instance: {
            runtimeId: "runtime",
            instanceId: `instance-${index}`,
            profileId,
            configRevision: "config",
            generation: "generation",
            stateNamespace,
            package: { origin, id, digest: "digest", version: { major: 1, minor: 0, patch: 0 } },
          },
          operationId: null,
          runId: null,
          permissionMode: "declared",
          requestedCapabilities: ["state.read", "state.write"],
          permissionCeiling: ["state.read", "state.write"],
          deadline: 10000,
          purpose: "invocation",
          admittedConfig: {},
          registryLease: "test-lease",
        }),
      );
      const perform = (index: number, effect: Parameters<typeof ledger.admit>[0]["effect"]) => {
        const occurrenceId = occurrences[index];
        if (!occurrenceId) throw new Error("missing test occurrence");
        return ledger.execute(
          ledger.admit({
            instanceId: `instance-${index}`,
            occurrenceId,
            effect,
            remainingMs: 10000,
          }),
        );
      };
      const install = async () => {
        const review = await management.review("user", artifactPath, sha256);
        return management.approve("user", review.reviewId);
      };
      const core = join(stateDirectory, "core.json");
      writeFileSync(core, "core state");
      try {
        await install();
        for (let index = 0; index < scopes.length; index++)
          expect(
            await perform(index, {
              kind: "state.compare-exchange",
              key: "document",
              expectedRevision: null,
              value: { saved: index },
            }),
          ).toMatchObject({ status: "completed" });
        expect(management.list().packages[0]?.stateData).toEqual({
          namespaces: expect.arrayContaining([
            { profileId: "profile", namespace: "notes" },
            { profileId: "other-profile", namespace: "history" },
          ]),
          unattributed: false,
        });
        expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
          status: "removed",
          remaining: [],
        });
        const installed = await install();
        expect((await perform(0, { kind: "state.read", key: "document" })).value).toMatchObject({
          value: { saved: 0 },
        });
        const lease = runtime.generations.acquire(
          installed.generation,
          "resource",
          "retained test work",
        );
        try {
          expect(await management.remove("fixture", "managed", "cancel", true, true)).toMatchObject(
            { status: "removal-incomplete" },
          );
          expect((await perform(0, { kind: "state.read", key: "document" })).value).toMatchObject({
            value: { saved: 0 },
          });
        } finally {
          lease.release();
        }
        expect(await management.remove("fixture", "managed", "cancel", true, true)).toEqual({
          status: "removed",
          remaining: [],
        });
        for (let index = 0; index < scopes.length; index++) {
          const read = await perform(index, { kind: "state.read", key: "document" });
          expect(read.status).toBe("completed");
          expect(read.value).toMatchObject({ value: index < 2 ? null : { saved: index } });
        }
        expect(readFileSync(core, "utf8")).toBe("core state");
        expect(management.list().packages).toEqual([]);
      } finally {
        ledger.closeAll();
      }
    },
  );
});

it("client validates actual review and approval receipts without trusting injected fields", async () => {
  await managedFixture(async ({ management, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    let response: unknown = review;
    const client = pluginManagementMethods(async () => response);
    expect(await client.updatePlugin(artifactPath, sha256)).toEqual(review);
    response = { ...review, impact: { ...review.impact, authorizesInstallation: true } };
    await expect(client.reviewPlugin(artifactPath, sha256)).rejects.toThrow(
      "invalid plugin impact graph",
    );
    response = await management.approve("user", review.reviewId);
    expect(await client.listPlugins()).toEqual(response);
  });
});

it("incomplete removal remains listed with retained resources and retries without restart", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    const installed = await management.approve("user", review.reviewId);
    const lease = runtime.dispatcher.generations.acquire(
      installed.generation,
      "queued-work",
      "retained command",
    );
    try {
      const result = await management.remove("fixture", "managed", "cancel", true);
      expect(result.status).toBe("removal-incomplete");
      expect(result.remaining.length).toBeGreaterThan(0);
      expect(management.list().packages[0]).toMatchObject({
        state: "removal-incomplete",
        remaining: result.remaining,
      });
      await expect(management.review("user", artifactPath, sha256)).rejects.toThrow(
        new Error("managed is not fully removed; remove it again, then review the replacement"),
      );
    } finally {
      lease.release();
    }
    expect(await management.remove("fixture", "managed", "cancel", true)).toEqual({
      status: "removed",
      remaining: [],
    });
    expect(management.list().packages).toEqual([]);
  });
});

it("profile disable reports obsolete-host cleanup uncertainty instead of clean disabled status", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, profiles }) => {
    const started = vi.spyOn(ProcessPluginHost, "start");
    const originalShutdown = Object.getOwnPropertyDescriptor(
      ProcessPluginHost.prototype,
      "shutdown",
    )?.value as ProcessPluginHost["shutdown"] | undefined;
    if (!originalShutdown) throw new Error("shutdown implementation missing");
    const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
    const uncertain = new Map<ProcessPluginHost, "incomplete" | "unknown">();
    shutdown.mockImplementation(async function (this: ProcessPluginHost, reason) {
      // Stop the real process first, then report its cleanup as uncertain.
      const result = await originalShutdown.call(this, reason);
      const status = uncertain.get(this);
      if (status === "unknown")
        return {
          ...result,
          cleanup: {
            ...result.cleanup,
            status,
            scope: "posix-process-group-only",
            groupEmpty: null,
          },
        };
      if (status === "incomplete")
        return {
          ...result,
          cleanup: {
            ...result.cleanup,
            status,
            scope: "posix-process-group-only",
            groupEmpty: false,
          },
        };
      return result;
    });
    try {
      const review = await management.review("user", artifactPath, sha256);
      const activated = await management.approve("user", review.reviewId);
      const source = join(artifactPath, "..", "source");
      const manifestPath = join(source, "plugin-manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.identity.id = "control";
      writeFileSync(manifestPath, JSON.stringify(manifest));
      const controlPath = join(source, "..", "control.tgz");
      createSync({ cwd: source, gzip: true, file: controlPath }, [
        "plugin-manifest.json",
        "peer.mjs",
      ]);
      const digest = `sha256:${createHash("sha256").update(readFileSync(controlPath)).digest("hex")}`;
      for (const profile of profiles)
        profile.packages.push({ origin: "fixture", packageId: "control", enabled: true });
      const control = await management.review("user", controlPath, digest);
      await management.approve("user", control.reviewId);
      const bindings = started.mock.calls
        .map(([input], index) => ({ input, index }))
        .filter(
          ({ input }) =>
            input.instance.generation === activated.generation &&
            input.instance.package.id === "managed",
        );
      expect(bindings).toHaveLength(2);
      for (const [index, binding] of bindings.entries()) {
        const startedHost = started.mock.results[binding.index];
        if (!startedHost || startedHost.type !== "return") throw new Error("host did not start");
        uncertain.set(await startedHost.value, index ? "unknown" : "incomplete");
      }
      for (const profile of profiles)
        profile.packages = profile.packages.filter(({ packageId }) => packageId === "control");
      await expect(runtime.refresh()).rejects.toThrow("obsolete host cleanup");
      const failed = management
        .list()
        .packages.find(({ binding }) => binding.manifest.identity.id === "managed");
      if (!failed) throw new Error("managed package missing");
      expect(failed).toMatchObject({ state: "failed" });
      expect(failed.remaining).toEqual(
        expect.arrayContaining([
          expect.stringContaining("obsolete host cleanup incomplete"),
          expect.stringContaining("obsolete host cleanup unknown"),
        ]),
      );
      for (const failure of failed.remaining) {
        expect(failure).toContain("fixture/managed");
        expect(failure).toContain(`generation ${activated.generation}`);
      }
      expect(
        management
          .list()
          .packages.find(({ binding }) => binding.manifest.identity.id === "control"),
      ).toMatchObject({ state: "active", remaining: [] });
      // Uncertain cleanup blocks replacement without withdrawing the unaffected graph.
      const previousGraph = runtime.generations.current().graph.revision;
      const controlRegistration = runtime.dispatcher
        .discover({ profileId: "profile" })
        .find(
          ({ key, descriptor }) => key.packageId === "control" && descriptor.kind === "command",
        );
      if (!controlRegistration) throw new Error("control registration missing");
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profile.packages.push({ origin: "fixture", packageId: "managed", enabled: true });
      await expect(runtime.refresh()).rejects.toThrow("obsolete host cleanup");
      expect(
        management
          .list()
          .packages.find(({ binding }) => binding.manifest.identity.id === "managed"),
      ).toMatchObject({
        state: "failed",
        remaining: failed.remaining,
      });
      expect(runtime.generations.current().graph.revision).toBe(previousGraph);
      expect(
        runtime.dispatcher
          .discover({ profileId: "profile" })
          .some(({ key }) => key.packageId === "managed"),
      ).toBe(false);
      expect(
        runtime.dispatcher
          .discover({ profileId: "profile" })
          .find(({ registrationId }) => registrationId === controlRegistration.registrationId)?.key
          .packageId,
      ).toBe("control");
    } finally {
      shutdown.mockRestore();
      started.mockRestore();
      // The fixture's close would otherwise fail on the refusal this test provokes.
      const close = runtime.close.bind(runtime);
      runtime.close = async () => {
        await expect(close()).rejects.toThrow("obsolete host cleanup");
      };
    }
  });
});

it("lost live host is reported failed rather than enabled preference being reported active", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    expect((await management.approve("user", review.reviewId)).packages[0]?.state).toBe("active");
    await runtime.close();
    const selected = management.list().packages[0];
    expect(selected).toMatchObject({ enabled: true, state: "failed" });
    expect(selected?.remaining.length).toBeGreaterThan(0);
  });
});

it("removing the final installed package preserves ordinary core admission", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, journal, workspace }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
      expect(await management.remove("fixture", "managed", "drain")).toMatchObject({
        status: "removed",
      });
      const profiles = new ProfileDraftCatalog({
        profiles: new Map([
          [
            "profile",
            {
              status: "available",
              definition: {
                id: "profile",
                displayName: "Profile",
                revision: "saved:1",
                sections: {},
              },
            },
          ],
        ]),
        schemas: {
          authReferences: { kind: "object", fields: {} },
          appearance: { kind: "object", fields: {} },
          permissionRequests: { kind: "object", fields: {} },
          pluginConfiguration: { kind: "namespaces" },
        },
        builtin: {
          revision: "builtin:1",
          sections: {
            authReferences: {},
            appearance: {},
            permissionRequests: {},
            pluginConfiguration: {},
          },
        },
        bindings: { credential: new Set(), model: new Set() },
      });
      const owner = new RuntimeFileExecutionOwner({
        workspaceRoot: workspace,
        profiles,
        journal,
        generations: runtime.generations,
        policy: { grants: [] },
        owner: {
          requestEdit: async () => undefined,
          isRevoked: async () => false,
          isRevokedNow: () => false,
        },
      });
      const admitted = await owner.submit({
        scope: {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          clientId: "user",
          submissionId: "core-after-removal",
        },
        profileId: "profile",
        message: { text: "ordinary core submission" },
      });
      expect(admitted.status).toBe("admitted");
      if (admitted.status === "admitted") admitted.admission.generationLease?.release();
    },
  );
});

it("installation review cannot authorize a graph approved during impact inspection", async () => {
  await managedFixture(async ({ management, artifactPath, sha256, replacement, profiles }) => {
    const profile = profiles[0];
    if (!profile) throw new Error("Missing fixture profile");
    profiles.splice(1);
    profile.packages.push({ origin: "fixture", packageId: "other", enabled: true });
    const other = replacement("other");
    const barrier = new EventEmitter();
    const entered = once(barrier, "entered");
    const released = once(barrier, "released");
    const inspect = installationPlan.inspectPluginInstallation;
    let first = true;
    const inspection = vi
      .spyOn(installationPlan, "inspectPluginInstallation")
      .mockImplementation(async (...args) => {
        if (first) {
          first = false;
          barrier.emit("entered");
          await released;
        }
        return inspect(...args);
      });
    const pending = management.review("user", artifactPath, sha256);
    void pending.catch(() => undefined);
    try {
      await entered;
      const independent = await management.review("user", other.artifactPath, other.sha256);
      await management.approve("user", independent.reviewId);
      const installedGeneration = management.list().generation;
      barrier.emit("released");
      const stale = await pending;
      if (stale.impact.status !== "inspection-only") throw new Error("Missing impact disclosure");
      expect(stale.impact.declared.manifests.map((manifest) => manifest.identity.id)).toEqual([
        "managed",
      ]);
      await expect(management.approve("user", stale.reviewId)).rejects.toThrow(Error);
      expect(management.list().generation).toBe(installedGeneration);
      expect(management.list().packages.map(({ binding }) => binding.manifest.identity.id)).toEqual(
        ["other"],
      );
      const fresh = await management.review("user", artifactPath, sha256);
      if (fresh.impact.status !== "inspection-only") throw new Error("Missing refreshed impact");
      expect(
        fresh.impact.declared.manifests.map((manifest) => manifest.identity.id).toSorted(),
      ).toEqual(["managed", "other"]);
      expect(
        (await management.approve("user", fresh.reviewId)).packages
          .map(({ binding }) => binding.manifest.identity.id)
          .toSorted(),
      ).toEqual(["managed", "other"]);
    } finally {
      barrier.emit("released");
      await pending.catch(() => undefined);
      inspection.mockRestore();
    }
  });
});

it("install review reports live profile command collisions and refuses changed registry consent", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      const original = await management.review("user", artifactPath, sha256);
      await management.approve("user", original.reviewId, "profile");
      const next = replacement("neighbor");
      profiles[0]?.packages.push({ origin: "fixture", packageId: "neighbor", enabled: true });
      const neighbor = await management.review("user", next.artifactPath, next.sha256);
      const collision = {
        profileId: "profile",
        name: "status",
        owners: [
          { origin: "fixture", packageId: "neighbor", contributionId: "status" },
          { origin: "fixture", packageId: "managed", contributionId: "status" },
        ],
      };
      expect(neighbor.registry).toMatchObject({
        status: "observed",
        scope: "active-plugin-commands",
      });
      if (neighbor.registry.status !== "observed") throw new Error("live registry unavailable");
      expect(neighbor.registry.collisions, JSON.stringify(neighbor.registry)).toEqual(
        expect.arrayContaining([collision, { ...collision, profileId: "other" }]),
      );
      expect(neighbor.registry.collisions).toHaveLength(2);
      const client = pluginManagementMethods(async () => neighbor);
      expect((await client.reviewPlugin(next.artifactPath, next.sha256)).registry).toEqual(
        neighbor.registry,
      );
      // Enablement withdraws live discovery without changing the installed graph revision.
      const generation = management.list().generation;
      await management.setEnabled("fixture", "managed", "project", false);
      expect(management.list().generation).toBe(generation);
      await expect(management.approve("user", neighbor.reviewId, "profile")).rejects.toThrow(Error);
      expect(management.list().packages.map(({ binding }) => binding.manifest.identity.id)).toEqual(
        ["managed"],
      );
      const fresh = await management.review("user", next.artifactPath, next.sha256);
      expect(fresh.registry).toEqual({
        status: "observed",
        scope: "active-plugin-commands",
        collisions: [],
      });
      await management.approve("user", fresh.reviewId, "profile");
      expect(
        runtime.dispatcher
          .discover({ profileId: "profile" })
          .filter(({ descriptor }) => descriptor.kind === "command")
          .map(({ key }) => key.packageId),
      ).toEqual(["neighbor"]);
      expect(runtime.dispatcher.discover({ profileId: "other" })).toEqual([]);
      const sameOwner = await management.review("user", next.artifactPath, next.sha256);
      expect(sameOwner.registry).toEqual({
        status: "observed",
        scope: "active-plugin-commands",
        collisions: [],
      });
    },
  );
});

it("client rejects malformed live registry collision disclosure", async () => {
  await managedFixture(async ({ management, artifactPath, sha256 }) => {
    const review = await management.review("user", artifactPath, sha256);
    let response: unknown = {
      ...review,
      registry: {
        status: "observed",
        scope: "active-plugin-commands",
        collisions: [
          {
            profileId: "profile",
            name: "status",
            owners: [{ origin: "fixture", packageId: "managed" }],
          },
        ],
      },
    };
    const client = pluginManagementMethods(async () => response);
    await expect(client.reviewPlugin(artifactPath, sha256)).rejects.toThrow(Error);
    response = {
      ...review,
      registry: { status: "unavailable", scope: "active-plugin-commands", collisions: [] },
    };
    await expect(client.reviewPlugin(artifactPath, sha256)).rejects.toThrow(Error);
    response = { ...review, registry: { status: "unavailable", scope: "active-plugin-commands" } };
    expect((await client.reviewPlugin(artifactPath, sha256)).registry.status).toBe("unavailable");
    response = review;
    expect((await client.reviewPlugin(artifactPath, sha256)).registry).toEqual({
      status: "observed",
      scope: "active-plugin-commands",
      collisions: [],
    });
  });
});

it.each([true, false])(
  "installation request review fences changed profile configuration without model calls (model=%s)",
  async (modelBound) => {
    await managedFixture(async ({ workspace, artifactPath, sha256 }) => {
      const transport = vi.fn<typeof fetch>(async () => {
        throw new Error("install review attempted model transport");
      });
      const stateDirectory = join(workspace, "..", "api");
      mkdirSync(stateDirectory, { mode: 0o700 });
      const application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory: workspace,
        ...(modelBound
          ? {
              provider: {
                kind: "messages",
                label: "Offline model",
                credentialReference: "credential",
                modelReference: "model",
                selection: {
                  accountId: "account",
                  apiKey: "synthetic-key",
                  model: "fixture-model",
                },
                maxOutputTokens: 32,
                fetcher: transport,
              },
            }
          : {}),
      });
      let client: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
      try {
        const connection = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
          clientInstanceId: "request-impact",
        });
        client = connection;
        let sequence = 0;
        const call = async (method: string, params: ControlObject) => {
          const reply = parseRpcEnvelope(
            await connection.sendFrame(encodeRpcRequest(method, `impact-${++sequence}`, params)),
          );
          if (reply.kind !== "response" || !("result" in reply))
            throw new Error(`Private call refused: ${JSON.stringify(reply)}`);
          return reply.result as ControlObject;
        };
        await call("client.runtime.open", {});
        const created = await call("client.profile.create", {
          displayName: "Impact",
          starter: "General",
        });
        const result = created["result"] as ControlObject;
        const profile = result["profile"] as ControlObject;
        const profileId = profile["id"];
        if (typeof profileId !== "string") throw new Error("profile creation failed");
        await call("client.profile.select", { profileId });
        if (modelBound) {
          await call("client.profile.authReferences.select", {
            profileId,
            credentialReference: "credential",
            modelReference: "model",
          });
        }
        await call("client.profile.instructions.set", { profileId, text: "base" });
        await call("client.profile.save", { profileId });
        const peer = pluginManagementMethods(call);
        const history = async () => {
          const snapshot = (await call(
            "client.runtime.open",
            {},
          )) as unknown as PrivateRuntimeSnapshot;
          const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
          if (replay.status !== "applied") throw new Error("runtime snapshot unavailable");
          return replay.projection.submissions;
        };
        const beforeReview = await history();
        const original = await peer.reviewPlugin(artifactPath, sha256);
        expect(await history()).toEqual(beforeReview);
        expect(original.requestImpact.status, JSON.stringify(original.requestImpact)).toBe(
          modelBound ? "estimated" : "unobservable",
        );
        expect(
          original.requestImpact.status === "estimated" ? original.requestImpact.delta : null,
        ).toEqual(modelBound ? { bytes: 0, estimatedTokens: 0 } : null);
        const generation = (await peer.listPlugins()).generation;
        const nextText = "base" + "x".repeat(1000);
        await call("client.profile.instructions.set", { profileId, text: nextText });
        await call("client.profile.save", { profileId });
        await expect(peer.approvePlugin(original.reviewId)).rejects.toThrow(Error);
        expect(await peer.listPlugins()).toMatchObject({ generation, packages: [] });
        const refreshed = await peer.reviewPlugin(artifactPath, sha256);
        expect(refreshed.requestImpact.status).toBe(modelBound ? "estimated" : "unobservable");
        const changedBytes =
          original.requestImpact.status === "estimated" &&
          refreshed.requestImpact.status === "estimated"
            ? refreshed.requestImpact.after.bytes - original.requestImpact.after.bytes
            : null;
        expect(changedBytes).toBe(modelBound ? 1000 : null);
        const malformed = pluginManagementMethods(async () => ({
          ...refreshed,
          requestImpact: { ...refreshed.requestImpact, delta: { bytes: 999, estimatedTokens: 0 } },
        }));
        await expect(malformed.reviewPlugin(artifactPath, sha256)).rejects.toThrow(Error);
        const other = await call("client.profile.create", {
          displayName: "Other",
          starter: "General",
        });
        const otherId = ((other["result"] as ControlObject)["profile"] as ControlObject)["id"];
        if (typeof otherId !== "string") throw new Error("other profile creation failed");
        await call("client.profile.select", { profileId: otherId });
        await expect(peer.approvePlugin(refreshed.reviewId)).rejects.toThrow(Error);
        await call("client.profile.select", { profileId });
        const fresh = await peer.reviewPlugin(artifactPath, sha256);
        const installed = await peer.approvePlugin(fresh.reviewId);
        expect(installed.packages.map(({ binding }) => binding.manifest.identity.id)).toEqual([
          "managed",
        ]);
        expect(transport).not.toHaveBeenCalled();
      } finally {
        await client?.close();
        await application.close();
      }
    });
  },
);

it.each([false, true])(
  "uninstalling one package preserves surviving profile registrations (retained=%s)",
  async (retained) => {
    await managedFixture(
      async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
        const other = profiles[1];
        if (!other) throw new Error("other profile missing");
        other.packages = [{ origin: "fixture", packageId: "survivor", enabled: true }];
        const first = await management.review("user", artifactPath, sha256);
        await management.approve("user", first.reviewId, "profile");
        const sibling = replacement("survivor");
        const second = await management.review("user", sibling.artifactPath, sibling.sha256);
        await management.approve("user", second.reviewId, "other");
        const graph = runtime.generations.current().graph;
        const directory = graph.packages.find(
          ({ review }) => review.manifest.identity.id === "managed",
        )?.directory;
        if (!directory) throw new Error("removed artifact directory missing");
        let lease = retained
          ? runtime.generations.acquire(graph.revision, "queued-work", "retained existing graph")
          : undefined;
        try {
          const removed = await management.remove("fixture", "managed", "drain", true);
          expect(removed.status).toBe(retained ? "removal-incomplete" : "removed");
          expect(
            runtime.generations
              .current()
              .graph.packages.map(({ review }) => review.manifest.identity.id),
          ).toEqual(["survivor"]);
          expect(
            runtime.dispatcher
              .discover({ profileId: "other" })
              .filter(({ descriptor }) => descriptor.kind === "command")
              .map(({ key }) => key.packageId),
          ).toEqual(["survivor"]);
          expect(
            management
              .list()
              .packages.find(({ binding }) => binding.manifest.identity.id === "survivor")?.state,
          ).toBe("active");
          expect(existsSync(directory)).toBe(retained);
          lease?.release();
          lease = undefined;
          const finished =
            removed.status === "removal-incomplete"
              ? await management.remove("fixture", "managed", "drain", true)
              : removed;
          expect(finished).toEqual({ status: "removed", remaining: [] });
          expect(existsSync(directory)).toBe(false);
          expect(
            management.list().packages.map(({ binding }) => binding.manifest.identity.id),
          ).toEqual(["survivor"]);
        } finally {
          lease?.release();
        }
      },
    );
  },
);

it("refused survivor readiness retains the prior graph and unrelated registration", async () => {
  await managedFixture(
    async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
      const other = profiles[1];
      if (!other) throw new Error("other profile missing");
      other.packages = [{ origin: "fixture", packageId: "survivor", enabled: true }];
      await management.approve(
        "user",
        (await management.review("user", artifactPath, sha256)).reviewId,
        "profile",
      );
      const sibling = replacement("survivor");
      await management.approve(
        "user",
        (await management.review("user", sibling.artifactPath, sibling.sha256)).reviewId,
        "other",
      );
      const generation = management.list().generation;
      const before = runtime.dispatcher
        .discover({ profileId: "other" })
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!before) throw new Error("surviving command unavailable before removal");
      const profile = profiles[0];
      if (!profile) throw new Error("profile missing");
      profile.packages.push({ origin: "fixture", packageId: "survivor", enabled: true });
      const original = ProcessPluginHost.start.bind(ProcessPluginHost);
      const start = vi
        .spyOn(ProcessPluginHost, "start")
        .mockImplementation((input) =>
          input.instance.package.id === "survivor"
            ? Promise.reject(new Error("fixture survivor startup refused"))
            : original(input),
        );
      try {
        const removed = await management.remove("fixture", "managed", "drain", true);
        expect(removed.status).toBe("removal-incomplete");
        expect(management.list().generation).toBe(generation);
        expect(
          runtime.dispatcher
            .discover({ profileId: "other" })
            .find(({ descriptor }) => descriptor.kind === "command")?.registrationId,
        ).toBe(before.registrationId);
      } finally {
        start.mockRestore();
      }
      expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
        status: "removed",
        remaining: [],
      });
      expect(
        runtime.dispatcher
          .discover({ profileId: "other" })
          .filter(({ descriptor }) => descriptor.kind === "command")
          .map(({ key }) => key.packageId),
      ).toEqual(["survivor"]);
    },
  );
});

it.each(["empty", "disabled"])(
  "zero-binding survivor publication preserves durable and live selection (variant=%s)",
  async (variant) => {
    await managedFixture(
      async ({ management, runtime, profiles, artifactPath, sha256, replacement }) => {
        const other = profiles[1];
        if (!other) throw new Error("other profile missing");
        other.packages = [];
        await management.approve(
          "user",
          (await management.review("user", artifactPath, sha256)).reviewId,
          "profile",
        );
        if (variant === "disabled") {
          other.packages = [{ origin: "fixture", packageId: "survivor", enabled: false }];
          const sibling = replacement("survivor");
          await management.approve(
            "user",
            (await management.review("user", sibling.artifactPath, sibling.sha256)).reviewId,
            "other",
          );
        }
        expect(await management.remove("fixture", "managed", "drain", true)).toEqual({
          status: "removed",
          remaining: [],
        });
        const live = runtime.generations.current().graph;
        expect(live.revision).toBe(management.list().generation);
        const expected = variant === "disabled" ? ["survivor"] : [];
        expect(live.packages.map(({ review }) => review.manifest.identity.id)).toEqual(expected);
        expect(
          management.list().packages.map(({ binding }) => binding.manifest.identity.id),
        ).toEqual(expected);
        expect(runtime.dispatcher.discover({ profileId: "other" })).toEqual([]);
      },
    );
  },
);

const installReviewSkillDocument = (instructions: string) =>
  `---\nname: reader\ndescription: reader guidance\n---\n${instructions}\n`;

it("installation review refuses edited selected Skill snapshots and accepts fresh review", async () => {
  await managedFixture(async ({ workspace, artifactPath, sha256 }) => {
    const directory = join(workspace, "allowed", "reader");
    mkdirSync(directory, { recursive: true });
    const skillFile = join(directory, "SKILL.md");
    const original = "Use original reader guidance.";
    writeFileSync(skillFile, installReviewSkillDocument(original));
    const stateDirectory = join(workspace, "..", "skill-api");
    mkdirSync(stateDirectory, { mode: 0o700 });
    const transport = vi.fn<typeof fetch>(async () => {
      throw new Error("review attempted model transport");
    });
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      grants: [{ id: "skill-read", directory: "allowed", operations: ["read"] }],
      selectedSkillIds: ["reader"],
      provider: {
        kind: "messages",
        label: "Offline model",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "fixture-model" },
        maxOutputTokens: 32,
        fetcher: transport,
      },
    });
    let client: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
    try {
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      client = connection;
      let sequence = 0;
      const call = async (method: string, params: ControlObject) => {
        const reply = parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest(method, `skill-impact-${++sequence}`, params),
          ),
        );
        if (reply.kind !== "response" || !("result" in reply))
          throw new Error(`private call refused: ${JSON.stringify(reply)}`);
        return reply.result as ControlObject;
      };
      const opened = await call("client.runtime.open", {});
      const profileId = (opened["profile"] as ControlObject)["id"];
      if (typeof profileId !== "string") throw new Error("current profile missing");
      await confirmReadConsent(stateDirectory, workspace, profileId);
      const peer = pluginManagementMethods(call);
      const review = await peer.reviewPlugin(artifactPath, sha256);
      expect(review.requestImpact.status, JSON.stringify(review.requestImpact)).toBe("estimated");
      if (review.requestImpact.status !== "estimated") throw new Error(review.requestImpact.reason);
      const generation = (await peer.listPlugins()).generation;
      writeFileSync(skillFile, installReviewSkillDocument(original + "x".repeat(1000)));
      await expect(peer.approvePlugin(review.reviewId)).rejects.toThrow(Error);
      expect(await peer.listPlugins()).toMatchObject({ generation, packages: [] });
      const fresh = await peer.reviewPlugin(artifactPath, sha256);
      if (fresh.requestImpact.status !== "estimated") throw new Error(fresh.requestImpact.reason);
      expect(fresh.requestImpact.after.bytes - review.requestImpact.after.bytes).toBe(1000);
      const replacement = join(directory, "replacement.md");
      writeFileSync(replacement, installReviewSkillDocument(original + "x".repeat(1000)));
      renameSync(replacement, skillFile);
      await expect(peer.approvePlugin(fresh.reviewId)).rejects.toThrow(Error);
      const replaced = await peer.reviewPlugin(artifactPath, sha256);
      if (replaced.requestImpact.status !== "estimated")
        throw new Error(replaced.requestImpact.reason);
      expect(replaced.requestImpact.after.bytes).toBe(fresh.requestImpact.after.bytes);
      const installed = await peer.approvePlugin(replaced.reviewId);
      expect(installed.packages.map(({ binding }) => binding.manifest.identity.id)).toEqual([
        "managed",
      ]);
      expect(transport).not.toHaveBeenCalled();
    } finally {
      await client?.close();
      await application.close();
    }
  });
});
