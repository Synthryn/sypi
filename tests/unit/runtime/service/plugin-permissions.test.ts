import { pluginManagementMethods } from "../../../../packages/client/src/plugins.ts";
import { managedFixture, commandBarrier } from "../../../helpers/plugin-management-fixture.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { parsePluginApproval } from "../../../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { createHash } from "node:crypto";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { PrivatePluginManagement } from "../../../../packages/runtime/src/service/plugin-management.ts";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { InstallReceiptStore } from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import * as journalStorage from "../../../../packages/runtime/src/storage/journal.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import {
  openPrivateProfileStore,
  PrivateProfileStore,
} from "../../../../packages/runtime/src/profiles/private-store.ts";
import { workspaceProfileSelection } from "../../../../packages/runtime/src/profiles/workspace-selection.ts";
import { selectPluginTools } from "../../../../packages/runtime/src/plugins/tools.ts";
import { DEFAULT_TOOL_DEADLINES } from "../../../../packages/runtime/src/plugins/tool-deadlines.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
it.each(["readiness", "second capability", "publication"] as const)(
  "refused approval leaves permissions and profile enablement unchanged after %s failure",
  async (failure) => {
    await managedFixture(
      async ({ management, journal, profiles, artifactPath, sha256 }) => {
        const profile = profiles[0];
        if (!profile) throw new Error("profile missing");
        const configured = profile.packages[0];
        if (!configured) throw new Error("profile package missing");
        configured.enabled = false;
        const previousPackages = structuredClone(profile.packages);
        const previousAuthority = await journal.grants.read(profile.profileId);
        const review = await management.review("user", artifactPath, sha256);
        const generation = management.list().generation;
        const approve = journal.grants.approve.bind(journal.grants);
        const batch = vi.spyOn(journal.grants, "approve");
        const publication = vi.spyOn(InstallReceiptStore.prototype, "commit");
        if (failure === "publication")
          publication.mockImplementation(() => {
            throw new Error("publication injection");
          });
        const start = ProcessPluginHost.start.bind(ProcessPluginHost);
        let started = 0;
        const hosts = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
          if (failure === "readiness" && ++started === 2) throw new Error("readiness injection");
          return start(input);
        });
        if (failure === "second capability")
          batch.mockImplementation((offers, createdAt) => {
            const second = offers[1];
            if (!second) throw new Error("second capability missing");
            return approve(
              offers.map((offer, index) => (index === 1 ? { ...second, grantId: "" } : offer)),
              createdAt,
            );
          });
        try {
          await expect(
            management.approve("user", review.reviewId, profile.profileId),
          ).rejects.toThrow(
            failure === "second capability"
              ? "invalid grant authority record"
              : `${failure} injection`,
          );
          const authority = await journal.grants.read(profile.profileId);
          expect(authority.grants.filter((grant) => grant.status === "active")).toEqual(
            previousAuthority.grants,
          );
          expect(authority.grants).toHaveLength(
            failure === "publication" ? (batch.mock.calls[0]?.[0].length ?? -1) : 0,
          );
          expect(authority.epoch).toBe(
            failure === "publication" ? authority.grants.length * 2 : previousAuthority.epoch,
          );
          expect(authority.incarnation).toBe(previousAuthority.incarnation);
          expect(profile.packages).toEqual(previousPackages);
          expect(management.list().generation).toBe(generation);
          expect(batch).toHaveBeenCalledTimes(failure === "readiness" ? 0 : 1);
        } finally {
          publication.mockRestore();
          batch.mockRestore();
          hosts.mockRestore();
        }
      },
      false,
      false,
      false,
      false,
      true,
    );
  },
);
it.each(["publication cleanup", "restoration", "profile lock cleanup"] as const)(
  "production approval preserves durable enablement authority after %s failure",
  async (failure) => {
    await managedFixture(async ({ artifactPath, sha256, workspace }) => {
      await withShortStateDirectory("sypi-perm-", async (appState) => {
        const app = await startPrivateRuntimeApplication({
          stateDirectory: appState,
          workspaceDirectory: workspace,
        });
        const connection = await connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
        });
        const peer = createRemoteProfilePeer(connection);
        let profileId = "";
        let persistedEnablement = false;
        let saves = 0;
        // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
        const save = PrivateProfileStore.prototype.save;
        const persistence = vi
          .spyOn(PrivateProfileStore.prototype, "save")
          .mockImplementation(function (this: PrivateProfileStore, profile, revisions) {
            if (profile.id !== profileId) return save.call(this, profile, revisions);
            saves++;
            if (failure === "restoration" && saves === 2) throw new Error("restoration injection");
            const result = save.call(this, profile, revisions);
            if (saves === 1 && result.length === 0) {
              const saved = openPrivateProfileStore({
                stateDirectory: appState,
                workspaceDirectory: workspace,
              }).loadProfile(profileId);
              expect(saved).toMatchObject({
                status: "available",
                definition: {
                  sections: {
                    pluginConfiguration: {
                      local: {
                        hostPackages: [{ origin: "fixture", packageId: "managed", enabled: true }],
                      },
                    },
                  },
                },
              });
              persistedEnablement = true;
              if (failure === "profile lock cleanup")
                throw new Error("profile lock cleanup injection");
            }
            return result;
          });
        const cleanup = vi.spyOn(ProfileDraftCatalog.prototype, "rebaseUnchangedDrafts");
        if (failure !== "profile lock cleanup")
          cleanup.mockImplementationOnce(() => {
            throw new Error("publication cleanup injection");
          });
        let rejection: unknown;
        try {
          if (!peer.reviewPlugin || !peer.approvePlugin || !peer.listPlugins)
            throw new Error("plugin management unavailable");
          profileId = (await peer.openWorkspace()).runtime.profile.id;
          const review = await peer.reviewPlugin(artifactPath, sha256);
          try {
            await peer.approvePlugin(review.reviewId);
          } catch (error) {
            rejection = error;
          }
          expect(rejection).toBeInstanceOf(Error);
          expect(persistedEnablement).toBe(true);
          expect((await peer.listPlugins()).packages).toEqual([]);
        } finally {
          persistence.mockRestore();
          cleanup.mockRestore();
          await connection.close();
          await app.close();
        }
        const saved = openPrivateProfileStore({
          stateDirectory: appState,
          workspaceDirectory: workspace,
        }).loadProfile(profileId);
        if (saved?.status !== "available") throw new Error("saved profile missing");
        const enabled = saved.definition.sections.pluginConfiguration?.local?.["hostPackages"];
        const persisted = await openJournal(join(appState, "journal.sqlite"));
        try {
          const grants = (await persisted.grants.read(profileId)).grants.filter(
            (grant) => grant.status === "active",
          );
          expect(enabled).toEqual(
            failure === "restoration"
              ? [{ origin: "fixture", packageId: "managed", enabled: true }]
              : undefined,
          );
          expect(grants.length > 0).toBe(failure === "restoration");
          expect(grants.every((grant) => grant.selector.family === "plugin")).toBe(true);
        } finally {
          await persisted.close();
        }
        const anyMessage = expect.any(String);
        expect(rejection).toMatchObject({
          message:
            failure === "restoration"
              ? "profile restoration uncertain; approval grants retained"
              : anyMessage,
        });
      });
    });
  },
);
it.each(["ordinary", "guarded"] as const)(
  "%s profile Save reports persisted bindings when host reconciliation fails",
  async (mode) => {
    await managedFixture(async ({ artifactPath, sha256, workspace }) => {
      await withShortStateDirectory("sypi-perm-", async (appState) => {
        const app = await startPrivateRuntimeApplication({
          stateDirectory: appState,
          workspaceDirectory: workspace,
        });
        const connection = await connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
        });
        const peer = createRemoteProfilePeer(connection);
        const start = vi.spyOn(ProcessPluginHost, "start");
        try {
          if (!peer.reviewPlugin || !peer.approvePlugin || !peer.setPluginEnabled)
            throw new Error("plugin management unavailable");
          const original = (await peer.openWorkspace()).runtime.profile.id;
          const review = await peer.reviewPlugin(artifactPath, sha256);
          await peer.approvePlugin(review.reviewId);
          const created = await peer.createProfile("New binding");
          if (created.status !== "created") throw new Error("profile missing");
          const profileId = created.profile.id;
          await peer.selectProfile(profileId);
          await peer.setPluginConfigurationFollowSource(profileId, original);
          await peer.openProfileEditor(profileId);
          const guard = peer.getProfileEditorState(profileId)?.guard;
          if (!guard) throw new Error("profile guard missing");
          start.mockClear().mockRejectedValueOnce(new Error("readiness injection"));
          await expect(
            mode === "ordinary"
              ? peer.saveDraft(profileId)
              : peer.saveProfileEditor(profileId, guard),
          ).rejects.toThrow("Profile changes were saved, but plugin reconciliation failed");
          const saved = openPrivateProfileStore({
            stateDirectory: appState,
            workspaceDirectory: workspace,
          }).loadProfile(profileId);
          expect(saved).toMatchObject({
            status: "available",
            definition: {
              sections: {
                pluginConfiguration: { source: { kind: "follow", profileId: original } },
              },
            },
          });
          expect(start).toHaveBeenCalledTimes(1);
          start.mockRestore();
          expect(
            (await peer.setPluginEnabled("fixture", "managed", "profile", true)).packages[0],
          ).toMatchObject({ enabled: true, state: "active" });
        } finally {
          start.mockRestore();
          await connection.close();
          await app.close();
        }
      });
    });
  },
);
it("a refused plugin reconciliation does not fail starting or selecting a session", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-perm-", async (appState) => {
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      const start = vi.spyOn(ProcessPluginHost, "start");
      try {
        if (!peer.reviewPlugin || !peer.approvePlugin)
          throw new Error("plugin management unavailable");
        const original = (await peer.openWorkspace()).runtime.profile.id;
        const review = await peer.reviewPlugin(artifactPath, sha256);
        await peer.approvePlugin(review.reviewId);
        start.mockClear().mockRejectedValue(new Error("readiness injection"));
        const copy = await peer.saveDraftAsCopy(original, "Second session");
        if (copy.status !== "copied") throw new Error("copy missing");
        const selected = await peer.selectProfile(copy.profile.id);
        expect(selected.runtime.profile.id).toBe(copy.profile.id);
        // The hosts are started in the background, after the selection has already answered.
        await eventually(() => expect(start).toHaveBeenCalled());
      } finally {
        start.mockRestore();
        await connection.close();
        await app.close();
      }
    });
  });
});
it.each([false, true])(
  "production command and non-run observer consent (inherit-profile=%s)",
  async (inheritProfile) => {
    await managedFixture(
      async ({
        management,
        runtime,
        journal,
        artifactPath,
        sha256,
        consent,
        consentRequests,
        profiles,
      }) => {
        const review = await management.review("user", artifactPath, sha256);
        await management.approve("user", review.reviewId, "profile");
        const record = runtime.dispatcher
          .discover({ profileId: "profile" })
          .find(({ descriptor }) => descriptor.kind === "command");
        if (!record) throw new Error("command missing");
        let serial = 0;
        const invoke = (input: Parameters<PluginCommandDispatcher["invoke"]>[1]) =>
          runtime.dispatcher.invoke(
            { registrationId: record.registrationId, expectedRevision: record.revision },
            input,
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId: `consent-${++serial}`,
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: runtime.permissions({ profileId: "profile" }),
            },
          ).completed;
        await invoke({});
        const grantsBefore = (await journal.grants.read("profile")).grants;
        const [originalProfile, otherProfile] = profiles;
        if (!originalProfile || !otherProfile) throw new Error("fixture profiles missing");
        const decide = async (decision: "allow-once" | "deny", run: boolean) => {
          await eventually(() => expect(consentRequests).toHaveLength(1));
          const pending = consentRequests.shift();
          if (!pending) throw new Error("consent missing");
          expect(pending.target.execution).toMatchObject({
            profileId: "profile",
            configRevision: "config",
          });
          expect(pending.target.execution.runId === null).toBe(!run);
          expect(parsePluginApproval(pending.target.target)).toEqual(pending.target.target);
          // A later profile edit cannot transfer the admitted request's ownership.
          otherProfile.configRevision = "later-other-config";
          const displayed = await consent.offers(pending.target);
          expect(displayed.offers[0]?.risk).toContain("Write plugin state in namespace");
          await consent.decide(
            pending.target.approvalId,
            pending.target.target,
            {
              decision,
              offerId: displayed.defaultOfferId,
              expectedEpoch: displayed.epoch,
              revision: displayed.revision,
              highRiskConfirmed: false,
            },
            () => true,
          );
          pending.settle(decision === "allow-once");
        };
        for (const decision of ["allow-once", "deny"] as const) {
          const command = invoke({
            request: {
              method: "host.effect.admit",
              execute: true,
              params: {
                remainingMs: 10000,
                effect: {
                  kind: "state.compare-exchange",
                  key: decision,
                  expectedRevision: null,
                  value: "command",
                },
              },
            },
          });
          if (inheritProfile) await decide(decision, true);
          const result = await command;
          const outcome =
            inheritProfile && decision === "deny"
              ? { status: "refused", effects: "none", reason: "not-authorized" }
              : {
                  status: "completed",
                  effects: "known",
                  value: { mutation: { beforeRevision: null } },
                };
          expect(result, JSON.stringify(result)).toMatchObject({
            output: { result: [outcome, { error: "already-terminal" }] },
          });
          runtime.events.publish({
            origin: { profileId: "profile", configRevision: "config", submissionId: decision },
            admittedConfig: {},
            event: {
              phase: "config.changed",
              eventId: `observer-${decision}`,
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
          if (inheritProfile) await decide(decision, false);
          await eventually(async () => {
            const barrier = await invoke({});
            const value = expect.objectContaining({
              mutation: expect.objectContaining({
                beforeRevision: null,
                runId: null,
                operationId: null,
              }),
            });
            const observed = expect.objectContaining({
              ...outcome,
              ...("value" in outcome ? { value } : {}),
            });
            expect(barrier, JSON.stringify(barrier)).toMatchObject({
              output: {
                observations: expect.arrayContaining([
                  expect.objectContaining({
                    event: expect.objectContaining({ eventId: `observer-${decision}` }),
                    result: observed,
                  }),
                ]),
              },
            });
          });
          expect(consentRequests).toEqual([]);
        }
        expect((await journal.grants.read("profile")).grants).toEqual(grantsBefore);
        originalProfile.permissions = [];
        expect(runtime.permissions({ profileId: "profile" })).toEqual([]);
      },
      inheritProfile,
      false,
      true,
    );
  },
);
it("declared effects require current grants for the original profile and ceiling", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, journal, profiles }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, "profile");
    const invoke = async (profileId: string, submissionId: string) => {
      const record = runtime.dispatcher
        .discover({ profileId })
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!record) throw new Error("command missing");
      return runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        {
          request: {
            method: "host.effect.admit",
            params: { remainingMs: 10000, effect: { kind: "state.read", key: "control" } },
          },
        },
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId,
          configRevision: profileId === "profile" ? "config" : "other-config",
          submissionId,
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: ["state.read"],
        },
      ).completed;
    };
    const snapshot = await journal.grants.read("profile");
    expect(snapshot.grants.every(({ createdByConsentId }) => createdByConsentId.length > 0)).toBe(
      true,
    );
    expect(
      snapshot.grants
        .map(({ selector }) => (selector.family === "plugin" ? selector.capability : ""))
        .toSorted(),
    ).toEqual([...review.binding.manifest.requestedCapabilities].toSorted());
    expect((await journal.grants.read("other")).grants).toEqual([]);
    expect(await invoke("profile", "allowed")).toMatchObject({
      output: { result: { actionId: expect.any(String) } },
    });
    expect(await invoke("other", "foreign")).toMatchObject({ output: { error: "not-authorized" } });
    const profile = profiles[0];
    if (!profile) throw new Error("profile missing");
    profile.permissions = [];
    expect(await invoke("profile", "ceiling")).toMatchObject({
      output: { error: "not-authorized" },
    });
    delete profile.permissions;
    const grant = snapshot.grants.find(
      ({ selector }) => selector.family === "plugin" && selector.capability === "state.read",
    );
    if (!grant) throw new Error("state grant missing");
    await journal.grants.revoke({
      profileId: "profile",
      incarnation: snapshot.incarnation,
      expectedEpoch: snapshot.epoch,
      grantId: grant.id,
      expectedRevision: grant.revision,
      revokedAt: new Date().toISOString(),
    });
    expect(await invoke("profile", "revoked")).toMatchObject({
      output: { error: "not-authorized" },
    });
  });
});
it("admitted effects fence an original profile epoch while matching grants remain", async () => {
  await managedFixture(async ({ management, runtime, artifactPath, sha256, journal }) => {
    const review = await management.review("user", artifactPath, sha256);
    await management.approve("user", review.reviewId, "profile");
    const record = runtime.dispatcher
      .discover({ profileId: "profile" })
      .find(({ descriptor }) => descriptor.kind === "command");
    if (!record) throw new Error("command missing");
    let serial = 0;
    const invoke = (argumentsValue: Parameters<PluginCommandDispatcher["invoke"]>[1]) =>
      runtime.dispatcher.invoke(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        argumentsValue,
        {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          profileId: "profile",
          configRevision: "config",
          submissionId: `epoch-${++serial}`,
          clientId: "user",
          admittedConfig: {},
          permissionCeiling: ["state.read", "state.write"],
        },
      ).completed;
    const write = (holdEffect: string) =>
      invoke({
        request: {
          method: "host.effect.admit",
          holdEffect,
          params: {
            remainingMs: 10000,
            effect: {
              kind: "state.compare-exchange",
              key: "epoch",
              expectedRevision: null,
              value: holdEffect,
            },
          },
        },
      });
    const stale = write("stale");
    expect(await invoke({ effectBarrier: "stale" })).toMatchObject({
      output: { actionId: expect.any(String) },
    });
    const before = await journal.grants.read("profile");
    const unrelated = before.grants.find(
      ({ selector }) => selector.family === "plugin" && selector.capability === "state.read",
    );
    if (!unrelated) throw new Error("state read grant missing");
    await journal.grants.revoke({
      profileId: "profile",
      incarnation: before.incarnation,
      expectedEpoch: before.epoch,
      grantId: unrelated.id,
      expectedRevision: unrelated.revision,
      revokedAt: new Date().toISOString(),
    });
    const after = await journal.grants.read("profile");
    expect(after.epoch).toBeGreaterThan(before.epoch);
    expect(
      after.grants.find(
        ({ selector }) => selector.family === "plugin" && selector.capability === "state.write",
      )?.status,
    ).toBe("active");
    await invoke({ releaseEffect: "stale" });
    expect(await stale).toMatchObject({
      output: { result: { status: "refused", effects: "none", reason: "not-authorized" } },
    });
    const fresh = write("fresh");
    expect(await invoke({ effectBarrier: "fresh" })).toMatchObject({
      output: { actionId: expect.any(String) },
    });
    await invoke({ releaseEffect: "fresh" });
    expect(await fresh).toMatchObject({
      output: {
        result: { status: "completed", effects: "known", value: { revision: expect.any(String) } },
      },
    });
  });
});
it("trusted profile Enable and install approval persist independently across profile switches", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-perm-", async (appState) => {
      const application = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const approvals: Promise<unknown>[] = [];
      const consentPeer = createRemoteProfilePeer(connection);
      const stopConsent = connection.onFrame((frame) => {
        const notice = parseRpcEnvelope(frame);
        if (notice.kind === "notification" && notice.method === "runtime.plugin.approval.pending")
          approvals.push(
            consentPeer.decidePluginApproval(parsePluginApproval(notice.params), "allow-once"),
          );
      });
      try {
        const peer = createRemoteProfilePeer(connection);
        if (
          !peer.reviewPlugin ||
          !peer.approvePlugin ||
          !peer.listPlugins ||
          !peer.setPluginEnabled
        )
          throw new Error("plugin management unavailable");
        const a = (await peer.openWorkspace()).runtime.profile.id;
        const review = await peer.reviewPlugin(artifactPath, sha256);
        expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
          enabled: true,
          state: "active",
        });
        expect(
          (await peer.loadDraft(a)).sections.pluginConfiguration.values["hostPackages"],
        ).toEqual([{ origin: "fixture", packageId: "managed", enabled: true }]);
        const created = await peer.createProfile("Independent");
        if (created.status !== "created") throw new Error("profile missing");
        const b = created.profile.id;
        await peer.selectProfile(b);
        expect((await peer.listPlugins()).packages[0]).toMatchObject({
          enabled: false,
          state: "disabled",
        });
        expect(
          (await peer.setPluginEnabled("fixture", "managed", "profile", true)).packages[0],
        ).toMatchObject({ enabled: true, state: "active" });
        await peer.selectProfile(a);
        expect(
          (await peer.setPluginEnabled("fixture", "managed", "profile", false)).packages[0],
        ).toMatchObject({ enabled: false, state: "disabled" });
        await peer.selectProfile(b);
        expect((await peer.listPlugins()).packages[0]).toMatchObject({
          enabled: true,
          state: "active",
        });
        await peer.setPluginEnabled("fixture", "managed", "project", false);
        expect(
          (await peer.setPluginEnabled("fixture", "managed", "profile", true)).packages[0],
        ).toMatchObject({ enabled: false, state: "disabled" });
        await peer.setPluginEnabled("fixture", "managed", "project", true);
        await peer.setPluginEnabled("fixture", "managed", "profile", null);
        await peer.discardDraft(b);
        await peer.setPluginConfigurationFollowSource(b, a);
        await peer.openProfileEditor(b);
        const guard = peer.getProfileEditorState(b)?.guard;
        if (!guard) throw new Error("profile guard missing");
        expect(await peer.saveProfileEditor(b, guard)).toMatchObject({
          result: { status: "saved" },
        });
        expect((await peer.listPlugins()).packages[0]).toMatchObject({
          enabled: false,
          state: "disabled",
        });
        await peer.selectProfile(a);
        await peer.setPluginEnabled("fixture", "managed", "profile", true);
        await peer.selectProfile(b);
        expect((await peer.listPlugins()).packages[0]).toMatchObject({
          enabled: true,
          state: "active",
        });
        const inherited = await peer.createProfile("Guarded inheritance");
        if (inherited.status !== "created") throw new Error("profile missing");
        const inheritedId = inherited.profile.id;
        await peer.selectProfile(inheritedId);
        await peer.setPluginConfigurationFollowSource(inheritedId, b);
        await peer.openProfileEditor(inheritedId);
        const inheritedGuard = peer.getProfileEditorState(inheritedId)?.guard;
        if (!inheritedGuard) throw new Error("inheritance guard missing");
        expect(await peer.saveProfileEditor(inheritedId, inheritedGuard)).toMatchObject({
          result: { status: "saved" },
        });
        const plugins = createPluginClient(connection, portableContributionMode);
        for (const phase of ["saved", "copied"]) {
          let profileId = inheritedId;
          if (phase === "copied") {
            const copied = await peer.saveDraftAsCopy(inheritedId, "Enabled copy");
            if (copied.status !== "copied") throw new Error("copy missing");
            profileId = copied.profile.id;
            await peer.selectProfile(profileId);
          }
          const snapshot = await peer.openWorkspace();
          const replay = replayEventProjection(snapshot.snapshotFrame, []);
          if (replay.status !== "applied") throw new Error("invalid snapshot");
          const unsubscribe = await plugins.subscribeContributions(
            { attachmentId: phase, identity: replay.projection.identity, afterCursor: "0" },
            () => {},
            (error) => {
              throw error;
            },
          );
          const invocation = vi.spyOn(ProcessPluginHost.prototype, "invoke");
          try {
            // Hosts follow the selected session in the background, so the command arrives a moment after the switch.
            const found = await eventually(async () => {
              const { snapshot: current } = await plugins.contributionSnapshot(phase);
              const record = current.records.find((item) => item.descriptor.kind === "command");
              if (!record) throw new Error(`${phase} profile command missing`);
              return { contributions: current, command: record };
            });
            const { contributions, command } = found;
            expect(
              await plugins.invokePluginCommand({
                attachmentId: phase,
                command: {
                  registrationId: command.registrationId,
                  expectedRevision: command.revision,
                },
                submissionId: `${phase}-command`,
                profileId,
                expectedConfigRevision: contributions.configRevision,
                arguments: {},
              }),
            ).toMatchObject({ status: "admitted" });
            expect(invocation).toHaveBeenCalledTimes(1);
            expect(await invocation.mock.results[0]?.value).toMatchObject({ status: "completed" });
            await Promise.all(approvals);
          } finally {
            invocation.mockRestore();
            await unsubscribe();
          }
        }
      } finally {
        stopConsent();
        await connection.close();
        await application.close();
      }
    });
  }, true);
}, 15000);

it("project Enable retains the originating profile across an overlapping switch", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-perm-", async (appState) => {
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      let release!: () => void;
      let entered!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        entered = resolve;
      });
      // oxlint-disable-next-line typescript/unbound-method -- Apply the original receiver after the gate.
      const original = PrivatePluginManagement.prototype.setEnabled;
      const enable = vi
        .spyOn(PrivatePluginManagement.prototype, "setEnabled")
        .mockImplementation(async function (this: PrivatePluginManagement, ...args) {
          entered();
          await blocked;
          return original.apply(this, args);
        });
      try {
        const peer = createRemoteProfilePeer(connection);
        if (
          !peer.reviewPlugin ||
          !peer.approvePlugin ||
          !peer.setPluginEnabled ||
          !peer.listPlugins
        )
          throw new Error("plugin management unavailable");
        const a = (await peer.openWorkspace()).runtime.profile.id;
        const review = await peer.reviewPlugin(artifactPath, sha256);
        await peer.approvePlugin(review.reviewId);
        await peer.setPluginEnabled("fixture", "managed", "profile", false);
        const created = await peer.createProfile("B");
        if (created.status !== "created") throw new Error("profile missing");
        const changing = peer.setPluginEnabled("fixture", "managed", "project", true);
        await pending;
        await peer.selectProfile(created.profile.id);
        release();
        await changing;
        await peer.discardDraft(a);
        expect(
          (await peer.loadDraft(a)).sections.pluginConfiguration.values["hostPackages"],
        ).toEqual([{ origin: "fixture", packageId: "managed", enabled: true }]);
        expect(
          (await peer.loadDraft(created.profile.id)).sections.pluginConfiguration.values[
            "hostPackages"
          ],
        ).toBeUndefined();
        expect((await peer.listPlugins()).packages[0]).toMatchObject({ enabled: false });
      } finally {
        release();
        enable.mockRestore();
        await connection.close();
        await app.close();
      }
    });
  }, true);
});

it("upgrade migration enables the selected unbound fallback rather than the first unrelated profile", async () => {
  await managedFixture(
    async ({ management, runtime, artifactPath, sha256, workspace, stateDirectory }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
      await runtime.close();
      const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory: workspace });
      expect(
        store.create(
          { id: "a-existing", displayName: "Existing", revision: "saved", sections: {} },
          [],
        ),
      ).toEqual([]);
      workspaceProfileSelection(stateDirectory, workspace).remember("deleted-profile");
      const app = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory: workspace,
      });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      try {
        const peer = createRemoteProfilePeer(connection);
        if (!peer.listPlugins) throw new Error("plugin management unavailable");
        const opened = await peer.openWorkspace();
        expect(opened.onboarding).toBe("profile-deleted");
        expect(opened.runtime.profile.id).not.toBe("a-existing");
        expect(
          (await peer.loadDraft(opened.runtime.profile.id)).sections.pluginConfiguration.values[
            "hostPackages"
          ],
        ).toEqual([{ origin: "fixture", packageId: "managed", enabled: true }]);
        expect(
          (await peer.loadDraft("a-existing")).sections.pluginConfiguration.values["hostPackages"],
        ).toBeUndefined();
        expect((await peer.listPlugins()).packages[0]).toMatchObject({
          enabled: true,
          state: "active",
        });
      } finally {
        await connection.close();
        await app.close();
      }
    },
    true,
  );
});

type RetainingHost = {
  retainOccurrence: () => void;
  tick: () => void;
  core: { occurrences: Map<string, { deadline: number }> };
};

it("profile refresh retains pending parent tools and child bindings while retiring obsolete hosts", async () => {
  await managedFixture(
    async ({
      management,
      runtime,
      artifactPath,
      sha256,
      profiles,
      journal,
      consent,
      workspace,
    }) => {
      const other = profiles[1];
      if (!other) throw new Error("other profile missing");
      other.packages = [];
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId, "profile");
      const record = runtime.dispatcher
        .discover({ profileId: "profile" })
        .find((item) => item.descriptor.kind === "tool");
      if (!record || record.descriptor.kind !== "tool") throw new Error("tool missing");
      const reference = { registrationId: record.registrationId, revision: record.revision };
      const owner = {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        profileId: "profile",
        configRevision: "config",
        submissionId: "parent",
        clientId: "user",
        admittedConfig: {},
        permissionCeiling: [],
      };
      const scope = {
        ...owner.identity,
        profileId: "profile",
        configRevision: "config",
        generation: record.key.generation,
        runId: "parent",
        operationId: "parent",
      };
      const releaseParent = runtime.dispatcher.retainCustomizationRun(
        "parent",
        { profileId: "profile" },
        [reference],
      );
      let releaseChild: (() => void) | undefined;
      let release!: () => void;
      let entered!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const snapshot = await journal.grants.read("profile");
      const offer = {
        approvalId: "tool-grant",
        consentId: "tool-grant",
        profileId: "profile",
        workspaceId: workspace,
        incarnation: snapshot.incarnation,
        expectedEpoch: snapshot.epoch,
        userOrigin: "user",
        executionId: "tool-grant",
        configRevision: "config",
        operationDigest: "tool",
        riskRevision: "tool",
        scope: { kind: "workspace" as const, workspaceId: workspace },
        selector: {
          family: "plugin" as const,
          origin: "fixture",
          packageId: "managed",
          digest: record.package.digest,
          capability: "tool.invoke",
          namespace: "managed",
          targetId: "inspect",
          destinationId: "none",
          revision: createHash("sha256")
            .update(JSON.stringify([record.package.digest, record.descriptor]))
            .digest("hex"),
        },
        grantId: "tool-grant",
        highRiskConfirmed: true,
      };
      await journal.grants.offer(offer);
      await journal.grants.resolve(offer, "workspace", new Date().toISOString());
      runtime.dispatcher.bindToolConsent(consent.enforcement, async () => false);
      const capture = consent.enforcement.capture.bind(consent.enforcement);
      const capturing = vi
        .spyOn(consent.enforcement, "capture")
        .mockImplementationOnce(async (...args) => {
          entered();
          await blocked;
          return capture(...args);
        });
      const started = vi.spyOn(ProcessPluginHost, "start");
      runtime.dispatcher.setToolDeadlines({
        ...DEFAULT_TOOL_DEADLINES,
        toolMs: 600_000,
        userWaitMs: 600_000,
      });
      const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
      const observations = vi.spyOn(ProcessPluginHost.prototype, "observe");
      const retaining = vi.spyOn(
        ProcessPluginHost.prototype as unknown as RetainingHost,
        "retainOccurrence",
      );
      try {
        const [tool] = selectPluginTools({
          dispatcher: runtime.dispatcher,
          selectors: [{ origin: "fixture", packageId: "managed", contributionId: "inspect" }],
          scope,
          owner,
        });
        if (!tool) throw new Error("parent tool missing");
        const invocation = tool.invoke({});
        await pending;
        other.packages = [{ origin: "fixture", packageId: "managed", enabled: true }];
        await runtime.refresh();
        expect(tool.authorizeInvocation()).toBe(true);
        releaseChild = runtime.dispatcher.retainCustomizationRun(
          "child",
          { profileId: "profile" },
          [reference],
          undefined,
          "parent",
        );
        const [childTool] = selectPluginTools({
          dispatcher: runtime.dispatcher,
          selectors: [tool.plugin.key],
          bindings: [reference],
          scope: { ...scope, runId: "child" },
          owner: { ...owner, submissionId: "child" },
        });
        if (!childTool) throw new Error("child tool missing");
        expect(await childTool.invoke({})).toMatchObject({
          status: "completed",
          output: { marker: "executed" },
        });
        release();
        expect(await invocation).toMatchObject({
          status: "completed",
          output: { marker: "executed" },
        });
        releaseChild();
        releaseChild = undefined;
        releaseParent();
        for (let index = 0; index < 3; index++) await runtime.refresh();
        // Completed tool occurrences retain effect authority until their deadline: end it now.
        for (const host of new Set(retaining.mock.contexts as unknown as RetainingHost[])) {
          for (const occurrence of host.core.occurrences.values()) occurrence.deadline = 0;
          host.tick();
        }
        await eventually(() =>
          expect(shutdown.mock.calls.length).toBe(started.mock.calls.length - 1),
        );
        await Promise.all(shutdown.mock.results.map(({ value }) => value));
        const eventId = "one-current-delivery";
        runtime.events.publish({
          origin: { profileId: "profile", configRevision: "config", submissionId: null },
          admittedConfig: {},
          event: {
            eventId,
            revision: "1",
            phase: "config.changed",
            context: {
              kind: "configuration",
              runtimeId: "runtime",
              profileId: "profile",
              configRevision: "config",
            },
            relatedId: null,
            outcome: "completed",
            subject: { kind: "none" },
          },
        });
        await commandBarrier(runtime.dispatcher);
        await eventually(() =>
          expect(
            observations.mock.calls.filter(([params]) => params.event.eventId === eventId),
          ).toHaveLength(1),
        );
        await Promise.all(observations.mock.results.map(({ value }) => value));
        expect(runtime.generations.drainStatus(scope.generation).retired).toBe(true);
      } finally {
        release();
        releaseChild?.();
        releaseParent();
        capturing.mockRestore();
        started.mockRestore();
        shutdown.mockRestore();
        retaining.mockRestore();
        observations.mockRestore();
      }
    },
    false,
    false,
    true,
    true,
  );
}, 15000);

it("production admission retains frozen tools while another profile enables before queue transfer", async () => {
  await managedFixture(
    async ({ artifactPath, sha256, workspace, replacement }) => {
      await withShortStateDirectory("sypi-perm-", async (appState) => {
        const store = openPrivateProfileStore({
          stateDirectory: appState,
          workspaceDirectory: workspace,
        });
        for (const id of ["profile", "other"]) {
          expect(
            store.create(
              {
                id,
                displayName: id,
                revision: "saved",
                sections: {
                  authReferences: {
                    local: { credentialReference: "credential", modelReference: "model" },
                  },
                  pluginConfiguration: {
                    local: {
                      hostPackages: [
                        { origin: "fixture", packageId: "managed", enabled: id === "profile" },
                      ],
                      hostSelections: {
                        loop: { kind: "core" },
                        tools: [
                          { origin: "fixture", packageId: "managed", contributionId: "inspect" },
                        ],
                      },
                    },
                  },
                },
              },
              [],
            ),
          ).toEqual([]);
        }
        workspaceProfileSelection(appState, workspace).remember("profile");
        let entered!: () => void;
        let release!: () => void;
        const pending = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const blocked = new Promise<void>((resolve) => {
          release = resolve;
        });
        let pinnedGeneration: string | undefined;
        const originalOpen = openJournal;
        const open = vi.spyOn(journalStorage, "openJournal").mockImplementation(async (...args) => {
          const journal = await originalOpen(...args);
          const admit = journal.admit.bind(journal);
          vi.spyOn(journal, "admit").mockImplementation(async (request) => {
            const result = await admit(request);
            if (request.scope.submissionId === "during-admission") {
              const execution = request.enqueue?.frozenSelection?.execution as ControlObject;
              pinnedGeneration = (execution["executionIdentity"] as ControlObject)[
                "generation"
              ] as string;
              entered();
              await blocked;
            }
            return result;
          });
          return journal;
        });
        const requests: ControlObject[] = [];
        const app = await startPrivateRuntimeApplication({
          stateDirectory: appState,
          workspaceDirectory: workspace,
          provider: {
            kind: "messages",
            label: "Offline",
            credentialReference: "credential",
            modelReference: "model",
            selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
            maxOutputTokens: 32,
            fetcher: async (_url, init) => {
              if (typeof init?.body !== "string") throw new Error("missing provider request");
              const body = JSON.parse(init.body) as ControlObject;
              requests.push(body);
              const tool = (body["tools"] as ControlObject[]).find(
                (item) => item["description"] === "Inspect",
              );
              expect(tool).toBeDefined();
              const events = [
                {
                  type: "message_start",
                  message: {
                    id: "message",
                    type: "message",
                    role: "assistant",
                    model: "synthetic-model",
                    content: [],
                    usage: { input_tokens: 1, output_tokens: 0 },
                  },
                },
                ...(requests.length % 2 === 1
                  ? [
                      {
                        type: "content_block_start",
                        index: 0,
                        content_block: {
                          type: "tool_use",
                          id: "inspect-call",
                          name: tool?.["name"],
                          input: {},
                        },
                      },
                      {
                        type: "content_block_delta",
                        index: 0,
                        delta: { type: "input_json_delta", partial_json: "{}" },
                      },
                      { type: "content_block_stop", index: 0 },
                    ]
                  : [
                      {
                        type: "content_block_start",
                        index: 0,
                        content_block: { type: "text", text: "" },
                      },
                      {
                        type: "content_block_delta",
                        index: 0,
                        delta: { type: "text_delta", text: "Done." },
                      },
                      { type: "content_block_stop", index: 0 },
                    ]),
                {
                  type: "message_delta",
                  delta: {
                    stop_reason: requests.length % 2 === 1 ? "tool_use" : "end_turn",
                    stop_sequence: null,
                  },
                  usage: { output_tokens: 1 },
                },
                { type: "message_stop" },
              ];
              return new Response(
                events
                  .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
                  .join(""),
                { headers: { "content-type": "text/event-stream" } },
              );
            },
          },
        });
        const client = await connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
          clientInstanceId: "admitting",
        });
        const otherClient = await connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
          clientInstanceId: "enabling",
        });
        const peer = createRemoteProfilePeer(client);
        const otherPeer = createRemoteProfilePeer(otherClient);
        const shutdown = vi.spyOn(ProcessPluginHost.prototype, "shutdown");
        const observations = vi.spyOn(ProcessPluginHost.prototype, "observe");
        const invocations = vi.spyOn(ProcessPluginHost.prototype, "invoke");
        const approvals: Promise<unknown>[] = [];
        const detach = peer.onPluginApproval((approval) => {
          approvals.push(peer.decidePluginApproval(approval, "allow-once"));
        });
        try {
          if (!peer.reviewPlugin || !peer.approvePlugin || !otherPeer.setPluginEnabled)
            throw new Error("plugin management unavailable");
          await peer.openWorkspace();
          const review = await peer.reviewPlugin(artifactPath, sha256);
          await peer.approvePlugin(review.reviewId);
          await otherPeer.openWorkspace();
          const opened = await peer.openWorkspace();
          const terminal = notification(client, "runtime.session.terminal");
          const submitting = client.sendFrame(
            encodeRpcRequest("client.session.submit", "submit", {
              sequenceId: "during-admission",
              selectionRevision: opened.runtime.selectionRevision,
              payload: { text: "Use the frozen inspect tool" },
            }),
          );
          await pending;
          await otherPeer.selectProfile("other");
          shutdown.mockClear();
          const enabled = await otherPeer.setPluginEnabled("fixture", "managed", "profile", true);
          expect(pinnedGeneration).toBeTypeOf("string");
          // The other profile's host joins the generation the admission pinned; nothing is replaced.
          expect(enabled.generation).toBe(pinnedGeneration);
          expect(shutdown).not.toHaveBeenCalled();
          release();
          expect(parseRpcEnvelope(await submitting)).toMatchObject({
            result: { status: "admitted" },
          });
          const settled = await terminal;
          expect(settled, JSON.stringify({ settled, requests })).toMatchObject({
            params: { status: "completed" },
          });
          await Promise.all(approvals);
          expect(requests).toHaveLength(2);
          const messages = requests[1]?.["messages"] as ControlObject[];
          const blocks = messages.flatMap((message) =>
            Array.isArray(message["content"]) ? message["content"] : [],
          ) as ControlObject[];
          const result = blocks.find((block) => block["tool_use_id"] === "inspect-call");
          expect(result?.["is_error"]).not.toBe(true);
          expect(JSON.parse(result?.["content"] as string)).toMatchObject({
            status: "completed",
            operation: "plugin-tool",
            value: { marker: "executed" },
          });
          // The admitted host is still selected after adding the other profile's binding.
          expect(shutdown).not.toHaveBeenCalled();
          const originalScope = invocations.mock.calls.find(
            ([, , handler]) => handler.id === "inspect",
          )?.[1];
          if (!originalScope) throw new Error("original tool invocation missing");
          const originalInstance = observations.mock.calls.find(
            ([params]) =>
              params.event.context.kind === "operation" &&
              params.event.context.scope.runId === originalScope.runId,
          )?.[0].instanceId;
          if (!originalInstance) throw new Error("original observer missing");
          const freshTurn = async (id: string, generation: string, retained: boolean) => {
            const freshWorkspace = await peer.openWorkspace();
            const freshTerminal = notification(client, "runtime.session.terminal");
            const requestOffset = requests.length;
            const observationOffset = observations.mock.calls.length;
            expect(
              parseRpcEnvelope(
                await client.sendFrame(
                  encodeRpcRequest("client.session.submit", id, {
                    sequenceId: id,
                    selectionRevision: freshWorkspace.runtime.selectionRevision,
                    payload: { text: "Use the selected inspect tool after reconciliation" },
                  }),
                ),
              ),
            ).toMatchObject({ result: { status: "admitted" } });
            expect(await freshTerminal).toMatchObject({ params: { status: "completed" } });
            await Promise.all(approvals);
            expect(requests).toHaveLength(requestOffset + 2);
            const freshMessages = requests[requestOffset + 1]?.["messages"] as ControlObject[];
            const freshBlocks = freshMessages.flatMap((message) =>
              Array.isArray(message["content"]) ? message["content"] : [],
            ) as ControlObject[];
            const freshResult = freshBlocks.find(
              (block) => block["tool_use_id"] === "inspect-call",
            );
            expect(freshResult?.["is_error"]).not.toBe(true);
            expect(JSON.parse(freshResult?.["content"] as string)).toMatchObject({
              status: "completed",
              operation: "plugin-tool",
              value: { marker: "executed" },
            });
            await eventually(() => {
              const deliveries = observations.mock.calls
                .slice(observationOffset)
                .map(([params]) => params);
              const terminalDeliveries = deliveries.filter(
                (params) =>
                  params.event.phase === "run.settled" &&
                  params.event.context.kind === "operation" &&
                  params.event.context.scope.generation === generation,
              );
              expect(terminalDeliveries).toHaveLength(1);
              expect(terminalDeliveries[0]?.instanceId === originalInstance).toBe(retained);
            });
            return observationOffset;
          };
          // Selecting the profile again moves plugin hosting, so a new admission captures the newer
          // generation, whose selected host still belongs to the first one.
          await peer.selectProfile("profile");
          const reselected = await peer.listPlugins?.();
          if (!reselected) throw new Error("plugin management unavailable");
          await freshTurn("after-reconciliation", reselected.generation, true);
          const update = replacement();
          const next = await peer.reviewPlugin(update.artifactPath, update.sha256);
          const replaced = await peer.approvePlugin(next.reviewId);
          const offset = await freshTurn("after-replacement", replaced.generation, false);
          expect(
            observations.mock.calls.slice(offset).map(([params]) => params.instanceId),
          ).not.toContain(originalInstance);
          expect(
            invocations.mock.calls
              .filter(([, , handler]) => handler.id === "inspect")
              .map(([, scope]) => scope.generation),
          ).toEqual([originalScope.generation, originalScope.generation, replaced.generation]);
        } finally {
          release();
          detach();
          await app.waitForActiveDispatches();
          await Promise.allSettled(approvals);
          await client.close();
          await otherClient.close();
          await app.close();
          open.mockRestore();
          shutdown.mockRestore();
          observations.mockRestore();
          invocations.mockRestore();
        }
      });
    },
    true,
    false,
    false,
    true,
  );
}, 15000);
it.each(["drain", "cancel"] as const)(
  "public client controls a draining non-concurrent update (%s)",
  async (mode) => {
    await managedFixture(
      async ({ management, runtime, artifactPath, sha256, replacement, profiles }) => {
        profiles.splice(1);
        const peer = pluginManagementMethods(async (method, params) => {
          if (method === "client.plugins.list") return management.list();
          if (method === "client.plugins.review")
            return management.review(
              "user",
              params["artifactPath"] as string,
              params["sha256"] as string,
            );
          if (method === "client.plugins.approve")
            return management.approve("user", params["reviewId"] as string, "profile");
          if (method === "client.plugins.update.settle")
            return management.settleUpdate(
              params["origin"] as string,
              params["packageId"] as string,
              params["mode"] as "drain" | "cancel",
              "user",
              "profile",
            );
          throw new Error(`unexpected method ${method}`);
        });
        const initial = await peer.reviewPlugin(artifactPath, sha256);
        await peer.approvePlugin(initial.reviewId);
        const record = runtime.dispatcher
          .discover({ profileId: "profile" })
          .find(({ descriptor }) => descriptor.kind === "command");
        if (!record) throw new Error("command missing");
        const started = vi.spyOn(ProcessPluginHost.prototype, "invoke");
        const invoke = (
          arguments_: Parameters<PluginCommandDispatcher["invoke"]>[1],
          submissionId: string,
        ) =>
          runtime.dispatcher.invoke(
            { registrationId: record.registrationId, expectedRevision: record.revision },
            arguments_,
            {
              identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
              profileId: "profile",
              configRevision: "config",
              submissionId,
              clientId: "user",
              admittedConfig: {},
              permissionCeiling: ["state.write"],
            },
          ).completed;
        const work = invoke(
          {
            request: {
              method: "host.effect.admit",
              holdEffect: "update",
              params: {
                remainingMs: 10000,
                effect: {
                  kind: "state.compare-exchange",
                  key: "update",
                  expectedRevision: null,
                  value: "late",
                },
              },
            },
          },
          "held",
        );
        await Promise.race([
          invoke({ effectBarrier: "update" }, "barrier"),
          work.then((result) => {
            throw new Error(`held operation settled before barrier: ${JSON.stringify(result)}`);
          }),
        ]);
        const scope = started.mock.calls[0]?.[1];
        const oldHost = started.mock.contexts[0] as ProcessPluginHost | undefined;
        if (!scope || !oldHost) throw new Error("held host missing");
        const artifact = replacement("managed", { schema: 1, concurrentGenerationWrites: false });
        let activationFinished = false;
        const review = await peer.updatePlugin(artifact.artifactPath, artifact.sha256);
        expect((await peer.listPlugins()).packages[0]?.update?.state).toBe("staged");
        let activated = false;
        const approval = peer
          .approvePlugin(review.reviewId)
          .then((result) => {
            activated = true;
            return result;
          })
          .finally(() => {
            activationFinished = true;
          });
        // A failed assertion abandons `approval`; fixture teardown then rejects it, which must not
        // surface as a second, unrelated error. The success path still awaits it below.
        approval.catch(() => undefined);
        try {
          await eventually(async () =>
            expect((await peer.listPlugins()).packages[0]?.update).toMatchObject({
              state: "draining",
              runs: 1,
              writers: 1,
            }),
          );
          expect((await peer.listPlugins()).packages[0]?.update?.runs).toBe(1);
          await expect(
            management.settleUpdate("fixture", "managed", "cancel", "other", "profile"),
          ).rejects.toThrow("update was started in another window; finish it there.");
          await expect(
            management.settleUpdate("fixture", "managed", "cancel", "user", "other"),
          ).rejects.toThrow("update was started under another profile; switch to it to finish.");
          const staged = await management.review("other", artifact.artifactPath, artifact.sha256);
          expect(staged.reviewId).toBeTypeOf("string");
          expect(management.list().packages[0]?.update?.state).toBe("draining");
          expect(activated).toBe(false);
          let settled = false;
          const settling = peer.settlePluginUpdate("fixture", "managed", mode).then(() => {
            settled = true;
            return undefined;
          });
          let settledWhileHeld = false;
          if (mode === "drain") {
            const status = { id: "status", inputContract: "json-v1", outputContract: "json-v1" };
            // A full host round trip: a settle that did not wait for the held work would be done.
            await oldHost.invoke("probe-update", scope, status, {
              arguments: { effectBarrier: "update" },
            });
            settledWhileHeld = settled;
            await oldHost.invoke("release-update", scope, status, {
              arguments: { releaseEffect: "update" },
            });
          }
          expect(settledWhileHeld).toBe(false);
          await eventually(() =>
            expect(
              activationFinished,
              "replacement activation after retained effect leases expire",
            ).toBe(true),
          );
          await settling;
          const result = await approval;
          expect(result.packages[0]).toMatchObject({
            binding: { sha256: artifact.sha256 },
            state: "active",
            update: { state: "done", runs: 0, writers: 0 },
          });
          expect(await work).toMatchObject({
            status: mode === "drain" ? "completed" : "cancelled",
          });
        } finally {
          started.mockRestore();
        }
      },
    );
  },
  15000,
);
