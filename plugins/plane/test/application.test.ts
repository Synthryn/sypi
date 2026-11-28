import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeSnapshot,
} from "../../../packages/runtime/src/service/application.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import {
  createRemoteProfilePeer,
  parsePluginApproval,
} from "../../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { detail, projects, states, webItemsPage, SPACE, comments, ME } from "./fixtures.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const ORIGIN = "local:sypi-plane";
const revisionOf = (list: Record<string, unknown>, id: string) =>
  (list["destinations"] as { id: string; revision: string }[]).find((d) => d.id === id)?.revision ??
  "";
const TOKEN = "plane_api_0123456789abcdef";

const sse = (events: readonly { type: string; [key: string]: unknown }[]) =>
  new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
const start = {
  type: "message_start",
  message: {
    id: "m",
    type: "message",
    role: "assistant",
    model: "fixture",
    content: [],
    usage: { input_tokens: 1, output_tokens: 0 },
  },
};
const stop = (reason: string) => [
  {
    type: "message_delta",
    delta: { stop_reason: reason, stop_sequence: null },
    usage: { output_tokens: 1 },
  },
  { type: "message_stop" },
];

it("installs, reads through a consented X-API-Key destination and changes an item only after the user presses Post", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-plane-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });

  // A stand-in Plane on loopback; it records every request, with the credential headers it got.
  const received: { method: string; url: string; body: string }[] = [];
  const credentials: { key: string | undefined; authorization: string | undefined }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0];
      received.push({ method: req.method ?? "", url: path ?? "", body });
      credentials.push({
        key: req.headers["x-api-key"] as string | undefined,
        authorization: req.headers["authorization"],
      });
      const answers: Record<string, [number, unknown]> = {
        [`GET ${SPACE}/projects/`]: [200, projects],
        [`GET ${SPACE}/projects/p-web/states/`]: [200, states],
        [`GET ${SPACE}/projects/p-web/work-items/`]: [200, webItemsPage],
        [`GET ${SPACE}/work-items/WEB-1/`]: [200, detail],
        [`GET ${SPACE}/projects/p-web/work-items/i-1/comments/`]: [200, comments],
        [`GET /api/v1/users/me/`]: [200, ME],
        [`PATCH ${SPACE}/projects/p-web/work-items/i-1/`]: [200, { id: "i-1" }],
      };
      const [status, payload] = answers[`${req.method} ${path}`] ?? [404, { error: "unknown" }];
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  const base = `http://127.0.0.1:${address.port}`;
  const folder = `${base}${SPACE}/`;

  const settingsFor = (read: string, post: string, patch: string) => [
    {
      origin: ORIGIN,
      packageId: "plane",
      value: {
        baseUrl: base,
        workspace: "acme",
        read: { destinationId: "tracker-read", destinationRevision: read },
        writes: [
          { destinationId: "tracker-post", destinationRevision: post, url: folder, method: "POST" },
          {
            destinationId: "tracker-patch",
            destinationRevision: patch,
            url: folder,
            method: "PATCH",
          },
        ],
      },
    },
  ];
  const selector = (contributionId: string) => ({
    origin: ORIGIN,
    packageId: "plane",
    contributionId,
  });
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "plane-profile",
        displayName: "Plane",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: [selector("plane.item.list"), selector("plane.item.update")],
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);

  const artifact = join(packageRoot, "sypi-plane-0.1.0.tgz");
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  const consentOperations: string[] = [];
  let turns = 0;
  let lastRequest = "";
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
  let serial = 0;
  try {
    app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "messages",
        label: "Fixture",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
        maxOutputTokens: 512,
        fetcher: async (_url, init) => {
          const request = JSON.parse(typeof init?.body === "string" ? init.body : "") as {
            tools?: { name: string }[];
          };
          turns += 1;
          lastRequest = typeof init?.body === "string" ? init.body : "";
          const script = [
            ["List work items. Filters", '{"project":"WEB","state":"started"}'],
            ["Propose changes to a work item", '{"identifier":"WEB-1","state":"Done"}'],
          ][turns - 1];
          if (!script) return sse([start, ...stop("end_turn")]);
          const tool = request.tools?.find((entry) =>
            JSON.stringify(entry).includes(script[0] ?? ""),
          );
          if (!tool) throw new Error(`tool "${script[0]}" was not offered to the model`);
          return sse([
            start,
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "tool_use", id: `call-${turns}`, name: tool.name, input: {} },
            },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: script[1] },
            },
            { type: "content_block_stop", index: 0 },
            ...stop("tool_use"),
          ]);
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "plane-user",
    });
    const active = connection;
    const rpc = async (method: string, params: Parameters<typeof encodeRpcRequest>[2]) => {
      const response = parseRpcEnvelope(
        await active.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
      );
      if (response.kind !== "response" || !("result" in response))
        throw new Error(JSON.stringify(response));
      return response.result as Record<string, unknown>;
    };
    // The user consents to every request the host asks about; the log shows what was asked.
    // Consent arrives on its own connection so a pending view action cannot hold it up.
    const consentConnection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "plane-consent",
    });
    const consenting = createRemoteProfilePeer(consentConnection);
    const approvals: Promise<unknown>[] = [];
    const stopConsent = consentConnection.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification" || notice.method !== "runtime.plugin.approval.pending")
        return;
      const approval = parsePluginApproval(notice.params);
      consentOperations.push(approval.operation);
      approvals.push(consenting.decidePluginApproval(approval, "allow-once"));
    });

    const opened = await rpc("client.runtime.open", {});
    const snapshot = opened as unknown as PrivateRuntimeSnapshot;
    const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
    if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
    const peer = createPluginClient(connection, portableContributionMode);
    detach = await peer.subscribeContributions(
      { attachmentId: "plane-panel", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    const review = await peer.reviewPlugin(artifact, digest);
    expect(review.binding.manifest.requestedCapabilities).toEqual([
      "network.request",
      "presentation.publish",
    ]);
    expect(review.binding.manifest.tools).toHaveLength(13);
    expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });

    // The user provisions the destinations: reads, plus one POST and one PATCH folder for writes.
    const draft = {
      credentialReference: "tracker",
      returnCredentialedResponseBody: true,
      urlPrefix: true,
      allowPrivateAddresses: true,
      loopbackDevelopment: true,
    };
    const readSet = await rpc("client.network.destinations.set", {
      destination: {
        ...draft,
        id: "tracker-read",
        maxResponseBytes: 32768,
        url: `${base}/api/v1/`,
        method: "GET",
      },
    });
    await rpc("client.network.destinations.set", {
      destination: { ...draft, id: "tracker-post", url: folder, method: "POST" },
    });
    const patchSet = await rpc("client.network.destinations.set", {
      destination: { ...draft, id: "tracker-patch", url: folder, method: "PATCH" },
    });
    // The API key is stored as an X-API-Key credential; it stays inside the host.
    await createRemoteProfilePeer(active).setNetworkCredential?.("tracker", TOKEN, "X-API-Key");

    const editor = createRemoteProfilePeer(active);
    await editor.openWorkspace();
    expect(await editor.getPluginSettings?.(snapshot.profile.id)).toEqual([]);
    const guard = editor.getProfileEditorState(snapshot.profile.id)?.guard;
    if (!guard || !editor.setPluginSettings || !editor.saveProfileEditor)
      throw new Error("profile settings API unavailable");
    await editor.setPluginSettings(
      snapshot.profile.id,
      settingsFor(
        revisionOf(readSet, "tracker-read"),
        revisionOf(patchSet, "tracker-post"),
        revisionOf(patchSet, "tracker-patch"),
      ),
      guard,
    );
    const updated = editor.getProfileEditorState(snapshot.profile.id)?.guard;
    if (!updated) throw new Error("updated settings guard missing");
    expect(await editor.saveProfileEditor(snapshot.profile.id, updated)).toMatchObject({
      result: { status: "saved" },
    });

    const panel = async () =>
      JSON.stringify((await peer.contributionSnapshot("plane-panel")).snapshot);
    const current = await peer.contributionSnapshot("plane-panel");
    const record = current.snapshot.records.find(
      (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "plane",
    );
    if (!record) throw new Error("plane command missing");

    // /plane link reads the item through the read destination and puts it in the status line.
    const before = calls.mock.results.length;
    expect(
      await peer.invokePluginCommand({
        attachmentId: "plane-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `plane-${++serial}`,
        arguments: { text: "link WEB-1" },
      }),
    ).toMatchObject({ status: "admitted" });
    await calls.mock.results[before]?.value;
    await vi.waitFor(async () => expect(await panel()).toContain("Linked to this session"), {
      timeout: 20000,
    });
    const segments = (await peer.contributionSnapshot("plane-panel")).snapshot.deliveries.flatMap(
      ({ delivery }) =>
        delivery.kind === "panel" &&
        delivery.view.scope.viewId === "plane-status" &&
        delivery.view.root.kind === "text"
          ? [delivery.view.root.text]
          : [],
    );
    expect(segments).toEqual(["WEB-1 · In Progress"]);

    // The model lists items, then proposes moving one: the tool stages it and the server has seen
    // no PATCH. The linked item is noted in what the model was sent.
    const finished = new Promise<void>((done) => {
      const stopFrame = active.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal") {
          stopFrame();
          done();
        }
      });
    });
    const reopened = await rpc("client.runtime.open", {});
    await rpc("client.session.submit", {
      sequenceId: "talk",
      selectionRevision: reopened["selectionRevision"] as string,
      payload: { text: "Finish the header ticket" },
    });
    const press = async (nodeId: string) => {
      const latest = await peer.contributionSnapshot("plane-panel");
      const binding = latest.viewBindings.find(
        (entry) => entry.scope.viewId === "plane" && entry.actions.some((a) => a.nodeId === nodeId),
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "plane-panel",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value: { kind: "press" },
      });
    };
    await vi.waitFor(async () => expect(await panel()).toContain("Approve: Update WEB-1"), {
      timeout: 20000,
    });
    expect(await panel()).toContain("State: In Progress → Done");
    expect(received.filter((r) => r.method === "PATCH")).toEqual([]);
    expect(lastRequest).toContain("linked this session to Plane work item WEB-1");

    await press("approve-w1");
    await finished;
    await Promise.all(approvals);
    expect(turns).toBe(3);
    const results = (
      JSON.parse(lastRequest) as {
        messages: {
          content: string | { type: string; tool_use_id?: string; content?: string }[];
        }[];
      }
    ).messages.flatMap((message) => (Array.isArray(message.content) ? message.content : []));
    const outcome = JSON.parse(results.find((r) => r.tool_use_id === "call-2")?.content ?? "{}");
    expect(outcome.value).toMatchObject({ status: "posted", action: "Update WEB-1" });
    expect(received.filter((r) => r.method === "PATCH")).toEqual([
      {
        method: "PATCH",
        url: `${SPACE}/projects/p-web/work-items/i-1/`,
        body: '{"state":"s-done"}',
      },
    ]);
    expect(consentOperations.filter((op) => op.includes('"method":"PATCH"'))).toHaveLength(1);
    // The host attached the stored key to every request, as X-API-Key; the plugin never supplied one.
    expect(
      credentials.every((entry) => entry.key === TOKEN && entry.authorization === undefined),
    ).toBe(true);
    expect(consentOperations.join("\n")).not.toContain(TOKEN);
    stopConsent();
    await consentConnection.close();
  } finally {
    calls.mockRestore();
    await detach?.();
    await connection?.close();
    await app?.close();
    server.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
