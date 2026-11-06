import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { dispatchRefused, renderNodeSpied } from "../../../../tests/helpers/action-spy.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type {
  PublicParams,
  PublicResult,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import type { PluginContributionClient } from "../../../../packages/client/src/plugin-client.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();
await prepareMinimalPresentation();

for (const presentationMode of ["full", "minimal"] as const) {
  void test(`${presentationMode} slash arguments invoke exact commands and ambiguous picker identities`, async () => {
    const identity = {
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
    };
    const frame = new TextEncoder().encode(
      `${JSON.stringify({ kind: "snapshot", version: { major: 1, minor: 0 }, identity, cursor: "0", state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" }, recent: [] })}\n`,
    );
    const replay = replayEventProjection(frame, []);
    if (replay.status !== "applied") throw new Error("invalid snapshot");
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
    const invoked: PublicParams<"client.command.invoke">[] = [];
    let publish: ((value: PublicResult<"client.contributions.snapshot">) => void) | undefined;
    const replacement: PublicResult<"client.contributions.snapshot"> = {
      snapshot: {
        identity,
        cursor: { streamId: "stream", sequence: "1" },
        registryRevision: "registry",
        configRevision: "config",
        records: ["first", "second", "goal"].map((packageId) => ({
          key: {
            origin: "fixture",
            packageId,
            contributionId: "review",
            generation: "generation",
          },
          package: {
            origin: "fixture",
            id: packageId,
            digest: packageId,
            version: { major: 1, minor: 0, patch: 0 },
          },
          registrationId: `${packageId}-registration`,
          revision: `${packageId}-revision`,
          state: "eligible",
          descriptor: {
            kind: "command",
            contributionId: "review",
            name: packageId === "goal" ? "goal" : "review",
            description: `${packageId} package review`,
            placement: { surface: "command-palette", position: 0 },
            handler: {
              id: "review",
              inputContract: "json-v1",
              outputContract: "json-v1",
            },
          },
        })),
        deliveries: [],
      },
      viewBindings: [],
    };
    const pluginClient: PluginContributionClient = {
      subscribeContributions: async (_params, listener) => {
        publish = listener;
        listener(replacement);
        return async () => {};
      },
      invokePluginCommand: async (params) => {
        invoked.push(params);
        return {
          status: "admitted",
          operationId: "operation",
          invocationId: "invocation",
        };
      },
      pluginViewAction: async () => {
        throw new Error("no view");
      },
    };
    let modelSubmissions = 0;
    const peer = createProfileEditorPeer(catalog, "picker");
    const workspace = createClientWorkspace({
      presentationMode,
      initialSnapshotFrame: frame,
      initialSnapshot: {
        connection: "connected",
        selectionRevision: "selection",
        queue: {
          epoch: "epoch",
          cursor: "0",
          providerCapacity: 1,
          paused: false,
          mode: "fifo",
          controller: null,
          approvals: [],
          waitingApprovals: [],
          rows: [],
        },
        profile: { id: "work", label: "Work" },
        projection: replay.projection,
        transcript: [],
      },
      pluginClient,
      profilePeer: peer,
      sendFrame: async () => {
        modelSubmissions++;
      },
      requestResync: (reason) => {
        throw new Error(reason);
      },
    });
    const { renderer, registry } = renderNodeSpied(createElement(workspace.Frame), {
      viewport: { columns: 100, rows: 36 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    });
    const click = async (role: "button" | "textbox" | "listitem", name: string): Promise<void> => {
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
        true,
      );
      await renderer.user.idle();
    };
    // Minimal mode has no toolbar; the palette shortcut opens search there.
    const openSearch = async (): Promise<void> => {
      if (presentationMode === "full") return click("button", "Search");
      assert.equal((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok, true);
      await renderer.user.idle();
    };
    try {
      await renderer.user.idle();
      await click("textbox", "Message input");
      const ambiguousText = `build ambiguous x ${"retained text ".repeat(20)}done`;
      assert.equal((await renderer.user.text(`/review ${ambiguousText}`)).ok, true);
      await click("button", "send");
      assert.match(renderer.screen.captureText(), /first package review/u);
      assert.match(renderer.screen.captureText(), /second package review/u);
      assert.equal(invoked.length, 0);
      // Dismissing the picker returns focus to the composer that submitted the command.
      assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
      await renderer.user.idle();
      renderer.screen.assertFocus(
        renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId,
      );
      await click("button", "send");
      assert.match(renderer.screen.captureText(), /second package review/u);
      await click("listitem", "review · fixture/second");
      assert.deepEqual(
        invoked.map((entry) => entry.command),
        [
          {
            registrationId: "second-registration",
            expectedRevision: "second-revision",
          },
        ],
      );
      assert.deepEqual(invoked[0]?.arguments, { text: ambiguousText });
      await openSearch();
      await click("textbox", "Scoped search");
      assert.equal((await renderer.user.text("/review")).ok, true);
      await renderer.user.idle();
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      await renderer.user.idle();
      assert.equal((await renderer.user.keyboard({ key: "Home" })).ok, true);
      await renderer.user.idle();
      assert.equal(
        renderer.screen.getByRole("list", { name: "Global search results" }).node?.value,
        "review · fixture/second",
      );
      assert.equal((await renderer.user.keyboard({ key: "End" })).ok, true);
      await renderer.user.idle();
      assert.equal(
        renderer.screen.getByRole("list", { name: "Global search results" }).node?.value,
        "review · fixture/first",
      );
      assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      await renderer.user.idle();
      assert.equal(
        invoked.length,
        2,
        JSON.stringify({
          focus: renderer.screen.queryFocused(),
          scene: renderer.screen.captureText(),
        }),
      );
      assert.equal(invoked.at(-1)?.command.registrationId, "first-registration");
      assert.equal(
        invoked.at(-1)?.arguments,
        null,
        "Search without arguments must not reuse composer arguments",
      );
      await click("textbox", "Message input");
      assert.equal((await renderer.user.fill("/goal build x")).ok, true);
      await click("button", "send");
      assert.equal(invoked.length, 3);
      assert.equal(invoked.at(-1)?.command.registrationId, "goal-registration");
      assert.deepEqual(invoked.at(-1)?.arguments, { text: "build x" });
      await openSearch();
      await click("textbox", "Scoped search");
      assert.equal((await renderer.user.text("/review")).ok, true);
      await renderer.user.idle();
      const target = renderer.output.interaction.commandTargets.find((entry) =>
        entry.semanticCommandId.startsWith("global-search.result."),
      );
      assert.ok(target);
      const handler = registry.getHandler(target.semanticCommandId);
      assert.ok(handler);
      const stale = (): void | Promise<void> =>
        handler({
          commandId: target.semanticCommandId,
          actionId: String(target.actionId),
          nodeId: String(target.nodeId),
          inputRoute: "pointer",
          gesture: "activate",
          button: "primary",
        });
      assert.ok(publish);
      publish({
        ...replacement,
        snapshot: { ...replacement.snapshot, records: [] },
      });
      await renderer.user.idle();
      await dispatchRefused(stale, () => [invoked.length, modelSubmissions]);
      assert.equal(invoked.length, 3);
      assert.equal(modelSubmissions, 0);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
    }
  });
}
