import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createSync } from "tar";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import { reply } from "../../../helpers/messages-reply.ts";
import {
  hostPlatform,
  makePluginFixtureWritable,
  withShortStateDirectory,
} from "../../../helpers/plugin-activation.ts";
import { notification, object } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { ToolSchema } from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { workspaceProfileSelection } from "../../../../packages/runtime/src/profiles/workspace-selection.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const closed = (properties: Record<string, ToolSchema>): ToolSchema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const tool: Extract<ContributionDescriptor, { kind: "tool" }> = {
  kind: "tool",
  contributionId: "watch",
  description: "Start a watcher",
  handler: { id: "watch", inputContract: "watch-input", outputContract: "watch-output" },
  inputSchemaRevision: "watch-input",
  outputSchemaRevision: "watch-output",
  inputSchema: closed({
    request: closed({
      method: { type: "string" },
      execute: { type: "boolean" },
      params: closed({
        remainingMs: { type: "integer" },
        effect: closed({
          kind: { type: "string" },
          jobId: { type: "string" },
          title: { type: "string" },
          stoppable: { type: "boolean" },
          takesInput: { type: "boolean" },
        }),
      }),
    }),
  }),
  // The peer answers with what the host replied to it; this test looks only at the job.
  outputSchema: closed({}),
  consent: { family: "plugin", capability: "tool.invoke" },
};

/** What the tool is called with: the package registers a job that never ends by itself. */
const input = {
  request: {
    method: "host.effect.admit",
    params: {
      remainingMs: 10_000,
      effect: {
        kind: "job.register",
        jobId: "watcher",
        title: "watching",
        stoppable: true,
        takesInput: false,
      },
    },
    execute: true,
  },
};

/** Packs the package whose one tool registers a job; returns its path and digest. */
function packWatcher(root: string) {
  const source = join(root, "package");
  mkdirSync(source);
  copyFileSync(resolve("tests/fixtures/protocol-peer/live-peer.mjs"), join(source, "peer.mjs"));
  const { toolTitles: _titles, ...base } = JSON.parse(
    readFileSync(resolve("plugins/reducer/sypi-plugin.json"), "utf8"),
  ) as PluginManifest;
  const manifest: PluginManifest = {
    ...base,
    platforms: [hostPlatform],
    identity: { ...base.identity, origin: "fixture", id: "watcher" },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "peer.mjs",
        "route",
        "null",
        JSON.stringify([tool]),
        JSON.stringify(portableContributionMode),
      ],
    },
    tools: [tool],
    hooks: [],
    requestedCapabilities: ["job.register"],
  };
  writeFileSync(join(source, "plugin-manifest.json"), JSON.stringify(manifest));
  const path = join(root, "watcher.tgz");
  createSync({ cwd: source, file: path, gzip: true, portable: true }, [
    "plugin-manifest.json",
    "peer.mjs",
  ]);
  return {
    path,
    sha256: `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`,
  };
}

/** A saved, selected profile that offers the package's tool. */
function selectProfile(stateDirectory: string, workspaceDirectory: string) {
  const local = {
    hostPackages: [{ origin: "fixture", packageId: "watcher", enabled: true }],
    hostSelections: {
      loop: { kind: "core" as const },
      tools: [{ origin: "fixture", packageId: "watcher", contributionId: "watch" }],
    },
  };
  const refused = openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
    {
      id: "profile",
      displayName: "profile",
      revision: "saved",
      sections: {
        authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
        pluginConfiguration: { local },
      },
    },
    [],
  );
  expect(refused).toEqual([]);
  workspaceProfileSelection(stateDirectory, workspaceDirectory).remember("profile");
}

it("counts and stops a job a plugin's tool registered as the work of the window whose turn called it", async () => {
  await withShortStateDirectory("sypi-plugin-job-", async (root) => {
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory);
    selectProfile(stateDirectory, workspaceDirectory);
    const app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "messages",
        label: "Offline",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic" },
        maxOutputTokens: 32,
        fetcher: async (_url, init) => {
          const body = JSON.parse(init?.body as string) as {
            messages: ControlObject[];
            tools: { name: string; description: string }[];
          };
          const name = body.tools.find((item) => item.description === tool.description)?.name;
          return JSON.stringify(body.messages.at(-1)).includes("tool_result")
            ? reply({ type: "text", text: "Done." })
            : reply({ type: "tool_use", id: "call", name, input });
        },
      },
    });
    const connect = async (clientInstanceId: string) => {
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
        clientInstanceId,
      });
      let serial = 0;
      const rpc = async (method: string, params: ControlObject = {}) => {
        const answer = parseRpcEnvelope(
          await connection.sendFrame(encodeRpcRequest(method, `j-${++serial}`, params)),
        );
        if (answer.kind !== "response" || "error" in answer)
          throw new Error(`${method} failed: ${JSON.stringify(answer)}`);
        return object(answer.result);
      };
      return { connection, rpc, peer: createRemoteProfilePeer(connection) };
    };
    const owner = await connect("owner");
    const joined = await connect("joined");
    try {
      const { path, sha256 } = packWatcher(root);
      if (!owner.peer.reviewPlugin || !owner.peer.approvePlugin)
        throw new Error("plugin management unavailable");
      const session = (await owner.rpc("client.runtime.open"))["session"] as ControlObject;
      await owner.peer.approvePlugin((await owner.peer.reviewPlugin(path, sha256)).reviewId);
      await joined.peer.openWorkspace();
      await joined.rpc("client.session.open", { sessionId: session["id"] as string });
      const { runtime } = await joined.peer.openWorkspace();
      joined.peer.onPluginApproval((approval: PluginApproval) => {
        void joined.peer.decidePluginApproval(approval, "allow-once");
      });
      const ended = notification(joined.connection, "runtime.session.terminal");
      await joined.rpc("client.session.submit", {
        sequenceId: "watch",
        selectionRevision: runtime.selectionRevision,
        payload: { text: "Watch the folder" },
      });
      expect(await ended).toMatchObject({ params: { status: "completed" } });
      const running = async () =>
        ((await owner.rpc("client.jobs.state"))["jobs"] as ControlObject[]).map(
          ({ label, status }) => ({ label, status }),
        );
      expect(await running()).toEqual([{ label: "watching", status: "running" }]);

      // The turn's end is announced just before its message leaves the queue.
      await eventually(async () =>
        expect(await joined.rpc("client.window.work")).toMatchObject({
          turns: false,
          background: true,
        }),
      );
      expect(await owner.rpc("client.window.work")).toMatchObject({ background: false });
      await owner.rpc("client.window.stop");
      expect(await running()).toEqual([{ label: "watching", status: "running" }]);
      await joined.rpc("client.window.stop");
      await eventually(async () =>
        expect(await running()).toEqual([{ label: "watching", status: "cancelled" }]),
      );
    } finally {
      await owner.connection.close();
      await joined.connection.close();
      await app.close();
      makePluginFixtureWritable(root);
    }
  });
});
