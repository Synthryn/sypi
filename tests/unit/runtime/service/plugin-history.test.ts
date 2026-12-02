import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginPresentationBackend } from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../../packages/runtime/src/service/application/types.ts";

it.each([1, 35])(
  "removed portable panels remain readable alongside new completed turns (%i publications)",
  async (publicationCount) => {
    const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-history-")));
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory);
    const mode = portableContributionMode;
    const registry = new ContributionRegistry("history", mode);
    const generations = new PluginGenerationRegistry();
    const graph = { revision: "history", packages: [] };
    generations.commit(graph, [], () => graph);
    const dispatcher = new PluginCommandDispatcher(registry, generations);
    const presentation = new PluginPresentationBackend(registry, mode, () => true);
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "messages",
        label: "Offline history",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async () =>
          new Response(
            [
              {
                type: "message_start",
                message: {
                  id: "history-answer",
                  type: "message",
                  role: "assistant",
                  model: "synthetic-model",
                  content: [],
                  stop_reason: null,
                  stop_sequence: null,
                  usage: { input_tokens: 1, output_tokens: 0 },
                },
              },
              {
                type: "content_block_start",
                index: 0,
                content_block: { type: "text", text: "Recent conversation answer" },
              },
              { type: "content_block_stop", index: 0 },
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn", stop_sequence: null },
                usage: { output_tokens: 1 },
              },
              { type: "message_stop" },
            ]
              .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
              .join(""),
            {
              headers: { "content-type": "text/event-stream" },
            },
          ),
      },
      pluginRoute: {
        dispatcher,
        events: new PluginEventPublisher(),
        contributions: { presentation, mode },
        authenticateAttachment: () => true,
        permissions: () => ["presentation.publish"],
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "history-reader",
    });
    const callback = vi.spyOn(dispatcher, "viewAction");
    const invoke = vi.spyOn(dispatcher, "invoke");
    try {
      let snapshotRequest = 0;
      const snapshot = async () => {
        const response = parseRpcEnvelope(
          await client.sendFrame(
            encodeRpcRequest("client.runtime.open", `open-${++snapshotRequest}`, {}),
          ),
        );
        if (response.kind !== "response" || !("result" in response)) throw new Error("open failed");
        return response.result as unknown as PrivateRuntimeSnapshot;
      };
      const opened = await snapshot();
      const replay = replayEventProjection(new TextEncoder().encode(opened.frame), []);
      if (replay.status !== "applied") throw new Error("invalid session projection");
      const identity = replay.projection.identity;
      const instance = {
        runtimeId: identity.runtimeId,
        instanceId: "publisher",
        profileId: opened.profile.id,
        configRevision: "config",
        generation: "generation",
        stateNamespace: "state",
        package: {
          origin: "fixture",
          id: "portable",
          digest: "digest",
          version: { major: 1, minor: 0, patch: 0 },
        },
      };
      const owner = {
        instanceId: instance.instanceId,
        generation: instance.generation,
        package: instance.package,
      };
      const descriptor: ContributionDescriptor = {
        kind: "view",
        contributionId: "report",
        viewId: "report",
        placement: { surface: "session-panel", position: 0 },
        requiredInteractions: ["text", "group", "button"],
        fallback: { kind: "text", text: "Completed portable report" },
        root: {
          kind: "group",
          nodeId: "report",
          label: "Report",
          children: [
            { kind: "text", nodeId: "body", text: "Readable result from a removed plugin" },
            { kind: "button", nodeId: "continue", label: "Continue" },
          ],
        },
        actionHandler: { id: "callback", inputContract: "json-v1", outputContract: "json-v1" },
      };
      expect(
        registry.describe(owner, [descriptor], {
          instanceId: instance.instanceId,
          expectedRegistryRevision: registry.revision,
          mutations: [{ kind: "add", descriptor }],
        }).status,
      ).toBe("described");
      const record = registry.discover()[0];
      if (!record) throw new Error("missing registration");
      const view = {
        target: { identity, operationId: "operation" },
        execution: {
          profileId: instance.profileId,
          configRevision: "config",
          generation: instance.generation,
          runId: "run",
        },
        scope: {
          pluginId: "portable",
          pluginGeneration: instance.generation,
          viewId: "report",
          viewRevision: "template",
        },
        requiredInteractions: descriptor.requiredInteractions,
        fallback: descriptor.fallback,
        root: descriptor.root,
      };
      const deliveries: string[] = [];
      for (let publication = 0; publication < publicationCount; publication++) {
        const prepared = await presentation.prepare(
          {
            kind: "presentation.publish",
            registrationId: record.registrationId,
            expectedRevision: presentation.snapshot().at(-1)?.revision ?? record.revision,
            delivery: { kind: "panel", view },
          },
          {
            occurrence: {
              instance,
              identity,
              operationId: "operation",
              runId: "run",
              deadline: 10000,
              purpose: "invocation",
              admittedConfig: { secret: "not presentation history" },
              permissionMode: "declared",
              permissionCeiling: ["presentation.publish"],
              requestedCapabilities: ["presentation.publish"],
              registryLease: "lease",
            },
            occurrenceId: "occurrence",
            actionId: "live-action",
            actionRevision: "revision",
            signal: new AbortController().signal,
            deadline: 10000,
            assertCurrent() {},
          },
        );
        expect(await prepared.dispatch()).toMatchObject({ status: "accepted" });
        const latest = presentation.snapshot().at(-1);
        if (!latest) throw new Error("missing publication");
        deliveries.push(latest.deliveryId);
      }
      const published = presentation.snapshot()[0];
      if (!published || published.delivery.kind !== "panel") throw new Error("missing panel");
      const selected = await snapshot();
      const detachment: { detach?: () => void } = {};
      const terminal = new Promise<unknown>((settle) => {
        detachment.detach = client.onFrame((frame) => {
          const notice = parseRpcEnvelope(frame);
          if (notice.kind === "notification" && notice.method === "runtime.session.terminal")
            settle(notice.params);
        });
      });
      try {
        const submitted = parseRpcEnvelope(
          await client.sendFrame(
            encodeRpcRequest("client.session.submit", "submit", {
              sequenceId: "recent-turn",
              selectionRevision: selected.selectionRevision,
              payload: { text: "Recent conversation question" },
            }),
          ),
        );
        expect(submitted, JSON.stringify(submitted)).toMatchObject({
          kind: "response",
          result: { status: "admitted" },
        });
        expect(await terminal).toMatchObject({
          status: "completed",
          text: "Recent conversation answer",
        });
      } finally {
        detachment.detach?.();
      }
      registry.detachOwner(owner);
      expect(presentation.snapshot()).toEqual([]);
      // Historical declarations cannot make an old action live again, even with its exact target.
      const refused = parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest("client.view.action", "stale-action", {
            attachmentId: "history-attachment",
            target: { ...view.target, identity: { ...identity } },
            execution: view.execution,
            scope: published.delivery.view.scope,
            nodeId: "continue",
            actionId: "live-action",
            actionNonce: "old-secret",
            value: { kind: "press" },
          }),
        ),
      );
      expect(refused).toMatchObject({
        kind: "response",
        error: {
          code: -32010,
          message: "private runtime request failed without changing caller authority",
        },
      });
      const current = await snapshot();
      const history = current.transcript.filter((entry) => entry.id.startsWith("plugin-"));
      expect(current.transcript.filter((entry) => !entry.id.startsWith("plugin-"))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "user", content: "Recent conversation question" }),
          expect.objectContaining({ kind: "assistant", content: "Recent conversation answer" }),
        ]),
      );
      expect(current.transcript.at(-1)).toMatchObject({
        kind: "assistant",
        content: "Recent conversation answer",
      });
      expect(current.transcript.length - history.length).toBeLessThanOrEqual(32);
      expect(history).toEqual(
        deliveries.slice(-1).map((deliveryId) => ({
          id: `plugin-${deliveryId}`,
          kind: "tool",
          status: "completed",
          tool: "plugin",
          title: "portable · Completed portable report",
          content:
            "Completed portable report\nReport\nReadable result from a removed plugin\nContinue",
        })),
      );
      expect(JSON.stringify(history)).not.toMatch(
        /actionId|actionNonce|callback|not presentation history/,
      );
      const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
      expect(store.loadContributions(identity)).toHaveLength(1);
      expect(store.loadContributions(identity).at(-1)).toMatchObject({
        pluginOrigin: "fixture",
        pluginId: "portable",
        packageDigest: "digest",
        packageVersion: "1.0.0",
        profileId: opened.profile.id,
        generation: "generation",
        configRevision: "config",
        operationId: "operation",
        runId: "run",
        content: history[0]?.content,
      });
      expect(callback).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      callback.mockRestore();
      invoke.mockRestore();
      await client.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  10000,
);
