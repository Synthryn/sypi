import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSync } from "tar";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import { parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { workspaceProfileSelection } from "../../packages/runtime/src/profiles/workspace-selection.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { eventually } from "./eventually.ts";
import { fakeChatServer } from "./fake-chat-server.ts";
import { hostPlatform, makePluginFixtureWritable } from "./plugin-activation.ts";

/** The provider's reply: one text block, or one tool call (a messages-API stream). */
export function modelReply(block: ControlObject): Response {
  const events = [
    {
      type: "message_start",
      message: { id: "m", type: "message", role: "assistant", model: "x", content: [], usage: {} },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: block["type"] === "tool_use" ? "tool_use" : "end_turn" },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const ORIGIN = "fixture:chat";
const handler = (id: string) => ({ id, inputContract: "json-v1", outputContract: "json-v1" });
const text = (id: string, label: string) => ({ id, kind: "text" as const, label });

/** The package: a channel `chat`, the commands `arm` and `fire`, and the view `fire` publishes. */
function packageFiles(root: string, url: string, marker: string) {
  const commands = ["arm", "fire"].map((name, position) => ({
    kind: "command" as const,
    contributionId: name,
    name,
    description: `Fixture ${name}`,
    placement: { surface: "command-palette" as const, position },
    handler: handler(name),
  }));
  const declarations = [
    ...commands,
    {
      kind: "view",
      contributionId: "chat-view",
      viewId: "chat",
      placement: { surface: "session-panel", position: 0 },
      requiredInteractions: ["group", "text"],
      fallback: { kind: "text", text: "chat" },
      root: {
        kind: "group",
        nodeId: "chat",
        label: "Chat",
        children: [{ kind: "text", nodeId: "status", text: "idle" }],
      },
      actionHandler: handler("chat-action"),
    },
  ];
  const slack = JSON.parse(
    readFileSync(resolve("plugins/slack/sypi-plugin.json"), "utf8"),
  ) as PluginManifest & Record<string, unknown>;
  const { toolTitles: _t, menus: _m, guidedSetup: _g, secretSettings: _s, ...base } = slack;
  const manifest = {
    ...base,
    platforms: [hostPlatform],
    identity: { ...slack.identity, origin: ORIGIN, id: "chat" },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "channel-peer.mjs",
        JSON.stringify({ declarations, mode: portableContributionMode, url, marker }),
      ],
    },
    commands: commands.map(({ contributionId, name, description }) => ({
      id: contributionId,
      name,
      description,
    })),
    tools: [],
    channels: [{ id: "chat", label: "Chat", hosts: ["127.0.0.1"] }],
    settings: [text("chatSenders", "Who may message"), text("chatApprovers", "Who may approve")],
    requestedCapabilities: ["channel", "presentation.publish"],
  } as unknown as PluginManifest;
  const directory = join(root, "package");
  mkdirSync(directory);
  writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
  copyFileSync(
    resolve("tests/fixtures/protocol-peer/channel-peer.mjs"),
    join(directory, "channel-peer.mjs"),
  );
  const artifact = join(root, "chat.tgz");
  createSync({ cwd: directory, file: artifact, gzip: true, portable: true }, [
    "plugin-manifest.json",
    "channel-peer.mjs",
  ]);
  return artifact;
}

export interface JourneyOptions {
  /** The model's answer to its `call`-th request (1-based). */
  respond(call: number, body: ControlObject): Response;
  /** A grant for `node` in the workspace, so a model-requested command waits for approval. */
  commands?: boolean;
  /** A grant for the files of the workspace, so a model-requested write waits for approval. */
  files?: boolean;
  /** `chatSenders`; defaults to U1 and U2. */
  senders?: string;
  /** `chatApprovers`; defaults to U1. */
  approvers?: string;
  /** A folder beside the launch workspace for the watching client's window to work in. */
  folder?: string;
  /** A second profile, `launch`, that the launch folder shows instead of the channel's profile. */
  launchProfile?: boolean;
}

/** A runtime with the channel package installed, its fake chat server and a client watching. */
export async function channelJourney(options: JourneyOptions) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-channel-e2e-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  if (options.folder) mkdirSync(join(root, options.folder));
  const marker = join(root, "fired.txt");
  const server = await fakeChatServer();
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  if (options.launchProfile) {
    store.create(
      {
        id: "launch",
        displayName: "Launch",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
        },
      },
      [],
    );
    workspaceProfileSelection(stateDirectory, workspaceDirectory).remember("launch");
  }
  store.create(
    {
      id: "profile",
      displayName: "Profile",
      revision: "saved",
      sections: {
        authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
        pluginConfiguration: {
          local: {
            hostSettings: [
              {
                origin: ORIGIN,
                packageId: "chat",
                value: {
                  chatSenders: options.senders ?? "U1 U2",
                  chatApprovers: options.approvers ?? "U1",
                },
              },
            ],
          },
        },
      },
    },
    [],
  );
  const node = realpathSync(process.execPath);
  let calls = 0;
  const bodies: ControlObject[] = [];
  const startApplication = () =>
    startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      channelLoopbackDevelopment: true,
      ...(options.folder
        ? {
            // A grant is relative to the folder a turn works in, so this one covers either folder.
            grants: [{ id: "folder", directory: ".", operations: ["read" as const] }],
          }
        : {}),
      ...(options.files
        ? {
            grants: [
              { id: "files", directory: ".", operations: ["read" as const, "write" as const] },
            ],
          }
        : {}),
      ...(options.commands
        ? {
            commandPolicy: {
              grants: [{ id: "fixture-node", executable: node, directory: "." }],
              limits: {
                // The command must finish, however slow the machine.
                deadlineMs: 60_000,
                cleanupBudgetMs: 1_000,
                terminationGraceMs: 100,
                maxStdoutBytes: 1024,
                maxStderrBytes: 1024,
              },
            },
          }
        : {}),
      provider: {
        kind: "messages",
        label: "Offline",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic" },
        maxOutputTokens: 128,
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("missing provider body");
          const body = JSON.parse(init.body) as ControlObject;
          bodies.push(body);
          return options.respond(++calls, body);
        },
      },
    });
  let application = await startApplication();
  const connections: PrivateLocalConnection[] = [];
  /** A new client of the runtime, in the session of the routed profile. */
  const connect = async () => {
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(client);
    const peer = createRemoteProfilePeer(client);
    await peer.openWorkspace(options.folder && join(root, options.folder));
    await peer.selectProfile("profile");
    return { client, peer, plugins: createPluginClient(client, portableContributionMode) };
  };
  const records: ControlObject[] = [];
  const first = await connect();
  first.client.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    if (notice.kind !== "notification" || notice.method !== "runtime.plugin.channel.record") return;
    records.push(notice.params as ControlObject);
  });
  const { plugins } = first;
  const artifact = packageFiles(root, server.url, marker);
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const review = await plugins.reviewPlugin(artifact, digest);
  await plugins.approvePlugin(review.reviewId);
  return {
    root,
    node,
    marker,
    workspaceDirectory,
    stateDirectory,
    server,
    get application() {
      return application;
    },
    /** Stops the runtime and starts it again on the same state, the way quitting and relaunching does. */
    async restart() {
      await Promise.allSettled(connections.splice(0).map((client) => client.close()));
      await application.waitForActiveDispatches();
      await application.close();
      application = await startApplication();
    },
    ...first,
    connect,
    connections: () => connections,
    records,
    bodies,
    calls: () => calls,
    /** The first record from `from` on that satisfies `match`. */
    record(match: (record: ControlObject) => boolean, from = 0) {
      return eventually(() => {
        const found = records.slice(from).find(match);
        if (!found) throw new Error(`no record; have ${JSON.stringify(records.slice(from))}`);
        return found;
      });
    },
    async close() {
      try {
        await Promise.allSettled(connections.map((client) => client.close()));
        await application.waitForActiveDispatches();
        await application.close();
        await server.close();
      } finally {
        makePluginFixtureWritable(root);
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}
