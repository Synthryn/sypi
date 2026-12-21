import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../packages/protocol/src/event-projection.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import type { PluginHostJson } from "../../packages/protocol/src/plugin-host-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import { PrivateEffectState } from "../../packages/runtime/src/plugins/effects.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../packages/runtime/src/service/application.ts";
import { makePluginFixtureWritable } from "../helpers/plugin-activation.ts";
import { notification, object, result } from "../helpers/service-provider-rpc.ts";

it("preserves admitted generation and late state through update, profile switch and drained removal", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-lifecycle-journey-")));
  const releasePath = join(root, "release");
  let runtime: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
  try {
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    const source = join(root, "source");
    for (const directory of [stateDirectory, workspaceDirectory, source])
      mkdirSync(directory, { mode: 0o700 });
    const command = {
      kind: "command" as const,
      contributionId: "status",
      name: "status",
      description: "Lifecycle fixture",
      placement: { surface: "command-palette" as const, position: 0 },
      handler: { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
    };
    const base = JSON.parse(
      readFileSync(
        new URL("../../plugins/notifications/sypi-plugin.json", import.meta.url),
        "utf8",
      ),
    ) as PluginManifest;
    const manifest: PluginManifest = {
      ...base,
      identity: { ...base.identity, origin: "fixture", id: "journey" },
      entry: {
        kind: "process",
        command: "node",
        args: [
          "peer.mjs",
          "route",
          "null",
          JSON.stringify([command]),
          JSON.stringify(portableContributionMode),
        ],
      },
      commands: [{ id: "status", name: "status", description: "Lifecycle fixture" }],
      hooks: [],
      requestedCapabilities: ["state.read", "state.write"],
    };
    // The external gate releases the original process after its public registration is withdrawn.
    const fixtureSource = readFileSync(
      new URL("../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
      "utf8",
    );
    const fsImport = 'import { readFileSync, writeFileSync, existsSync } from "node:fs";';
    if (!fixtureSource.includes(fsImport))
      throw new Error("Lifecycle fixture filesystem import anchor changed");
    const peerSource = fixtureSource
      .replace(
        fsImport,
        'import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";',
      )
      .replace(
        "await barrier.released;",
        `while (!existsSync(${JSON.stringify(releasePath)})) await new Promise((resolve) => setTimeout(resolve, 25));`,
      )
      .replace(
        'const reply = (request, result) => send({ jsonrpc: "2.0", id: request.id, result });',
        `const reply = (request, result) => {
        if (request.method === "plugin.invoke") {
          const path = ${JSON.stringify(root)} + "/" + request.params.invocationId + ".json";
          writeFileSync(path + ".tmp", JSON.stringify({ scope: request.params.scope, ...result }));
          renameSync(path + ".tmp", path);
        }
        send({ jsonrpc: "2.0", id: request.id, result });
      };`,
      );
    writeFileSync(join(source, "peer.mjs"), peerSource);
    const archive = (version: string, declarative = false) => {
      writeFileSync(
        join(source, "plugin-manifest.json"),
        JSON.stringify({
          ...manifest,
          identity: { ...manifest.identity, version, ...(declarative ? { id: "metadata" } : {}) },
          ...(declarative
            ? {
                entry: { kind: "declarative" },
                runtimes: [],
                commands: [],
                requestedCapabilities: [],
              }
            : {}),
        }),
      );
      const artifactPath = join(root, `${declarative ? "metadata" : "journey"}-${version}.tgz`);
      createSync({ cwd: source, gzip: true, file: artifactPath }, [
        "plugin-manifest.json",
        ...(declarative ? [] : ["peer.mjs"]),
      ]);
      return {
        artifactPath,
        sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
      };
    };
    const first = archive("0.1.0");
    const second = archive("0.1.1");
    const metadata = archive("0.1.0", true);
    const profiles = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
    for (const id of ["p", "q"])
      expect(
        profiles.create(
          {
            id,
            displayName: id,
            revision: "initial",
            sections: {
              authReferences: {
                local: { credentialReference: "account", modelReference: "model" },
              },
            },
          },
          [],
        ),
      ).toEqual([]);
    let providerCalls = 0;
    const app = (runtime = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "messages",
        label: "Offline lifecycle recording",
        credentialReference: "account",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
        maxOutputTokens: 32,
        fetcher: async () => {
          providerCalls++;
          const events = [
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
          ];
          return new Response(
            events
              .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
              .join(""),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    }));
    const client = (connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    }));
    const peer = createRemoteProfilePeer(client);
    const plugins = createPluginClient(client, portableContributionMode);
    let serial = 0;
    const rpc = async (method: string, params: ControlObject) =>
      object(
        result(
          parseRpcEnvelope(
            await client.sendFrame(encodeRpcRequest(method, `journey-${++serial}`, params)),
          ),
        ),
      );
    const attach = async (attachmentId: string) => {
      const opened = await peer.openWorkspace();
      const replay = replayEventProjection(opened.snapshotFrame, []);
      if (replay.status !== "applied") throw new Error("Invalid lifecycle session snapshot");
      return plugins.subscribeContributions(
        { attachmentId, identity: replay.projection.identity, afterCursor: "0" },
        () => {},
        (error) => {
          throw error;
        },
      );
    };
    const invoke = async (submissionId: string, arguments_: PluginHostJson) => {
      const { snapshot } = await plugins.contributionSnapshot("p-attachment");
      const record = snapshot.records.find(({ descriptor }) => descriptor.kind === "command");
      if (!record) throw new Error("Lifecycle command missing");
      return plugins.invokePluginCommand({
        attachmentId: "p-attachment",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: "p",
        expectedConfigRevision: snapshot.configRevision,
        submissionId,
        arguments: arguments_,
      });
    };
    const outcomePath = (invocationId: string) => join(root, `${invocationId}.json`);
    const outcome = async ({ invocationId }: { invocationId: string }) => {
      const path = outcomePath(invocationId);
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const watcher = watch(root, () => {
        if (existsSync(path)) resolve();
      });
      // fs.watch can drop events under heavy host load; the outcome file is the authority.
      const poll = setInterval(() => {
        if (existsSync(path)) resolve();
      }, 25);
      // Only a failure ceiling: the real child-process acknowledgement resolves this immediately.
      const timer = setTimeout(
        () => reject(new Error(`Invocation ${invocationId} did not complete`)),
        10000,
      );
      if (existsSync(path)) resolve();
      try {
        await promise;
        return object(JSON.parse(readFileSync(path, "utf8")));
      } finally {
        clearTimeout(timer);
        clearInterval(poll);
        watcher.close();
      }
    };
    let cleanup: unknown;
    await peer.openWorkspace();
    await peer.selectProfile("p");
    const review = await plugins.reviewPlugin(first.artifactPath, first.sha256);
    expect(review.impact).toMatchObject({
      status: "inspection-only",
      review: [{ executionTrust: "user-full-access", signature: "unsigned" }],
    });
    expect(review.label).toContain("do not sandbox");
    const installed = await plugins.approvePlugin(review.reviewId);
    const generation = installed.generation;
    detach = await attach("p-attachment");
    const held = await invoke("held-write", {
      request: {
        method: "host.effect.admit",
        holdEffect: "late",
        params: {
          remainingMs: 10000,
          effect: {
            kind: "state.compare-exchange",
            key: "late",
            expectedRevision: null,
            value: "original generation finished",
          },
        },
      },
    });
    expect(held).toMatchObject({ status: "admitted" });
    // The acknowledgement proves the old process has admitted its write, not merely queued it.
    expect(await outcome(await invoke("write-barrier", { effectBarrier: "late" }))).toMatchObject({
      status: "completed",
      output: { actionId: expect.any(String) },
    });
    const update = await plugins.updatePlugin(second.artifactPath, second.sha256);
    const updated = await plugins.approvePlugin(update.reviewId);
    expect(updated.generation).not.toBe(generation);
    expect(updated.packages[0]?.binding.sha256).toBe(second.sha256);

    const tampered = archive("0.1.2");
    const staged = await plugins.updatePlugin(tampered.artifactPath, tampered.sha256);
    writeFileSync(tampered.artifactPath, "tampered archive");
    await expect(plugins.approvePlugin(staged.reviewId)).rejects.toThrow(
      "private runtime request failed without changing caller authority",
    );
    const refused = await plugins.listPlugins();
    expect(refused.generation).toBe(updated.generation);
    expect(refused.packages.map(({ binding }) => binding)).toEqual(
      updated.packages.map(({ binding }) => binding),
    );
    expect(refused.packages[0]?.update).toMatchObject({
      state: "refused",
      reason: "artifact digest mismatch",
    });
    expect(await outcome(await invoke("prior-graph-control", {}))).toMatchObject({
      status: "completed",
      scope: { profileId: "p", generation: updated.generation },
    });

    const declared = await plugins.reviewPlugin(metadata.artifactPath, metadata.sha256);
    expect(declared.impact).toMatchObject({
      status: "inspection-only",
      review: expect.arrayContaining([
        expect.objectContaining({ executionTrust: "declarative-only", signature: "unsigned" }),
      ]),
    });
    await detach();
    detach = undefined;
    await peer.selectProfile("q");
    const opened = await rpc("client.runtime.open", {});
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === "q-work",
    );
    expect(
      await rpc("client.session.submit", {
        sequenceId: "q-work",
        selectionRevision: opened["selectionRevision"],
        payload: { text: "New profile work" },
      }),
    ).toMatchObject({ status: "admitted" });
    expect(await terminal).toMatchObject({
      params: {
        submissionId: "q-work",
        status: "completed",
        text: "recorded answer",
        execution: { profileId: "q" },
      },
    });
    expect(providerCalls).toBe(1);
    detach = await attach("q-attachment");
    let removalSettled = false;
    const draining = plugins
      .removePlugin("fixture", "journey", "drain", true)
      .then((removalResult) => {
        removalSettled = true;
        return removalResult;
      });
    expect((await plugins.contributionSnapshot("q-attachment")).snapshot.records).toEqual([]);
    expect(removalSettled).toBe(false);
    expect(existsSync(outcomePath(held.invocationId))).toBe(false);
    writeFileSync(releasePath, "release original work");
    expect(await outcome(held)).toMatchObject({
      status: "completed",
      scope: { profileId: "p", generation },
      output: { result: { status: "completed", effects: "known" } },
    });
    cleanup = await draining;
    expect(cleanup).toMatchObject({ status: "removed", remaining: [] });
    const state = new PrivateEffectState(stateDirectory, workspaceDirectory);
    const files = state.packageData("fixture", "journey").files;
    expect(files).toHaveLength(1);
    const file = files[0];
    if (!file) throw new Error("Original generation did not persist its late write");
    expect(JSON.parse(readFileSync(file.path, "utf8"))).toMatchObject({
      value: "original generation finished",
      mutation: { generation },
    });
    expect((await plugins.listPlugins()).packages).toEqual([]);
    await detach();
    detach = undefined;
    await peer.selectProfile("p");
    detach = await attach("p-final");
    expect((await plugins.contributionSnapshot("p-final")).snapshot.records).toEqual([]);
    process.stdout.write(
      JSON.stringify({
        evidence: "plugin-lifecycle-journey",
        executionTrust: ["user-full-access", "declarative-only"],
        sandbox: false,
        originalGeneration: generation,
        replacementGeneration: updated.generation,
        providerCalls,
        cleanup,
      }) + "\n",
    );
  } finally {
    try {
      writeFileSync(releasePath, "cleanup release");
    } finally {
      try {
        await detach?.();
      } finally {
        try {
          await connection?.close();
        } finally {
          try {
            try {
              await runtime?.waitForActiveDispatches();
            } finally {
              await runtime?.close();
            }
          } finally {
            try {
              makePluginFixtureWritable(root);
            } finally {
              rmSync(root, { recursive: true, force: true });
            }
          }
        }
      }
    }
  }
}, 30000);
