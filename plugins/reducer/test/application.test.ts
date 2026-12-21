import { readBundledPackageCatalog } from "../../../packages/runtime/src/plugins/catalog.ts";
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { createSync } from "tar";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../packages/runtime/src/service/application.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { notification, object } from "../../../tests/helpers/service-provider-rpc.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { confirmReadConsent } from "../../../tests/fixtures/private-read-consent.ts";

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) throw new TypeError("Expected textual tool result");
  return content
    .map((block: unknown) => {
      const text = object(block)["text"];
      if (typeof text !== "string") throw new TypeError("Expected text block");
      return text;
    })
    .join("");
}
function gate() {
  return Promise.withResolvers<void>();
}
function response(block: ControlObject): Response {
  const events = [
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
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: block["type"] === "tool_use" ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
async function fixture(mode: "resume" | "provider" | "projection") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-reducer-application-")));
  const stateDirectory = join(root, "state"),
    workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const path = join(workspaceDirectory, "result.txt");
  writeFileSync(path, "ordinary result\n".repeat(1600) + "ERROR: retained critical diagnostic\n");
  const selected = {
    origin: "local:sypi-reducer",
    packageId: "reducer",
    contributionId: "original-read",
  };
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const id of ["profile", "other"])
    expect(
      store.create(
        {
          id,
          displayName: id,
          revision: "saved",
          sections: {
            authReferences: {
              local: { credentialReference: "credential", modelReference: "model" },
            },
            pluginConfiguration: {
              local: {
                hostSelections: {
                  loop: { kind: "core" },
                  tools: mode === "resume" ? [selected] : [],
                },
                hostSettings: [
                  {
                    origin: selected.origin,
                    packageId: selected.packageId,
                    value: { resultProjection: { read: { maxBytes: 256 } } },
                  },
                ],
              },
            },
          },
        },
        [],
      ),
      id,
    ).toEqual([]);
  await confirmReadConsent(stateDirectory, workspaceDirectory, "profile");
  const entered = gate(),
    released = gate(),
    projected = gate(),
    retrieve = gate(),
    invoked = gate();
  const requests: ControlObject[] = [];
  let aborted = 0,
    original: ControlObject | undefined,
    projection: ControlObject | undefined;
  let app: PrivateRuntimeApplication | undefined, client: PrivateLocalConnection | undefined;
  let stopApprovals: (() => void) | undefined;
  let serial = 0;
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver for observation.
  const invoke = ProcessPluginHost.prototype.invoke;
  const observe = vi.spyOn(ProcessPluginHost.prototype, "invoke").mockImplementation(function (
    this: ProcessPluginHost,
    ...args
  ) {
    const pending = invoke.apply(this, args);
    if (args[2].id === "blocked-result") invoked.resolve();
    return pending;
  });
  const marker = join(root, "cancelled.json");
  let artifact = resolve(".cache/catalog/sypi-reducer-0.1.0.tgz");
  let packageId = "reducer",
    origin = selected.origin;
  if (mode === "projection") {
    packageId = "blocked-result";
    origin = "fixture:result";
    const directory = join(root, "fixture");
    mkdirSync(directory);
    copyFileSync(
      resolve("tests/fixtures/protocol-peer/live-peer.mjs"),
      join(directory, "peer.mjs"),
    );
    const declarations = [
      {
        kind: "transforming-hook",
        contributionId: "blocked-result",
        phase: "tool.after_result",
        handler: {
          id: "blocked-result",
          inputContract: "result-projection-input-v1",
          outputContract: "result-projection-output-v1",
        },
      },
    ];
    // Its tools are replaced below, so the official tool titles do not apply.
    const { toolTitles: _titles, ...base } = JSON.parse(
      readFileSync(resolve("plugins/reducer/sypi-plugin.json"), "utf8"),
    ) as PluginManifest;
    const manifest: PluginManifest = {
      ...base,
      identity: { ...base.identity, origin, id: packageId },
      entry: {
        kind: "process",
        command: "node",
        args: [
          "peer.mjs",
          "route",
          "null",
          JSON.stringify(declarations),
          JSON.stringify(portableContributionMode),
          "unused",
          marker,
        ],
      },
      tools: [],
      requestedCapabilities: [],
    };
    writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
    artifact = join(root, "blocked.tgz");
    createSync({ cwd: directory, file: artifact, gzip: true, portable: true }, [
      "plugin-manifest.json",
      "peer.mjs",
    ]);
  }
  const options = {
    stateDirectory,
    workspaceDirectory,
    grants: [{ id: "read", directory: ".", operations: ["read" as const] }],
    provider: {
      kind: "messages" as const,
      label: "Offline",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic" },
      maxOutputTokens: 128,
      fetcher: async (_url: unknown, init?: RequestInit) => {
        if (typeof init?.body !== "string") throw new Error("Missing model request");
        const body = JSON.parse(init.body) as ControlObject;
        requests.push(body);
        if (mode !== "projection" && requests.length === 1) {
          entered.resolve();
          const pending = Promise.withResolvers<Response>();
          const cancel = () => {
            aborted++;
            pending.reject(new DOMException("cancelled", "AbortError"));
          };
          if (init.signal?.aborted) cancel();
          else init.signal?.addEventListener("abort", cancel, { once: true });
          void released.promise.then(() => {
            init.signal?.removeEventListener("abort", cancel);
            pending.resolve(response({ type: "text", text: "released" }));
            return undefined;
          });
          return await pending.promise;
        }
        const messages = body["messages"] as { content: string | ControlObject[] }[];
        const results = messages.flatMap((message) =>
          Array.isArray(message.content)
            ? message.content.filter((block) => block["type"] === "tool_result")
            : [],
        );
        if (results.length === 0)
          return response({
            type: "tool_use",
            id: "read-original",
            name: "read",
            input: { path: "result.txt" },
          });
        if (results.length === 1) {
          const result = object(results[0]);
          const content = result["content"];
          const text = resultText(content);
          const value = JSON.parse(text) as ControlObject;
          projection = object(value["projection"]);
          unlinkSync(path);
          projected.resolve();
          await retrieve.promise;
          const tools = body["tools"] as { name: string; input_schema: { required?: string[] } }[];
          const reader = tools.find(
            (tool) =>
              tool.input_schema.required?.length === 4 &&
              ["submissionId", "effectId", "offset", "length"].every((key) =>
                tool.input_schema.required?.includes(key),
              ),
          );
          if (!reader) throw new Error("Captured original reader missing after Resume");
          return response({
            type: "tool_use",
            id: "expand-original",
            name: reader.name,
            input: { submissionId: "resume", effectId: "read-original", offset: 0, length: 8192 },
          });
        }
        const result = object(results[1]);
        const content = result["content"];
        const text = resultText(content);
        const value = JSON.parse(text) as ControlObject;
        const output = object(value["value"]);
        original = JSON.parse(
          (output["storedJsonRangeChunks"] as string[]).join(""),
        ) as ControlObject;
        return response({ type: "text", text: "stored original recovered" });
      },
    },
  };
  async function rpc(method: string, params: ControlObject = {}) {
    if (!client) throw new Error("Client unavailable");
    const result = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `reducer-${++serial}`, params)),
    );
    if (result.kind !== "response" || "error" in result) throw new Error(JSON.stringify(result));
    return object(result.result);
  }
  async function connect() {
    app = await startPrivateRuntimeApplication(options);
    client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "reducer-user",
    });
    await rpc("client.profile.select", { profileId: "profile" });
    const peer = createRemoteProfilePeer(client);
    await peer.openProfileEditor("profile");
    const guard = peer.getProfileEditorState("profile")?.guard;
    if (!guard) throw new Error("Missing profile guard");
    await peer.discardProfileEditor("profile", guard);
    stopApprovals = peer.onPluginApproval((approval) => {
      void peer.decidePluginApproval(approval, "allow-once");
    });
  }
  async function closeConnection() {
    stopApprovals?.();
    stopApprovals = undefined;
    await client?.close();
    client = undefined;
    await app?.close();
    app = undefined;
  }
  async function close() {
    released.resolve();
    retrieve.resolve();
    try {
      await closeConnection();
    } finally {
      observe.mockRestore();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    }
  }
  try {
    await connect();
    if (!client) throw new Error("Client unavailable");
    const peer = createPluginClient(client, portableContributionMode);
    const actualSha256 = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
    const entry =
      mode === "projection"
        ? undefined
        : readBundledPackageCatalog().packages.find((candidate) => candidate.id === "reducer");
    if (mode !== "projection" && !entry) throw new Error("Curated reducer is unavailable");
    const review = await peer.reviewPlugin(artifact, entry?.artifactSha256 ?? actualSha256);
    await peer.approvePlugin(review.reviewId);
  } catch (error) {
    await close();
    throw error;
  }
  return {
    root,
    rpc,
    entered,
    projected,
    retrieve,
    invoked,
    marker,
    requests,
    get aborted() {
      return aborted;
    },
    get original() {
      return original;
    },
    get projection() {
      return projection;
    },
    get client() {
      if (!client) throw new Error("Client unavailable");
      return client;
    },
    async submit(id: string) {
      const opened = await rpc("client.runtime.open");
      expect(
        await rpc("client.session.submit", {
          sequenceId: id,
          selectionRevision: opened["selectionRevision"],
          payload: { text: id },
        }),
      ).toMatchObject({ status: "admitted" });
    },
    async stop() {
      const active = object((await rpc("client.runtime.open"))["activeStop"]);
      const { status: _status, ...target } = active;
      await rpc("client.session.stop", target);
    },
    async reopen() {
      await closeConnection();
      await connect();
    },
    async remove() {
      return await createPluginClient(this.client, portableContributionMode).removePlugin(
        origin,
        packageId,
        "cancel",
        true,
      );
    },
    close,
  };
}

it("explicit reducer cancellation settles an ordinary core provider without another model call", async () => {
  const f = await fixture("provider");
  try {
    await f.submit("active");
    await f.entered.promise;
    expect(await f.remove()).toMatchObject({ status: "removed" });
    expect(f.aborted).toBe(1);
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 15000);

it("active Stop reaches a running result hook process and prevents the next provider request", async () => {
  const f = await fixture("projection");
  try {
    const terminal = notification(
      f.client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === "active",
    );
    await f.submit("active");
    await f.invoked.promise;
    await f.stop();
    await terminal;
    expect(existsSync(f.marker)).toBe(true);
    const cancelled = JSON.parse(readFileSync(f.marker, "utf8")) as { reference: unknown };
    expect(cancelled.reference).toEqual({ submissionId: "active", effectId: "read-original" });
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 15000);

it("manual Resume restores frozen reducer policy and original reader across edits and a profile switch", async () => {
  const f = await fixture("resume");
  let checkpoint = "queue admission";
  try {
    await f.submit("first");
    await f.entered.promise;
    await f.submit("resume");
    const stopped = notification(
      f.client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === "first",
    );
    checkpoint = "Stop";
    await f.stop();
    await stopped;
    checkpoint = "edit saved settings";
    const peer = createRemoteProfilePeer(f.client);
    await peer.openProfileEditor("profile");
    const guard = peer.getProfileEditorState("profile")?.guard;
    if (!guard || !peer.setPluginSettings) throw new Error("Settings editor unavailable");
    await peer.setPluginSettings(
      "profile",
      [
        {
          origin: "local:sypi-reducer",
          packageId: "reducer",
          value: { resultProjection: { read: { enabled: false } } },
        },
      ],
      guard,
    );
    const updated = peer.getProfileEditorState("profile")?.guard;
    if (!updated) throw new Error("Updated guard unavailable");
    await peer.saveProfileEditor("profile", updated);
    checkpoint = "reopen runtime";
    await f.reopen();
    checkpoint = "read restored queue";
    const queue = await f.rpc("client.queue.snapshot");
    const row = (queue["rows"] as ControlObject[]).find(
      (candidate) => object(candidate["scope"])["submissionId"] === "resume",
    );
    if (!row) throw new Error("Suspended row missing");
    expect(row["state"]).toBe("suspended");
    expect(f.requests).toHaveLength(1);
    await f.rpc("client.queue.follow", { epoch: queue["epoch"], cursor: queue["cursor"] });
    const completed = notification(f.client, "runtime.queue.changed", (notice) =>
      (object(notice.params)["rows"] as ControlObject[]).some(
        (candidate) =>
          object(candidate["scope"])["submissionId"] === "resume" &&
          candidate["state"] === "completed",
      ),
    );
    checkpoint = "explicit Resume";
    await f.rpc("client.queue.resume", { scope: row["scope"], expectedVersion: row["version"] });
    checkpoint = "receive frozen projection";
    await f.projected.promise;
    expect(f.projection).toMatchObject({ fallback: false });
    expect(Buffer.byteLength(f.projection?.["text"] as string)).toBeLessThanOrEqual(256);
    expect(f.projection?.["text"]).toContain("ERROR: retained critical diagnostic");
    checkpoint = "switch displayed profile";
    await f.rpc("client.profile.select", { profileId: "other" });
    f.retrieve.resolve();
    checkpoint = "complete original retrieval";
    await completed;
    expect(f.original).toMatchObject({
      status: "available",
      byteLength: 8192,
      reference: { submissionId: "resume", effectId: "read-original" },
    });
    expect(Buffer.from(f.original?.["base64"] as string, "base64")).toHaveLength(8192);
    expect(f.requests).toHaveLength(4);
    expect(f.aborted).toBe(1);
  } catch (error) {
    throw new Error(
      `Resume checkpoint ${checkpoint}; model requests=${f.requests.length}: ${String(error)}`,
      { cause: error },
    );
  } finally {
    await f.close();
  }
}, 20000);
