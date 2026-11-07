import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { PublicResult } from "../../../../packages/protocol/src/public-session-contract.ts";
import { withDeadline } from "../../../../tests/helpers/deadline.ts";
import { makePluginFixtureWritable } from "../../../../tests/helpers/plugin-activation.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";

await prepareFullPresentation();

for (const composer of [false, true])
  void test(
    composer
      ? "installed memory deletes literal composer slash arguments"
      : "installed memory model tools require native consent and host purge removes their data",
    // The first case alone takes ~70s (plugin install, four consent turns, reinstall); 90s left no load margin.
    { timeout: 300000 },
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-memory-ui-")));
      const stateDirectory = join(root, "state");
      const workspaceDirectory = join(root, "workspace");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory);
      const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
      assert.deepEqual(
        store.create(
          {
            id: "memory-user",
            displayName: "Memory user",
            revision: "1",
            sections: {
              authReferences: {
                local: { credentialReference: "credential", modelReference: "model" },
              },
              pluginConfiguration: {
                local: {
                  hostSelections: {
                    loop: { kind: "core" },
                    tools: ["write", "read"].map((name) => ({
                      origin: "local:sypi-memory",
                      packageId: "memory",
                      contributionId: `memory.${name}`,
                    })),
                  },
                },
              },
            },
          },
          [],
        ),
        [],
      );
      let tool = "write";
      let input: ControlObject = { id: "favorite", text: "green tea", source: "native consent" };
      let calls = 0;
      const bodies: ControlObject[] = [];
      const app = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider: {
          kind: "messages",
          label: "Offline memory",
          credentialReference: "credential",
          modelReference: "model",
          selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
          maxOutputTokens: 64,
          fetcher: async (_url, init) => {
            const body = JSON.parse(init?.body as string) as ControlObject;
            bodies.push(body);
            const selected = (body["tools"] as ControlObject[]).find(
              (entry) =>
                entry["description"] ===
                (tool === "write"
                  ? "Store or replace profile memory with source provenance"
                  : "Read one memory in this profile"),
            );
            assert.ok(selected);
            const call = calls++ === 0;
            const events = [
              {
                type: "message_start",
                message: {
                  id: "memory-message",
                  type: "message",
                  role: "assistant",
                  model: "synthetic-model",
                  content: [],
                  usage: { input_tokens: 1, output_tokens: 0 },
                },
              },
              ...(call
                ? [
                    {
                      type: "content_block_start",
                      index: 0,
                      content_block: {
                        type: "tool_use",
                        id: "memory-call",
                        name: selected["name"],
                        input: {},
                      },
                    },
                    {
                      type: "content_block_delta",
                      index: 0,
                      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
                    },
                    { type: "content_block_stop", index: 0 },
                  ]
                : []),
              {
                type: "message_delta",
                delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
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
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      const plugins = createPluginClient(connection, portableContributionMode);
      let dispose: (() => void) | undefined;
      try {
        await peer.openWorkspace();
        await peer.selectProfile("memory-user");
        const artifact = resolve("plugins/memory/sypi-memory-0.1.0.tgz");
        const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
        const install = async () => {
          const review = await plugins.reviewPlugin(artifact, digest);
          await plugins.approvePlugin(review.reviewId);
        };
        await install();
        const opened = await peer.openWorkspace();
        let command: Promise<PublicResult<"client.command.invoke">> | undefined;
        const workspace = createClientWorkspace({
          initialSnapshot: opened.runtime,
          initialSnapshotFrame: opened.snapshotFrame,
          profilePeer: peer,
          pluginPeer: peer,
          pluginClient: {
            ...plugins,
            invokePluginCommand: (params) => {
              assert.deepEqual(params.arguments, { text: "favorite" });
              command = plugins.invokePluginCommand(params);
              return command;
            },
          },
          presentationMode: "full",
          requestResync: (reason) => assert.fail(reason),
          sendFrame: async (frame) => {
            await connection.sendFrame(frame);
          },
        });
        const renderer = renderNode(createElement(workspace.Frame), {
          viewport: { columns: 120, rows: 42 },
          actions: workspace.actions,
        });
        let terminal: ControlObject | undefined;
        const detach = connection.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal")
            terminal = envelope.params as ControlObject;
          workspace.receiveNotification(frame);
        });
        dispose = () => {
          detach();
          assert.equal(renderer.dispose().ok, true);
          workspace.dispose();
        };
        const click = async (role: "button" | "textbox", name: string) => {
          assert.equal(
            (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
            true,
          );
          await renderer.user.idle();
        };
        const turn = async (decision: "Deny" | "Allow Once — this operation only") => {
          calls = 0;
          bodies.length = 0;
          terminal = undefined;
          await click("textbox", "Message input");
          assert.equal((await renderer.user.fill("memory")).ok, true);
          await click("button", "send");
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () => Boolean(renderer.screen.queryByRole("button", { name: "Deny" })),
            "memory consent",
          );
          assert.match(renderer.screen.captureText(), /Host-owned plugin approval/u);
          assert.match(renderer.screen.captureText(), /memory/u);
          assert.equal(calls, 1, "Provider continuation must wait for consent");
          await click("button", decision);
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () => terminal !== undefined,
            "memory turn terminal",
          );
          assert.equal(terminal?.["status"], "completed");
          await renderer.user.idle();
          const messages = bodies.at(-1)?.["messages"] as ControlObject[];
          const result = messages
            .flatMap((message) => (Array.isArray(message["content"]) ? message["content"] : []))
            .findLast((block) => (block as ControlObject)["type"] === "tool_result") as
            | ControlObject
            | undefined;
          assert.ok(result);
          assert.equal(result["is_error"] === true, decision === "Deny");
          return decision === "Deny"
            ? undefined
            : JSON.parse(JSON.parse(result["content"] as string).value.result);
        };
        if (!composer) {
          await turn("Deny");
          tool = "read";
          input = { id: "favorite" };
          assert.equal((await turn("Allow Once — this operation only")).value.record, null);
        }
        tool = "write";
        input = { id: "favorite", text: "green tea", source: "native consent" };
        assert.equal((await turn("Allow Once — this operation only")).kind, "written");
        tool = "read";
        input = { id: "favorite" };
        assert.equal(
          (await turn("Allow Once — this operation only")).value.record.text,
          "green tea",
        );
        if (composer) {
          await click("textbox", "Message input");
          assert.equal((await renderer.user.text("/memory-delete favorite")).ok, true);
          await click("button", "send");
          assert.ok(command, "Literal slash text must invoke the real plugin command");
          assert.equal(
            (await withDeadline(command, 10000, "memory-delete command")).status,
            "admitted",
          );
          assert.equal((await turn("Allow Once — this operation only")).value.record, null);
          return;
        }
        assert.equal(
          (await plugins.removePlugin("local:sypi-memory", "memory", "drain", true, true)).status,
          "removed",
        );
        await install();
        // Removing and reinstalling changes the plugin set the runtime admits against, which
        // rotates this client's selection revision. Re-opening the workspace is the host's
        // resync; submitting with the stale revision is a conflict that never reaches the model.
        await peer.openWorkspace();
        assert.equal((await turn("Allow Once — this operation only")).value.record, null);
      } finally {
        dispose?.();
        await connection.close();
        await app.close();
        makePluginFixtureWritable(root);
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
