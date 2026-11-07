import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { UIActionContext } from "sytui";
import type { UIActionHandler } from "@sytui/jsx";
import { createElement } from "react";
import { dispatchRefused, renderNodeSpied } from "../../../../tests/helpers/action-spy.ts";
import {
  encodeRpcNotification,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import {
  PluginCommandDispatcher,
  pluginConsentPreparation,
} from "../../../../packages/runtime/src/plugins/dispatch.ts";
import {
  PluginEffectLedger,
  type EffectAuthority,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { createClientWorkspace } from "../app/client-app.tsx";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

for (const presentationMode of ["full", "minimal"] as const) {
  for (const decision of ["allow-once", "deny"] as const) {
    void test(
      `plugin consent ${presentationMode} ${decision} executes only the approved effect and fences stale controls`,
      { timeout: 60000 },
      async () => {
        if (presentationMode === "minimal") await prepareMinimalPresentation();
        // The default macOS TMPDIR overflows the private socket path limit.
        const root = realpathSync(mkdtempSync(join("/tmp", "sypi-plugin-consent-ui-")));
        const stateDirectory = join(root, "state");
        const workspaceDirectory = join(root, "workspace");
        mkdirSync(stateDirectory, { mode: 0o700 });
        mkdirSync(workspaceDirectory);
        let prepare!: NonNullable<EffectAuthority["prepare"]>;
        const application = await startPrivateRuntimeApplication({
          stateDirectory,
          workspaceDirectory,
          pluginRoute: {
            dispatcher: new PluginCommandDispatcher(
              new ContributionRegistry("consent", portableContributionMode),
              new PluginGenerationRegistry(),
            ),
            events: new PluginEventPublisher(),
            authenticateAttachment: () => false,
            permissions: () => [],
            bindConsent(grants, request) {
              prepare = pluginConsentPreparation(grants, request);
            },
          },
        });
        const connection = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        });
        const peer = createRemoteProfilePeer(connection);
        const initial = await peer.openWorkspace();
        let lostResponse = true;
        let loads = 0;
        let attempts = 0;
        const workspace = createClientWorkspace({
          initialSnapshot: initial.runtime,
          initialSnapshotFrame: initial.snapshotFrame,
          profilePeer: peer,
          pluginPeer: {
            getPluginApprovalOffers: async (approval) => {
              const offers = await peer.getPluginApprovalOffers(approval);
              loads++;
              return offers;
            },
            decidePluginApproval: async (approval, choice, displayed) => {
              attempts++;
              if (lostResponse) {
                lostResponse = false;
                throw new Error("decision response lost before commit");
              }
              await peer.decidePluginApproval(approval, choice, displayed);
            },
          },
          presentationMode,
          requestResync: (reason) => assert.fail(reason),
          sendFrame: async (frame) => {
            await connection.sendFrame(frame);
          },
        });
        const captured: UIActionContext[] = [];
        let hold = true;
        let realActivate: UIActionHandler | undefined;
        const { renderer } = renderNodeSpied(
          createElement(workspace.Frame),
          { viewport: { columns: 110, rows: 40 }, actions: workspace.actions },
          (commandId, handler) =>
            !commandId.startsWith("consent.plugin:")
              ? handler
              : (context) => {
                  realActivate = handler;
                  captured.push(context);
                  if (!hold) return handler(context);
                },
        );
        /** The mounted consent control's own handler, replayed with a captured native route. */
        const activate = (context: UIActionContext) => {
          if (!realActivate) throw new Error("consent control is not mounted");
          return realActivate(context);
        };
        const settlements: unknown[] = [];
        const unsubscribe = connection.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (
            envelope.kind === "notification" &&
            envelope.method === "runtime.plugin.approval.resolved"
          )
            settlements.push(JSON.parse(JSON.stringify(envelope.params)));
          workspace.receiveNotification(frame);
        });
        let notice!: (approval: PluginApproval) => void;
        const detach = peer.onPluginApproval((approval) => notice(approval));
        let effects = 0;
        const ledger = new PluginEffectLedger(
          { prepare, current: () => ({ epoch: 0, allowed: true }) },
          {
            "network.request": {
              capMs: 120_000,
              async prepare() {
                return {
                  async dispatch() {
                    effects++;
                    return { statusCode: 200, body: "controlled" };
                  },
                  release() {},
                };
              },
            },
          },
        );
        const action = () => {
          const occurrenceId = ledger.issue({
            instance: {
              runtimeId: "runtime",
              instanceId: "fixture",
              profileId: initial.runtime.profile.id,
              configRevision: "config",
              generation: "generation",
              stateNamespace: "private",
              package: {
                origin: "local",
                id: "consent-fixture",
                digest: "reviewed-digest",
                version: { major: 1, minor: 0, patch: 0 },
              },
            },
            operationId: "operation",
            runId: "observer-run",
            permissionMode: "inherit-profile",
            requestedCapabilities: [],
            permissionCeiling: ["network.request"],
            deadline: performance.now() + 120_000,
            purpose: "observation",
            admittedConfig: {},
            registryLease: "lease",
          });
          return ledger.admit({
            instanceId: "fixture",
            occurrenceId,
            remainingMs: 120_000,
            effect: {
              kind: "network.request",
              destinationId: "reviewed-destination",
              destinationRevision: "1",
              method: "POST",
              headers: {},
              body: "fixture",
            },
          });
        };
        const click = async (name: string) => {
          assert.ok(
            (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
          );
          assert.ok((await renderer.user.idle()).ok);
        };
        const ready = () =>
          waitForNativeWorkspace(
            workspace,
            renderer,
            () => Boolean(renderer.screen.queryByRole("button", { name: "Deny" })),
            "plugin consent controls",
          );
        try {
          const pending = new Promise<PluginApproval>((resolve) => {
            notice = resolve;
          });
          const effect = ledger.execute(action());
          const firstApproval = await pending;
          const overlappingNotice = new Promise<PluginApproval>((resolve) => {
            notice = resolve;
          });
          const overlappingEffect = ledger.execute(action());
          const overlappingApproval = await overlappingNotice;
          workspace.receiveNotification(
            encodeRpcNotification(
              "runtime.plugin.approval.pending",
              overlappingApproval as unknown as ControlObject,
            ),
          );
          workspace.receiveNotification(
            encodeRpcNotification("runtime.session.terminal", {
              identity: { ...initial.runtime.projection.identity },
              execution: { ...firstApproval.execution },
              submissionId: "observer-submission",
              status: "completed",
              snapshot: {},
              text: "Core run finished",
            }),
          );
          await ready();
          assert.equal(effects, 0);
          assert.match(renderer.screen.captureText(), /Host-owned plugin approval/u);
          assert.match(renderer.screen.captureText(), /consent-fixture/u);
          assert.match(renderer.screen.captureText(), /network.request/u);
          assert.match(renderer.screen.captureText(), /reviewed-destination/u);
          for (const name of [
            "Deny",
            "Allow Once — this operation only",
            `Always allow for this Workspace — ${workspaceDirectory}`,
            "Always Allow — this profile in all workspaces",
          ]) {
            assert.ok(renderer.screen.getByRole("button", { name }));
          }
          hold = false;
          await click("Always Allow — this profile in all workspaces");
          assert.match(renderer.screen.captureText(), /HIGH RISK/u);
          assert.equal(effects, 0);
          assert.equal(attempts, 0);
          await click("Cancel persistent grant");
          hold = true;
          const label = decision === "deny" ? "Deny" : "Allow Once — this operation only";
          await click(label);
          const stale = captured.at(-1);
          assert.ok(stale);
          hold = false;
          await activate(stale);
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () => loads === 2 && Boolean(renderer.screen.queryByRole("button", { name: "Deny" })),
            "trusted plugin offer reload",
          );
          await dispatchRefused(
            () => activate(stale),
            () => [attempts, effects],
          );
          assert.equal(attempts, 1, "lost-response controls cannot replay");
          await click(label);
          const result = await effect;
          assert.equal(result.status, decision === "deny" ? "refused" : "completed");
          assert.equal(effects, decision === "deny" ? 0 : 1);
          await ready();
          await click("Allow Once — this operation only");
          assert.equal((await overlappingEffect).status, "completed");
          assert.equal(effects, decision === "deny" ? 1 : 2);
          await renderer.user.idle();
          assert.doesNotMatch(renderer.screen.captureText(), /Host-owned plugin approval/u);
          const nextNotice = new Promise<PluginApproval>((resolve) => {
            notice = resolve;
          });
          const nextEffect = ledger.execute(action());
          const nextApproval = await nextNotice;
          await ready();
          await dispatchRefused(
            () => activate(stale),
            () => [attempts, effects],
          );
          assert.equal(effects, decision === "deny" ? 1 : 2);
          await peer.decidePluginApproval(nextApproval, "deny");
          assert.equal((await nextEffect).status, "refused");
          assert.equal(effects, decision === "deny" ? 1 : 2);
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () => !renderer.screen.captureText().includes("Host-owned plugin approval"),
            "trusted resolution from another consumer",
          );
          assert.deepEqual(
            settlements,
            (
              [
                [firstApproval, decision === "deny" ? "denied" : "approved"],
                [overlappingApproval, "approved"],
                [nextApproval, "denied"],
              ] as const
            ).map(([target, settledDecision]) => {
              return {
                approval: {
                  approvalId: target.approvalId,
                  execution: target.execution,
                  binding: target.binding,
                },
                decision: settledDecision,
              };
            }),
          );
        } finally {
          detach();
          unsubscribe();
          renderer.dispose();
          workspace.dispose();
          await connection.close();
          await application.close();
          rmSync(root, { recursive: true, force: true });
        }
      },
    );
  }
}
