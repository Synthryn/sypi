import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createRoot } from "@sytui/react";
import { createElement } from "react";
import { testRender } from "../../../../tests/helpers/sypi-test-render.ts";
import type { UIActionContext } from "sytui";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import { dispatchStale } from "../../../../tests/helpers/action-spy.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type {
  PublicParams,
  PublicResult,
  PublicViewBinding,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import type { PluginContributionClient } from "../../../../packages/client/src/plugin-client.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "../app/client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
import type { ContributionDescriptor } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { GrantSelector } from "../../../../packages/runtime/src/permissions/grants.ts";
import type { ApprovalOffers } from "../../../../packages/runtime/src/service/grants.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { mkdtempSync, realpathSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../../tests/helpers/plugin-activation.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { portableContributionMode } from "../../../../packages/runtime/src/plugins/runtime.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-state.ts";
import { PluginRemovalController } from "../../../../packages/runtime/src/plugins/removal.ts";
import { InstallReceiptStore } from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import type { PluginHostInstance } from "../../../../packages/protocol/src/plugin-host-contract.ts";

function offers(approvalId: string, selector: GrantSelector): ApprovalOffers {
  return {
    approvalId,
    profileId: "work",
    workspaceId: "workspace",
    incarnation: "inc",
    epoch: 0,
    revision: "1",
    defaultOfferId: "exact",
    persistentUnavailableReason: null,
    offers: [
      {
        id: "exact",
        selector,
        scope: { kind: "workspace", workspaceId: "workspace" },
        highRisk: false,
        risk: "Exact operation",
      },
    ],
  };
}
// Load the JavaScript plugin fixture outside the native TypeScript emission tree.
const fixturePath = new URL(`file://${process.cwd()}/tests/fixtures/plugins/layout.mjs`).href;
const { components } = (await import(fixturePath)) as {
  components: ContributionDescriptor[];
};
await prepareFullPresentation();

void test("portable command and view detach while draft session and narrow actions survive", async () => {
  await prepareMinimalPresentation();
  for (const presentationMode of ["full", "minimal"] as const) {
    const identity = {
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
    };
    const execution = {
      profileId: "work",
      runId: "run",
      generation: "generation",
      configRevision: "runtime-owned-config",
    };
    const frame = new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity,
        cursor: "0",
        state: {
          submissions: [
            {
              clientId: "user",
              submissionId: "submission",
              disposition: "started",
              execution,
              terminal: null,
            },
          ],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "active",
        },
        recent: [],
      })}\n`,
    );
    const replay = replayEventProjection(frame, []);
    if (replay.status !== "applied") throw new Error("invalid fixture snapshot");
    const catalog = new ProfileDraftCatalog({
      profiles: new Map([
        [
          "work",
          {
            status: "available",
            definition: {
              id: "work",
              displayName: "Work",
              revision: "1",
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
        revision: "1",
        sections: {
          authReferences: {},
          appearance: {},
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(), model: new Set() },
    });
    let publish: ((replacement: PublicResult<"client.contributions.snapshot">) => void) | undefined;
    let subscriptions = 0;
    let unsubscriptions = 0;
    const invoked: PublicParams<"client.command.invoke">[] = [];
    const viewActions: PublicParams<"client.view.action">[] = [];
    const viewBindings: PublicViewBinding[] = [];
    const replacement: PublicResult<"client.contributions.snapshot"> = {
      snapshot: {
        identity,
        cursor: { streamId: "stream", sequence: "1" },
        registryRevision: "registry",
        configRevision: "runtime-owned-config",
        records: [
          {
            key: {
              origin: "fixture",
              packageId: "portable",
              contributionId: "status",
              generation: "generation",
            },
            package: {
              origin: "fixture",
              id: "portable",
              digest: "digest",
              version: { major: 1, minor: 0, patch: 0 },
            },
            registrationId: "status-registration",
            revision: "command-revision",
            state: "eligible",
            descriptor: {
              kind: "command",
              contributionId: "status",
              name: "Portable status",
              description: "Show status",
              placement: { surface: "command-palette", position: 0 },
              handler: {
                id: "status",
                inputContract: "json-v1",
                outputContract: "json-v1",
              },
            },
          },
        ],
        deliveries: [
          {
            deliveryId: "panel",
            delivery: {
              kind: "panel",
              view: {
                target: { identity, operationId: "operation" },
                execution: {
                  profileId: "work",
                  configRevision: "runtime-owned-config",
                  generation: "generation",
                  runId: "run",
                },
                scope: {
                  pluginId: "portable",
                  pluginGeneration: "generation",
                  viewId: "panel",
                  viewRevision: "1",
                },
                requiredInteractions: ["button"],
                fallback: { kind: "text", text: "Portable panel" },
                root: {
                  kind: "button",
                  nodeId: "apply",
                  label: "Portable action",
                },
              },
            },
          },
        ],
      },
      viewBindings,
    };
    const delivery = replacement.snapshot.deliveries[0]?.delivery;
    if (!delivery || delivery.kind === "notification") throw new Error("missing panel");
    viewBindings.push({
      target: delivery.view.target,
      execution: delivery.view.execution,
      scope: delivery.view.scope,
      actions: [
        {
          nodeId: "apply",
          handle: { actionId: "action", actionNonce: "nonce" },
        },
      ],
    });
    const pluginClient: PluginContributionClient = {
      subscribeContributions: async (_params, listener) => {
        subscriptions++;
        publish = listener;
        listener(replacement);
        return async () => {
          unsubscriptions++;
        };
      },
      invokePluginCommand: async (params) => {
        invoked.push(params);
        return {
          status: "admitted",
          operationId: "operation",
          invocationId: "invocation",
        };
      },
      pluginViewAction: async (params) => {
        viewActions.push(params);
        return { status: "accepted", viewRevision: "1" };
      },
    };
    catalog.openDraft("portable-workspace", "work");
    const decisions: string[] = [];
    const stops: unknown[] = [];
    const historyRefreshes: string[] = [];
    const workspace = createClientWorkspace({
      initialSnapshotFrame: frame,
      initialSnapshot: {
        connection: "connected",
        profile: { id: "work", label: "Work" },
        projection: replay.projection,
        transcript: [
          {
            id: "answer",
            kind: "assistant",
            status: "completed",
            content: "Retained session answer",
          },
        ],
      },
      presentationMode,
      initialStopTarget: {
        identity,
        submissionId: "submission",
        execution,
        status: "active",
      },
      approvalPeer: {
        decideApproval: async (_target, decision) => {
          decisions.push(decision);
        },
        stopSession: async (...target) => {
          stops.push(target);
        },
      },
      commandPeer: {
        getCommandApprovalOffers: async (target) =>
          offers(target.approvalId, {
            family: "command",
            mode: "exact",
            executable: "/usr/bin/env",
            argv: [],
            cwd: { kind: "exact", path: "." },
            environmentDigest: "env",
          }),
        decideCommandApproval: async (_target, decision) => {
          decisions.push(`command:${decision}`);
        },
        setCommandApprovalMode: async () => {
          throw new Error("not used");
        },
        revokeCommandGrant: async () => {
          throw new Error("not used");
        },
      },
      mcpPeer: {
        getMcpApprovalOffers: async (target) => offers(target.approvalId, target.selector),
        decideMcpApproval: async (_target, decision) => {
          decisions.push(`mcp:${decision}`);
        },
      },
      pluginPeer: {
        getPluginApprovalOffers: async (target) => offers(target.approvalId, target.selector),
        decidePluginApproval: async (_target, decision) => {
          decisions.push(`plugin:${decision}`);
        },
      },
      pluginClient,
      profilePeer: createProfileEditorPeer(catalog, "portable-workspace"),
      sendFrame: async () => {},
      requestResync: (reason) => {
        historyRefreshes.push(reason);
      },
    });
    const uiRoot = createRoot({ actions: workspace.actions });
    uiRoot.render(createElement(workspace.Frame));
    const renderer = testRender(uiRoot, {
      viewport: { columns: 80, rows: 36 },
      actionRegistry: uiRoot.actionRegistry,
      keymap: workspace.keymap,
    });
    const click = async (role: "button" | "textbox" | "listitem", name: string) => {
      assert.ok((await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok);
      await renderer.user.idle();
    };
    const activate = async (name: string, role: "button" | "textbox" | "listitem" = "button") => {
      const target = renderer.screen.getByRole(role, { name });
      for (let tabs = 0; tabs < 40 && renderer.screen.queryFocused() !== target.nodeId; tabs++) {
        assert.ok((await renderer.user.keyboard("Tab")).ok);
        await renderer.user.idle();
      }
      assert.equal(renderer.screen.queryFocused(), target.nodeId, `${name} keyboard reachable`);
      if (role !== "textbox") assert.ok((await renderer.user.keyboard("Enter")).ok);
      await renderer.user.idle();
    };
    const { searchCommands } = createNativeJourney(renderer);
    // Minimal has no Session button; its command is reached through the palette. Returning is a
    // no-op while the session view's layout content is already shown.
    const showSession = async () => {
      if (/main-replacement fixture content/u.test(renderer.screen.captureText())) return;
      if (renderer.screen.queryByRole("button", { name: "Session" })) return activate("Session");
      await searchCommands("Session");
      await click("listitem", "Session");
    };
    // Minimal has no Search button; the palette keybinding reaches the same Search dialog.
    const openSearch = async (keyboardOnly = false) => {
      if (renderer.screen.queryByRole("button", { name: "Search" })) {
        if (keyboardOnly) await activate("Search");
        else await click("button", "Search");
      } else {
        assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
        await renderer.user.idle();
      }
    };
    try {
      await renderer.user.idle();
      assert.equal(subscriptions, 1);
      assert.deepEqual(historyRefreshes, ["plugin-history-changed"]);
      const draft = catalog.getDraft("portable-workspace", "work");
      assert.ok(draft);
      await click("textbox", "Message input");
      assert.ok((await renderer.user.text("Preserved composer draft")).ok);
      await openSearch();
      await click("textbox", "Scoped search");
      assert.ok((await renderer.user.text("@commands Portable status")).ok);
      await renderer.user.idle();
      await click("listitem", "Portable status");
      assert.equal(invoked.length, 1);
      assert.equal(invoked[0]?.expectedConfigRevision, "runtime-owned-config");
      assert.equal(invoked[0]?.command.expectedRevision, "command-revision");
      await openSearch(true);
      await activate("Scoped search", "textbox");
      assert.ok((await renderer.user.fill("@commands Portable status")).ok);
      await renderer.user.idle();
      await activate("Portable status", "listitem");
      assert.equal(invoked.length, 2);
      const pointerInvocation = invoked[0];
      const keyboardInvocation = invoked[1];
      assert.ok(pointerInvocation && keyboardInvocation);
      assert.match(pointerInvocation.submissionId, /^[0-9a-f-]{36}$/u);
      assert.match(keyboardInvocation.submissionId, /^[0-9a-f-]{36}$/u);
      assert.notEqual(keyboardInvocation.submissionId, pointerInvocation.submissionId);
      assert.deepEqual(
        { ...keyboardInvocation, submissionId: pointerInvocation.submissionId },
        pointerInvocation,
      );
      assert.ok((await renderer.user.resize({ columns: 36, rows: 32 })).ok);
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Portable action/u);
      const target = renderer.output.interaction.commandTargets.find((entry) =>
        entry.semanticCommandId.startsWith("plugin.view."),
      );
      assert.ok(target);
      const staleAction = uiRoot.actionRegistry.getHandler(target.semanticCommandId);
      const staleScene = renderer.scene;
      const staleContext: UIActionContext = {
        commandId: target.semanticCommandId,
        actionId: String(target.actionId),
        nodeId: String(target.nodeId),
        inputRoute: "pointer",
        gesture: "activate",
        button: "primary",
      };
      await click("button", "Portable action");
      assert.equal(viewActions.length, 1);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Portable action" }).node?.state.disabled,
        true,
        "a consumed view action cannot be dispatched twice",
      );
      publish?.(replacement);
      await renderer.user.idle();
      await activate("Portable action");
      assert.equal(viewActions.length, 2);
      assert.deepEqual(viewActions[1], viewActions[0]);
      const layoutRecords = components.map((descriptor) => ({
        key: {
          origin: "fixture",
          packageId: "layout",
          contributionId: descriptor.contributionId,
          generation: "layout-generation",
        },
        package: {
          origin: "fixture",
          id: "layout",
          digest: "digest",
          version: { major: 1, minor: 0, patch: 0 },
        },
        registrationId: `layout-${descriptor.contributionId}`,
        revision: "1",
        state: "eligible" as const,
        descriptor,
      }));
      for (const slot of ["top", "bottom", "left", "right", "main-replacement"] as const) {
        publish?.({
          ...replacement,
          snapshot: {
            ...replacement.snapshot,
            cursor: { streamId: "stream", sequence: "1" },
            records: [...replacement.snapshot.records, ...layoutRecords],
            layout: [
              {
                slot,
                contents: [
                  {
                    origin: "fixture",
                    packageId: "layout",
                    contributionId: slot,
                  },
                ],
                collapsed: false,
              },
            ],
          },
        });
        assert.ok((await renderer.user.resize({ columns: 120, rows: 48 })).ok);
        await renderer.user.idle();
        assert.match(renderer.screen.captureText(), new RegExp(`${slot} fixture content`, "u"));
        assert.ok(renderer.screen.captureText().includes("SyPi · Plugin content"));
        assert.ok(renderer.screen.captureText().includes("fixture/layout"));
        assert.equal(
          renderer.screen.queryByRole("button", {
            name: "Approve fake request",
          }),
          null,
        );
        // Host-owned chrome stays: Approvals joins the footer only while one is pending, and
        // Minimal has no toolbar, so its composer is the retained host control.
        if (slot === "main-replacement")
          assert.ok(renderer.screen.getByRole("button", { name: "SyPi · Approvals" }));
        else if (presentationMode === "full")
          assert.ok(renderer.screen.getByRole("button", { name: "Profiles" }));
        else assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
        if (slot === "main-replacement") {
          assert.equal(renderer.screen.queryByRole("button", { name: "Profiles" }), null);
          assert.equal(renderer.screen.queryByRole("textbox", { name: "Message input" }), null);
          await activate("SyPi · Search");
          assert.ok(renderer.screen.getByRole("textbox", { name: "Scoped search" }));
          assert.ok((await renderer.user.keyboard("Escape")).ok);
          await renderer.user.idle();
          await activate("SyPi · Approvals");
          await showSession();
          assert.match(renderer.screen.captureText(), /main-replacement fixture content/u);
        }
      }
      workspace.receiveNotification(
        encodeRpcNotification("runtime.approval.pending", {
          approvalId: "layout-approval",
          approvalBinding: "layout-binding",
          operation: "edit",
          principal: { kind: "model", provider: "responses", model: "fixture" },
          grantId: "grant",
          execution: {
            profileId: "work",
            runId: "run",
            generation: "generation",
            configRevision: "runtime-owned-config",
          },
          path: "file.txt",
          resourcePath: "/workspace/file.txt",
          expectedRevision: `sha256:${"a".repeat(64)}`,
          replacementDigest: `sha256:${"b".repeat(64)}`,
          replacement: "approved only by host",
        }),
      );
      await renderer.user.idle();
      assert.ok(renderer.screen.getByRole("button", { name: "Deny this file edit" }));
      assert.equal(renderer.screen.queryByRole("button", { name: "Approve fake request" }), null);
      await activate("Deny this file edit");
      assert.deepEqual(decisions, ["deny"]);
      for (const [family, consentTarget] of [
        [
          "command",
          {
            approvalId: "command",
            callId: "call",
            execution,
            grantId: "grant",
            mode: "always-ask",
            reason: "always-ask",
            rationale: "Requested check",
            action: {
              executable: "/usr/bin/env",
              argv: [],
              cwd: "/workspace",
              environment: [],
              redacted: false,
              truncated: false,
            },
            bindings: {
              action: "a".repeat(64),
              context: "b".repeat(64),
              policy: "c".repeat(64),
              decision: "d".repeat(64),
            },
          },
        ],
        [
          "mcp",
          {
            approvalId: "mcp",
            binding: "binding",
            execution,
            tool: "read",
            arguments: { path: "note" },
            selector: {
              family: "mcp",
              serverIdentity: "server",
              tool: "read",
              schemaBinding: "schema",
              argumentsDigest: "digest",
            },
          },
        ],
        [
          "plugin",
          {
            approvalId: "plugin",
            binding: "binding",
            execution,
            occurrenceId: "occurrence",
            actionId: "action",
            actionRevision: "1",
            operation: "network.request",
            selector: {
              family: "plugin",
              origin: "fixture",
              packageId: "layout",
              digest: "digest",
              capability: "network.request",
              namespace: "layout",
              targetId: "target",
              destinationId: "destination",
              revision: "1",
            },
          },
        ],
      ] as const) {
        await showSession();
        assert.match(renderer.screen.captureText(), /main-replacement fixture content/u);
        workspace.receiveNotification(
          encodeRpcNotification(
            `runtime.${family}.approval.pending`,
            consentTarget as unknown as ControlObject,
          ),
        );
        await renderer.user.idle();
        assert.ok(
          renderer.screen.queryByRole("button", {
            name: "Allow Once — this operation only",
          }),
          `${family}: ${renderer.screen.captureText()}`,
        );
        await activate("Allow Once — this operation only");
        assert.equal(decisions.at(-1), `${family}:allow-once`);
      }
      await showSession();
      await activate("SyPi · Stop");
      assert.deepEqual(stops, [[identity, "submission", execution]]);
      for (const failure of ["crash", "timeout", "remove"] as const) {
        const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-layout-lifecycle-")));
        const instance: PluginHostInstance = {
          runtimeId: "runtime",
          instanceId: "layout",
          generation: "pending",
          profileId: "work",
          configRevision: "runtime-owned-config",
          stateNamespace: "layout",
          package: {
            origin: "fixture",
            id: "layout",
            digest: "pending",
            version: { major: 1, minor: 0, patch: 0 },
          },
        };
        const handler = {
          id: "echo",
          inputContract: "json-v1",
          outputContract: "json-v1",
        };
        const generations = await activatePluginFixture(root, instance, components, [handler]);
        const registry = new ContributionRegistry("layout", portableContributionMode);
        const owner = {
          instanceId: instance.instanceId,
          generation: instance.generation,
          package: instance.package,
        };
        assert.equal(
          registry.describe(owner, components, {
            instanceId: owner.instanceId,
            expectedRegistryRevision: registry.revision,
            mutations: components.map((descriptor) => ({
              kind: "add",
              descriptor,
            })),
          }).status,
          "described",
        );
        const store = new InstallReceiptStore({
          workspaceDirectory: join(root, "activation-layout"),
          stateDirectory: join(root, "receipts-layout"),
        });
        const installed = store.currentGraphRevisionForAdmission().packages[0];
        assert.ok(installed);
        let host: ProcessPluginHost | undefined;
        const refresh = () =>
          publish?.({
            ...replacement,
            snapshot: {
              ...replacement.snapshot,
              records: registry
                .discover()
                .map((record) => ({ ...record, state: "eligible" as const })),
              layout: [
                {
                  slot: "main-replacement",
                  contents: [
                    {
                      origin: "fixture",
                      packageId: "layout",
                      contributionId: "main-replacement",
                    },
                  ],
                  collapsed: false,
                },
              ],
            },
          });
        const unsubscribe = registry.subscribe(refresh);
        try {
          host = await ProcessPluginHost.start({
            executable: realpathSync(process.execPath),
            argv: [
              join(process.cwd(), "tests/fixtures/protocol-peer/live-peer.mjs"),
              failure === "timeout" ? "hang" : failure === "crash" ? "crash" : "echo",
              JSON.stringify(instance.package),
            ],
            cwd: root,
            env: {},
            stateRoot: root,
            instance,
            grants: { revision: "1", actions: ["handler.invoke"] },
            readiness: {
              packageCompatible: true,
              currentAuthority: true,
              registrationValidators: true,
            },
            handlers: [
              {
                handler,
                validators: { input: () => true, output: () => true },
              },
            ],
            ledger: new PluginHostReservationModel(),
            generations,
            contributions: {
              registry,
              reviewed: components,
              eligible: () => true,
              associated: () => true,
            },
          });
          await host.ready;
          refresh();
          await renderer.user.idle();
          assert.match(renderer.screen.captureText(), /main-replacement fixture content/u);
          if (failure === "remove") {
            const controller = new PluginRemovalController(store, generations);
            controller.bind({ instance, host });
            assert.deepEqual(
              await controller.remove({
                review: installed.review,
                mode: "cancel",
                uninstall: true,
              }),
              { status: "removed", remaining: [] },
            );
            assert.equal(existsSync(installed.directory), false);
            assert.deepEqual(store.recover().graph.packages, []);
          } else {
            assert.equal(
              (
                await host.invoke(
                  "failure",
                  {
                    runtimeId: "runtime",
                    historyId: "history",
                    sessionId: "session",
                    profileId: "work",
                    configRevision: instance.configRevision,
                    generation: instance.generation,
                    runId: "run",
                    operationId: "operation",
                  },
                  handler,
                  null,
                  100,
                )
              ).status,
              "unknown",
            );
            const result = await host.completed;
            assert.equal(result.cleanup.status, "complete");
            assert.match(
              host.removalStatus().failure ?? "",
              failure === "timeout" ? /deadline/u : /exited/u,
            );
          }
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () => renderer.screen.captureText().includes("Selected plugin layout unavailable"),
            `${presentationMode} ${failure} layout restoration`,
          );
          assert.match(renderer.screen.captureText(), /Selected plugin layout unavailable/u);
          assert.equal(
            renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
            "Preserved composer draft",
          );
          assert.equal(catalog.getDraft("portable-workspace", "work"), draft);
        } finally {
          unsubscribe();
          if (host) assert.equal((await host.shutdown("failed")).cleanup.status, "complete");
          makePluginFixtureWritable(root);
          await rm(root, { recursive: true, force: true });
        }
      }
      publish?.({
        ...replacement,
        snapshot: {
          ...replacement.snapshot,
          records: [],
          layout: [
            {
              slot: "main-replacement",
              contents: [
                {
                  origin: "fixture",
                  packageId: "layout",
                  contributionId: "main-replacement",
                },
              ],
              collapsed: false,
            },
          ],
        },
      });
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Selected plugin layout unavailable/u);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "Preserved composer draft",
      );
      publish?.({
        ...replacement,
        snapshot: {
          ...replacement.snapshot,
          records: layoutRecords,
          layout: [
            {
              slot: "main-replacement",
              contents: [
                {
                  origin: "fixture",
                  packageId: "layout",
                  contributionId: "main-replacement",
                },
              ],
              collapsed: false,
            },
          ],
        },
      });
      await renderer.user.idle();
      await activate("SyPi · Restore default layout");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "Preserved composer draft",
      );
      publish?.(replacement);
      await renderer.user.idle();
      await openSearch();
      await click("textbox", "Scoped search");
      assert.ok((await renderer.user.text("@commands Portable status")).ok);
      await renderer.user.idle();
      assert.ok(renderer.screen.getByRole("listitem", { name: "Portable status" }));
      for (const sequence of ["2", "3"]) {
        publish?.({
          snapshot: {
            ...replacement.snapshot,
            cursor: { streamId: "stream", sequence },
            records: [],
            deliveries: [],
          },
          viewBindings: [],
        });
        await renderer.user.idle();
        assert.equal(renderer.screen.queryByRole("listitem", { name: "Portable status" }), null);
        assert.ok((await renderer.user.keyboard("Escape")).ok);
        await renderer.user.idle();
        assert.equal(renderer.screen.queryByRole("button", { name: "Portable action" }), null);
        assert.ok(staleAction);
        await dispatchStale(() => staleAction(staleContext));
        const late = await uiRoot.actionRegistry.dispatch(staleScene, String(target.nodeId), {
          kind: "keyboard",
          key: "Enter",
        });
        assert.equal(late.ok, false, "a late dispatch after the view unmounted is refused");
        assert.equal(viewActions.length, 2);
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "Preserved composer draft",
        );
        assert.match(renderer.screen.captureText(), /Retained session answer/u);
        assert.equal(catalog.getDraft("portable-workspace", "work"), draft);
        await openSearch();
        await click("textbox", "Scoped search");
        assert.ok((await renderer.user.fill("@commands Portable status")).ok);
        await renderer.user.idle();
        assert.equal(renderer.screen.queryByRole("listitem", { name: "Portable status" }), null);
        assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
        await renderer.user.idle();
      }
      assert.deepEqual(historyRefreshes, ["plugin-history-changed", "plugin-history-changed"]);
      workspace.disconnect();
      await renderer.user.idle();
      assert.equal(unsubscriptions, 1);
    } finally {
      renderer.dispose();
      workspace.dispose();
    }
  }
});
