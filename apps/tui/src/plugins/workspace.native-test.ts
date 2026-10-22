import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import type { UIActionContext } from "sytui";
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
// Load the JavaScript plugin fixture outside the native TypeScript emission tree.
const fixturePath = new URL(`file://${process.cwd()}/tests/fixtures/plugins/layout.mjs`).href;
const { components } = (await import(fixturePath)) as { components: ContributionDescriptor[] };
await prepareFullPresentation();

void test("portable command and view detach while draft session and narrow actions survive", async () => {
  await prepareMinimalPresentation();
  for (const presentationMode of ["full", "minimal"] as const) {
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const frame = new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity,
        cursor: "0",
        state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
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
              handler: { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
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
                root: { kind: "button", nodeId: "apply", label: "Portable action" },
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
      actions: [{ nodeId: "apply", handle: { actionId: "action", actionNonce: "nonce" } }],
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
        return { status: "admitted", operationId: "operation", invocationId: "invocation" };
      },
      pluginViewAction: async (params) => {
        viewActions.push(params);
        return { status: "accepted", viewRevision: "1" };
      },
    };
    catalog.openDraft("portable-workspace", "work");
    const decisions: string[] = [];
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
      approvalPeer: {
        decideApproval: async (_target, decision) => {
          decisions.push(decision);
        },
        stopSession: async () => undefined,
      },
      pluginClient,
      profilePeer: createProfileEditorPeer(catalog, "portable-workspace"),
      sendFrame: async () => {},
      requestResync: (reason) => {
        throw new Error(reason);
      },
    });
    const renderer = testRender(workspace.source, {
      viewport: { columns: 80, rows: 36 },
      actions: workspace.actions,
    });
    const click = async (role: "button" | "textbox" | "listitem", name: string) => {
      assert.ok((await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok);
      await renderer.user.idle();
    };
    try {
      await renderer.user.idle();
      assert.equal(subscriptions, 1);
      const draft = catalog.getDraft("portable-workspace", "work");
      assert.ok(draft);
      await click("textbox", "Message input");
      assert.ok((await renderer.user.text("Preserved composer draft")).ok);
      await click("button", "Search");
      await click("textbox", "Scoped search");
      assert.ok((await renderer.user.text("@commands Portable status")).ok);
      await renderer.user.idle();
      await click("listitem", "Portable status");
      assert.equal(invoked.length, 1);
      assert.equal(invoked[0]?.expectedConfigRevision, "runtime-owned-config");
      assert.equal(invoked[0]?.command.expectedRevision, "command-revision");
      assert.ok((await renderer.user.resize({ columns: 36, rows: 32 })).ok);
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Portable action/u);
      const target = renderer.output.interaction.commandTargets.find((entry) =>
        entry.semanticCommandId.startsWith("plugin.view."),
      );
      assert.ok(target);
      const staleAction = workspace.actions[target.semanticCommandId];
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
                contents: [{ origin: "fixture", packageId: "layout", contributionId: slot }],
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
        assert.equal(renderer.screen.queryByRole("button", { name: "Approve fake request" }), null);
        assert.ok(renderer.screen.getByRole("button", { name: "Approvals" }));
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
      await click("button", "Deny this file edit");
      assert.deepEqual(decisions, ["deny"]);
      publish?.({
        ...replacement,
        snapshot: {
          ...replacement.snapshot,
          records: [],
          layout: [
            {
              slot: "main-replacement",
              contents: [
                { origin: "fixture", packageId: "layout", contributionId: "main-replacement" },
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
      publish?.(replacement);
      await renderer.user.idle();
      await click("button", "Search");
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
        await staleAction?.(staleContext);
        assert.equal(viewActions.length, 1);
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "Preserved composer draft",
        );
        assert.match(renderer.screen.captureText(), /Retained session answer/u);
        assert.equal(catalog.getDraft("portable-workspace", "work"), draft);
        await click("button", "Search");
        await click("textbox", "Scoped search");
        assert.ok((await renderer.user.fill("@commands Portable status")).ok);
        await renderer.user.idle();
        assert.equal(renderer.screen.queryByRole("listitem", { name: "Portable status" }), null);
        assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
        await renderer.user.idle();
      }
      workspace.disconnect();
      await renderer.user.idle();
      assert.equal(unsubscriptions, 1);
    } finally {
      renderer.dispose();
      workspace.source.dispose();
    }
  }
});
