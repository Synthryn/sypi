import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSync } from "tar";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import { activateLocalGraph } from "../../packages/runtime/src/plugins/activation.ts";
import { PluginGenerationRegistry } from "../../packages/runtime/src/plugins/generations.ts";
import { InstallReceiptStore } from "../../packages/runtime/src/plugins/install-receipts.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { migratePluginState } from "../../packages/runtime/src/plugins/state-migration.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import {
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../../packages/runtime/src/storage/private-files.ts";

const [root, boundary] = process.argv.slice(2);
assert.ok(root && boundary);
const stateDirectory = join(root, "state");
const workspaceDirectory = join(root, "workspace");
const options = { stateDirectory, workspaceDirectory };
const statePath = join(stateDirectory, "migration-state.json");
const qualification = {
  hostProtocol: "1.0.0",
  platform: `${process.platform}-${process.arch}`,
  runtimes: { node: process.versions.node },
};
const store = new InstallReceiptStore(options);
const registry = new PluginGenerationRegistry();
if (boundary === "migration" && !store.currentGraphRevisionForAdmission().packages.length) {
  const directory = join(root, "plugin");
  mkdirSync(directory);
  // Its tools are replaced below, so the official tool titles do not apply.
  const { toolTitles: _titles, ...source } = JSON.parse(
    readFileSync(new URL("../../plugins/notifications/sypi-plugin.json", import.meta.url), "utf8"),
  ) as PluginManifest;
  const manifest: PluginManifest = {
    ...source,
    identity: { ...source.identity, origin: "fixture", id: "crash" },
    entry: {
      kind: "process",
      command: "node",
      args: ["peer.mjs", "route", "null", "[]", JSON.stringify(portableContributionMode)],
    },
    platforms: [qualification.platform],
    commands: [],
    tools: [],
    hooks: [],
    requestedCapabilities: [],
    state: { schema: 1, concurrentGenerationWrites: false },
  };
  writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
  writeFileSync(
    join(directory, "peer.mjs"),
    readFileSync(new URL("./protocol-peer/live-peer.mjs", import.meta.url)),
  );
  const artifactPath = join(root, "plugin.tgz");
  createSync({ cwd: directory, gzip: true, file: artifactPath }, [
    "plugin-manifest.json",
    "peer.mjs",
  ]);
  const review = {
    manifest,
    sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
  };
  await activateLocalGraph(store, {
    packages: [{ artifactPath, review, approvalReceipt: store.approve(review, "user") }],
    requested: [manifest.identity],
    qualification,
    ready: async () => {},
  });
  writePrivateJsonAtomic(statePath, { oldFormat: "preserved" }, 4096);
}
const graph = store.currentGraphRevisionForAdmission();
// This separate registry proves only the migration writer fence, not application activation.
registry.commit(graph, [], () => graph);
let requests = 0;
const application = await startPrivateRuntimeApplication({
  ...options,
  commandPolicy: {
    grants: [{ id: "node", executable: realpathSync(process.execPath), directory: "." }],
    limits: { deadlineMs: 2000, cleanupBudgetMs: 1000, terminationGraceMs: 100 },
  },
  provider: {
    label: "Offline crash fixture",
    credentialReference: "fixture",
    modelReference: "fixture",
    selection: { accountId: "fixture", apiKey: "offline-private-crash-key", model: "fixture" },
    fetcher: async () => {
      requests++;
      process.send?.({ event: "provider", requests });
      const item =
        requests === 1
          ? {
              id: "earlier",
              type: "message",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: "Earlier transcript survives." }],
            }
          : {
              id: "command",
              type: "function_call",
              call_id: "crash-command",
              name: "command",
              arguments: JSON.stringify({
                executable: realpathSync(process.execPath),
                argv: ["-e", "require('node:fs').appendFileSync('effects.txt', 'once\\n')"],
                cwd: ".",
                why: "Record one observable effect before the crash.",
              }),
            };
      const events = [
        { type: "response.output_item.added", response_id: "response", output_index: 0, item },
        ...(item.type === "function_call"
          ? [
              {
                type: "response.function_call_arguments.done",
                response_id: "response",
                output_index: 0,
                item_id: item.id,
                arguments: item.arguments,
              },
            ]
          : []),
        { type: "response.output_item.done", response_id: "response", output_index: 0, item },
        {
          type: "response.completed",
          response_id: "response",
          response: { id: "response", status: "completed", output: [item] },
        },
      ];
      return new Response(
        events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  },
});
process.send?.({
  event: "ready",
  socketPath: application.socketPath,
  credentialPath: application.credentialPaths.user,
  graph,
  state: existsSync(statePath) ? readPrivateJson(statePath, 4096) : null,
});
process.on("message", (message) => {
  if (message === "migrate") {
    const installed = graph.packages[0];
    assert.ok(installed);
    void activateLocalGraph(store, {
      packages: [
        {
          directory: installed.directory,
          review: installed.review,
          approvalReceipt: store.approve(installed.review, "user"),
        },
      ],
      requested: [installed.review.manifest.identity],
      qualification,
      generations: { registry, bindings: () => [], replacesWriters: () => false },
      ready: async (candidate) => {
        await migratePluginState({
          registry,
          generation: graph.revision,
          path: statePath,
          maxBytes: 4096,
          previous: { schema: 1, concurrentGenerationWrites: false },
          next: { schema: 2, concurrentGenerationWrites: false },
          transform: (state) => ({ newFormat: state ?? null }),
        });
        assert.throws(
          () => registry.acquire(graph.revision, "state-writer", "late writer", statePath),
          /fenced/u,
        );
        assert.deepEqual(readPrivateJson(statePath, 4096), { oldFormat: "preserved" });
        process.send?.({ event: "migration", graph, candidate, fenced: true });
        await new Promise(() => {});
      },
    }).catch((error: unknown) => {
      throw error;
    });
  } else if (message === "inspect") {
    const writer = registry.acquire(graph.revision, "state-writer", "recovered writer", statePath);
    writer.release();
    process.send?.({
      event: "inspected",
      requests,
      graph: registry.current().graph,
      state: existsSync(statePath) ? readPrivateJson(statePath, 4096) : null,
    });
  }
});
