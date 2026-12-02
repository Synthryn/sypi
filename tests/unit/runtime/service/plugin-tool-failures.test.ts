import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi, type MockInstance } from "vitest";
import { pluginToolFixture, toolSelector } from "../../../helpers/plugin-tools.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import type { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

type Invoke = MockInstance<ProcessPluginHost["invoke"]>;
interface Event {
  readonly type: string;
  readonly [key: string]: unknown;
}

const stream = (events: readonly Event[]): Response =>
  new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
/** The model's reply: first it calls the plugin tool, then (if it is asked again) it finishes. */
const reply = (name: unknown, tool: boolean) =>
  stream([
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
    ...(tool
      ? [
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "tool_use", id: "plugin-call", name, input: {} },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: "{}" },
          },
          { type: "content_block_stop", index: 0 },
        ]
      : []),
    {
      type: "message_delta",
      delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ]);

/** The plugin tool's result as the second model request carries it; undefined when there was none. */
const heardByModel = (requests: readonly ControlObject[]): unknown => {
  const messages = (requests[1]?.["messages"] ?? []) as ControlObject[];
  const blocks = messages.flatMap((message) =>
    Array.isArray(message["content"]) ? (message["content"] as ControlObject[]) : [],
  );
  const result = blocks.find((block) => block["tool_use_id"] === "plugin-call");
  return result === undefined ? undefined : JSON.parse(result["content"] as string);
};

it.each([
  {
    label: "refused before it reached the plugin",
    stub: (calls: Invoke) =>
      calls.mockResolvedValue({
        status: "failed",
        effects: "none",
        reason: "Cannot run ssh: spawn ssh ENOENT",
      }),
    status: "failed",
    turn: "completed",
    heard: {
      status: "failed",
      operation: "plugin-tool",
      reason: "Cannot run ssh: spawn ssh ENOENT",
      trust: "untrusted",
    },
    reason: "Cannot run ssh: spawn ssh ENOENT",
  },
  {
    label: "lost after it was handed to the plugin",
    stub: (calls: Invoke) => calls.mockRejectedValue(new Error("pipe closed mid-call")),
    status: "unknown",
    turn: "failed",
    heard: undefined,
    reason: "pipe closed mid-call",
  },
])(
  "a plugin tool call $label shows its name and reason, and only a possible effect is unknown",
  async ({ stub, status, turn, reason, heard }) => {
    const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-tool-failure-")));
    const stateDirectory = join(root, "state");
    mkdirSync(stateDirectory, { mode: 0o700 });
    const runtimeId = `private-${createHash("sha256").update(stateDirectory).digest("hex").slice(0, 32)}`;
    const fixture = await pluginToolFixture("profile", undefined, runtimeId);
    const workspaceDirectory = join(fixture.root, "workspace");
    expect(
      openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
        {
          id: "profile",
          displayName: "Profile",
          revision: "saved",
          sections: {
            authReferences: {
              local: { credentialReference: "credential", modelReference: "model" },
            },
            pluginConfiguration: {
              local: { hostSelections: { loop: { kind: "core" }, tools: [toolSelector] } },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
    const requests: ControlObject[] = [];
    const app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      pluginRoute: {
        dispatcher: fixture.dispatcher,
        events: fixture.events,
        authenticateAttachment: () => false,
        permissions: () => [],
      },
      provider: {
        kind: "messages",
        label: "Offline",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async (_url, init) => {
          const body = JSON.parse(init?.body as string) as ControlObject;
          requests.push(body);
          const tools = body["tools"] as ControlObject[];
          const selected = tools.find((tool) => JSON.stringify(tool).includes("schema-sentinel"));
          return reply(selected?.["name"], requests.length === 1);
        },
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(client);
    const calls = vi.spyOn(fixture.host, "invoke");
    stub(calls);
    let decide!: (approval: PluginApproval) => void;
    const approval = new Promise<PluginApproval>((resolve) => {
      decide = resolve;
    });
    const detach = peer.onPluginApproval(decide);
    try {
      const opened = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
      );
      if (opened.kind !== "response" || "error" in opened) throw new Error("open failed");
      const terminal = notification(client, "runtime.session.terminal");
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "submit", {
          sequenceId: "submit",
          selectionRevision: (opened.result as ControlObject)["selectionRevision"],
          payload: { text: "Use selected tool" },
        }),
      );
      await peer.decidePluginApproval(await approval, "allow-once");
      expect(await terminal).toMatchObject({ params: { status: turn } });

      // The model hears why, in an ordinary result, instead of a bare policy denial.
      expect(heardByModel(requests)).toEqual(heard);

      // The saved transcript names the tool and says why, instead of a bare "tool" card.
      const reopened = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest("client.runtime.open", "reopen", {})),
      );
      if (reopened.kind !== "response" || "error" in reopened) throw new Error("reopen failed");
      const entry = ((reopened.result as ControlObject)["transcript"] as ControlObject[]).find(
        (item) => item["kind"] === "tool",
      );
      expect(entry).toMatchObject({
        tool: "route.inspect",
        status,
        input: "{}",
        content: reason,
      });
    } finally {
      detach();
      calls.mockRestore();
      await client.close();
      await app.close();
      await fixture.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
