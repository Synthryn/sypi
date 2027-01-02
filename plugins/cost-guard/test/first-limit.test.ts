import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSync } from "tar";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { pluginDataFolder } from "../../../packages/runtime/src/plugins/host-values.ts";
import { startPrivateRuntimeApplication } from "../../../packages/runtime/src/service/application.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { makeRepo } from "../../../tests/helpers/git-repo.ts";
import { notification } from "../../../tests/helpers/service-provider-rpc.ts";
import { dayKey, Ledger } from "../src/ledger.ts";

const PACKAGE = { origin: "local:sypi-cost-guard", id: "cost-guard" };
const packageRoot = resolve(import.meta.dirname, "..");
const answer = () =>
  new Response(
    [
      {
        type: "message_start",
        message: {
          id: "message",
          type: "message",
          role: "assistant",
          model: "synthetic",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "Hello" } },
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

/** The runtime on `stateDirectory`, with the profile it makes itself on its first start. */
async function runtime(stateDirectory: string, workspaceDirectory: string) {
  let requests = 0;
  let serial = 0;
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages",
      label: "Main",
      credentialReference: "main",
      modelReference: "main-model",
      selection: { accountId: "offline", apiKey: "synthetic-secret-key", model: "synthetic" },
      maxOutputTokens: 256,
      fetcher: async () => {
        requests++;
        return answer();
      },
    },
  });
  const connection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
    clientInstanceId: "first-limit",
  });
  const rpc = async (method: string, params: ControlObject = {}) => {
    const response = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
    );
    if (response.kind !== "response" || !("result" in response))
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  };
  const profiles = createRemoteProfilePeer(connection);
  const stopApproving = profiles.onPluginApproval((approval) => {
    void profiles.decidePluginApproval(approval, "allow-once");
  });
  const plugins = createPluginClient(connection, portableContributionMode);
  const attach = async () => {
    const opened = await rpc("client.runtime.open");
    const replay = replayEventProjection(new TextEncoder().encode(opened["frame"] as string), []);
    if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
    return plugins.subscribeContributions(
      { attachmentId: "budget", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
  };
  let detach = await attach();
  return {
    requests: () => requests,
    settings: (profileId: string) => profiles.getSavedPluginSettings?.(profileId),
    async install(artifact: string) {
      const digest = createHash("sha256").update(readFileSync(artifact)).digest("hex");
      const review = await plugins.reviewPlugin(artifact, `sha256:${digest}`);
      await detach();
      await rpc("client.plugins.approve", { reviewId: review.reviewId });
      detach = await attach();
    },
    /** Sends a message and gives what the conversation shows once its turn has ended. */
    async submit(text: string) {
      const opened = await rpc("client.runtime.open");
      // A number would repeat after a restart, and the runtime takes one submission only once.
      const sequenceId = randomUUID();
      const ended = notification(
        connection,
        "runtime.session.terminal",
        (notice) => (notice.params as ControlObject)["submissionId"] === sequenceId,
      );
      await rpc("client.session.submit", {
        sequenceId,
        selectionRevision: opened["selectionRevision"],
        payload: { text },
      });
      return JSON.stringify([await ended, (await rpc("client.runtime.open"))["transcript"]]);
    },
    async close() {
      stopApproving();
      await detach();
      await connection.close();
      await app.close();
    },
  };
}

it("the lines of the README set a first limit that stops a request", async () => {
  const repo = makeRepo();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-first-limit-")));
  const stateDirectory = join(root, "state");
  mkdirSync(stateDirectory, { mode: 0o700 });
  const artifact = join(root, "cost-guard.tgz");
  createSync({ cwd: packageRoot, file: artifact, gzip: true, portable: true }, [
    "package.json",
    "sypi-plugin.json",
    "plugin-manifest.json",
    "README.md",
    "dist/main.js",
  ]);
  let app = await runtime(stateDirectory, repo.root);
  try {
    await app.install(artifact);
    const ledger = new Ledger(pluginDataFolder(stateDirectory, PACKAGE));
    const today = { sessionId: "earlier", model: "model", effectId: "earlier", at: Date.now() };
    const usage = { input: 1, output: 1, cached: null, costUsd: 5 };
    ledger.record({ ...today, day: dayKey(today.at, false) }, usage, 5, 62);
    await app.submit("Without a limit");
    expect(app.requests()).toBe(1);
    await app.close();

    const folder = join(stateDirectory, "profiles");
    const [file = ""] = readdirSync(folder).filter((name) => name.endsWith(".json"));
    const saved = readFileSync(join(folder, file), "utf8");
    const lines = /```json\n("hostSettings": [\s\S]*?)```/u.exec(
      readFileSync(join(packageRoot, "README.md"), "utf8"),
    )?.[1];
    const place = '"pluginConfiguration":{"local":{';
    expect(saved.split(place)).toHaveLength(2);
    writeFileSync(join(folder, file), saved.replace(place, `${place}\n${lines}`));

    app = await runtime(stateDirectory, repo.root);
    const { id } = JSON.parse(saved) as { id: string };
    expect(await app.settings(id)).toEqual([
      { origin: PACKAGE.origin, packageId: PACKAGE.id, value: { dailyLimit: 5 } },
    ]);
    expect(await app.submit("With the limit")).toContain(
      "today spend limit is reached ($5.00 of $5.00)",
    );
    expect(app.requests()).toBe(0);
  } finally {
    await app.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
    repo.remove();
  }
});
