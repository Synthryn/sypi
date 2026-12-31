import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/plugin.ts";
import { archiveOf } from "../../../../apps/sypi/src/runtime/extensions-artifact.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { eventually } from "../../../helpers/eventually.ts";
import {
  makePluginFixtureWritable,
  withShortStateDirectory,
} from "../../../helpers/plugin-activation.ts";
import { harness } from "../cli/support.ts";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
// The bundler as a plugin of this repository has it; the root package does not depend on it.
const { buildSync } = createRequire(join(repository, "plugins/github/package.json"))("esbuild") as {
  buildSync: (options: object) => unknown;
};
const sdk = (entry: string) =>
  JSON.stringify(join(repository, `packages/plugin-sdk/src/${entry}.ts`));

/** An answer of the messages API: one short line of text. */
const answer = () =>
  new Response(
    [
      {
        type: "message_start",
        message: {
          id: "recorded",
          type: "message",
          role: "assistant",
          model: "synthetic-model",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "recorded answer" },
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
    { headers: { "content-type": "text/event-stream" } },
  );

const hook = (id: string) => ({
  id,
  inputContract: "hook-input-v1",
  outputContract: "hook-output-v1",
});
const seen = (id: string) => ({ id, inputContract: "observer-v1", outputContract: "observed-v1" });
const text = (nodeId: string) => ({
  requiredInteractions: ["text"],
  fallback: { kind: "text", text: nodeId },
  root: { kind: "text", nodeId, text: nodeId },
});

/** Everything a declaration can ask of a manifest, apart from what has its own manifest field. */
const DECLARATIONS = {
  watcher: [
    {
      kind: "observer",
      contributionId: "committed",
      phase: "message.committed",
      includeText: true,
      handler: seen("committed"),
    },
    { kind: "observer", contributionId: "settled", phase: "run.settled", handler: seen("settled") },
    {
      kind: "transforming-hook",
      contributionId: "before",
      phase: "message.before_request",
      includeResults: true,
      handler: hook("before"),
    },
    {
      kind: "controller",
      contributionId: "settle",
      phase: "run.before_settle",
      handler: hook("settle"),
    },
  ],
  gap: [
    { kind: "observer", contributionId: "unheard", phase: "run.settled", handler: seen("unheard") },
  ],
  // No observer and no command: each of these is all its plugin has of that sort.
  quiet: [
    {
      kind: "transforming-hook",
      contributionId: "model",
      phase: "model.before_request",
      handler: hook("model"),
    },
    {
      kind: "notification",
      contributionId: "note",
      severity: "info",
      fallback: { kind: "text", text: "Note" },
    },
    {
      kind: "component",
      contributionId: "side",
      placement: { slot: "left", position: 0 },
      ...text("side"),
    },
    {
      kind: "session-event",
      contributionId: "attached",
      phase: "session.attached",
      handler: seen("attached"),
    },
    {
      kind: "view",
      contributionId: "rows",
      viewId: "rows",
      placement: { surface: "session-panel", position: 0 },
      rich: { kind: "table", columns: ["State"], rows: [["Ready"]] },
      ...text("rows"),
    },
  ],
} as const;

/** A plugin folder as an author writes it: declarations, a `definePlugin` entry, a manifest script. */
function author(root: string, id: keyof typeof DECLARATIONS, log: string): string {
  const folder = join(root, id);
  const files = {
    "src/declarations.ts": `export const declarations = ${JSON.stringify(DECLARATIONS[id])};\n`,
    "src/main.ts": `import { appendFileSync } from "node:fs";
import { definePlugin } from ${sdk("host")};
import { declarations } from "./declarations.ts";

const ran = (what) => appendFileSync(${JSON.stringify(log)}, what + "\\n");
definePlugin({
  name: ${JSON.stringify(id)},
  declarations,
  invoke({ handlerId }) {
    ran(handlerId);
    return handlerId === "settle" ? { decision: "settle" } : { status: "unchanged" };
  },
  observe({ event }) {
    ran(event.phase);
  },
});
`,
    "manifest.ts": `import { writeFileSync } from "node:fs";
import { pluginManifest } from ${sdk("contributions")};
import { declarations } from "./src/declarations.ts";

const manifest = pluginManifest(declarations, { id: ${JSON.stringify(id)}, version: "0.1.0" });
writeFileSync("sypi-plugin.json", JSON.stringify(manifest, null, 2));
`,
    "package.json": '{"type":"module","files":["dist/main.js"]}',
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    writeFileSync(join(folder, file), content);
  }
  buildSync({
    entryPoints: [join(folder, "src/main.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: join(folder, "dist/main.js"),
  });
  execFileSync(process.execPath, ["manifest.ts"], { cwd: folder });
  return folder;
}

it("installs and runs a plugin whose manifest the SDK generated from its declarations", async () => {
  await withShortStateDirectory("sypi-sdk-", async (root) => {
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    mkdirSync(join(root, "state"), { mode: 0o700 });
    const log = join(root, "ran.log");
    writeFileSync(log, "");
    const app = await startPrivateRuntimeApplication({
      stateDirectory: join(root, "state"),
      workspaceDirectory: workspace,
      provider: {
        kind: "messages",
        label: "Offline recording",
        credentialReference: "account",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async () => answer(),
      },
    });
    const connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const plugins = createPluginClient(connection, portableContributionMode);
    try {
      for (const id of ["watcher", "quiet"] as const) {
        const folder = author(root, id, log);
        const checked = harness();
        expect(await run(["check", folder], checked), checked.stderr.join("")).toBe(0);
        const archive = archiveOf({ kind: "path", path: folder }, undefined);
        try {
          const review = await plugins.reviewPlugin(archive.path, archive.sha256);
          await plugins.approvePlugin(review.reviewId);
        } finally {
          rmSync(dirname(archive.path), { recursive: true, force: true });
        }
      }
      expect((await plugins.listPlugins()).packages).toHaveLength(2);
      // A manifest that leaves a declaration out is refused by its name.
      const gap = author(root, "gap", log);
      const file = join(gap, "sypi-plugin.json");
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), hooks: [] }));
      const archive = archiveOf({ kind: "path", path: gap }, undefined);
      try {
        const review = await plugins.reviewPlugin(archive.path, archive.sha256);
        await expect(plugins.approvePlugin(review.reviewId)).rejects.toThrow(
          /gap declares the observer "unheard", which its reviewed manifest does not cover/u,
        );
      } finally {
        rmSync(dirname(archive.path), { recursive: true, force: true });
      }
      const opened = await createRemoteProfilePeer(connection).openWorkspace();
      await connection.sendFrame(
        encodeRpcRequest("client.session.submit", "say", {
          sequenceId: "say",
          selectionRevision: opened.runtime.selectionRevision,
          payload: { text: "hello" },
        }),
      );
      const logged = async (...ran: string[]) =>
        eventually(() => {
          const lines = readFileSync(log, "utf8").split("\n");
          expect(lines).toEqual(expect.arrayContaining(ran));
        });
      await logged("before", "model", "settle", "message.committed", "run.settled");
      const second = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      try {
        await createRemoteProfilePeer(second).openWorkspace();
        await logged("session.attached");
      } finally {
        await second.close();
      }
    } finally {
      await connection.close();
      await app.close();
      makePluginFixtureWritable(root);
    }
  });
});
