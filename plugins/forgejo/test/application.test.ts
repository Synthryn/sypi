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
import { changedFiles, combinedStatus, pullRequest } from "./fixtures.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const ORIGIN = "local:sypi-forgejo";
const revisionOf = (list: Record<string, unknown>, id: string) =>
  (list["destinations"] as { id: string; revision: string }[]).find((d) => d.id === id)?.revision ??
  "";
const API = "/api/v1/repos/acme/app";
const TOKEN = "forgejo-token-0123456789";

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

it("installs, reads over a consented GET destination, and posts a comment only after the user presses Post", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-forgejo-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });

  // A stand-in Forgejo on loopback; it records every request it receives.
  const received: { method: string; url: string; body: string }[] = [];
  const authorizations: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      received.push({ method: req.method ?? "", url: req.url ?? "", body });
      authorizations.push(req.headers["authorization"]);
      const answers: Record<string, [number, unknown]> = {
        [`GET ${API}/pulls/7`]: [200, pullRequest(7, { head: "feature/x" })],
        [`GET ${API}/pulls/7/files?limit=30&page=1`]: [200, changedFiles],
        [`GET ${API}/pulls/7/reviews?limit=10&page=1`]: [200, []],
        [`GET ${API}/commits/${pullRequest(7).head.sha}/status`]: [200, combinedStatus],
        [`POST ${API}/issues/9/comments`]: [
          201,
          { html_url: "http://forge.test/acme/app/issues/9#c5" },
        ],
        [`POST ${API}/pulls/7/merge`]: [200, {}],
      };
      const [status, payload] = answers[`${req.method} ${req.url}`] ?? [
        404,
        { message: "unknown" },
      ];
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  const base = `http://127.0.0.1:${address.port}`;
  const commentUrl = `${base}${API}/issues/9/comments`;

  const settingsFor = (read: string, write: string, directory: string) => [
    {
      origin: ORIGIN,
      packageId: "forgejo",
      value: {
        baseUrl: `${base}/api/v1`,
        read: { destinationId: "forgejo-read", destinationRevision: read },
        writes: [
          { destinationId: "forgejo-comment", destinationRevision: write, url: commentUrl },
          {
            destinationId: "forgejo-repo",
            destinationRevision: directory,
            url: `${base}${API}/`,
            urlPrefix: true,
          },
        ],
      },
    },
  ];
  const selector = (contributionId: string) => ({
    origin: ORIGIN,
    packageId: "forgejo",
    contributionId,
  });
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "forgejo-profile",
        displayName: "Forgejo",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: [
                  selector("forgejo.pr.view"),
                  selector("forgejo.issue.comment"),
                  selector("forgejo.pr.merge"),
                ],
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);

  const artifact = join(packageRoot, "sypi-forgejo-0.1.0.tgz");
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
            ["Show one pull request", '{"repository":"acme/app","number":7}'],
            [
              "Propose a comment on an issue",
              '{"repository":"acme/app","number":9,"body":"Fixed in #12"}',
            ],
            ["Propose merging a pull request", '{"repository":"acme/app","number":7}'],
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
      clientInstanceId: "forgejo-user",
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
      clientInstanceId: "forgejo-consent",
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
      { attachmentId: "forgejo-panel", identity: replay.projection.identity, afterCursor: "0" },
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
    expect(review.binding.manifest.tools).toHaveLength(18);
    expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });

    // The user provisions the destinations; the package cannot grant itself any.
    const readSet = await rpc("client.network.destinations.set", {
      destination: {
        id: "forgejo-read",
        maxResponseBytes: 32768,
        credentialReference: "forgejo",
        returnCredentialedResponseBody: true,
        url: `${base}/api/v1/`,
        urlPrefix: true,
        method: "GET",
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
      },
    });
    const writeSet = await rpc("client.network.destinations.set", {
      destination: {
        id: "forgejo-comment",
        credentialReference: "forgejo",
        url: commentUrl,
        method: "POST",
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
      },
    });
    // One directory destination covers the repository's other writes (here the merge).
    const directorySet = await rpc("client.network.destinations.set", {
      destination: {
        id: "forgejo-repo",
        credentialReference: "forgejo",
        url: `${base}${API}/`,
        urlPrefix: true,
        method: "POST",
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
      },
    });
    // The user stores the Forgejo token for the destinations; it stays inside the host.
    await createRemoteProfilePeer(active).setNetworkCredential?.("forgejo", TOKEN, "token");

    // The user saves the package settings in the profile editor.
    const editor = createRemoteProfilePeer(active);
    await editor.openWorkspace();
    expect(await editor.getPluginSettings?.(snapshot.profile.id)).toEqual([]);
    const guard = editor.getProfileEditorState(snapshot.profile.id)?.guard;
    if (!guard || !editor.setPluginSettings || !editor.saveProfileEditor)
      throw new Error("profile settings API unavailable");
    await editor.setPluginSettings(
      snapshot.profile.id,
      settingsFor(
        revisionOf(readSet, "forgejo-read"),
        revisionOf(writeSet, "forgejo-comment"),
        revisionOf(directorySet, "forgejo-repo"),
      ),
      guard,
    );
    const updated = editor.getProfileEditorState(snapshot.profile.id)?.guard;
    if (!updated) throw new Error("updated settings guard missing");
    expect(await editor.saveProfileEditor(snapshot.profile.id, updated)).toMatchObject({
      result: { status: "saved" },
    });

    const panel = async () =>
      JSON.stringify((await peer.contributionSnapshot("forgejo-panel")).snapshot);
    const registered = (await peer.contributionSnapshot("forgejo-panel")).snapshot.records.flatMap(
      (entry) => (entry.descriptor.kind === "command" ? [entry.descriptor.name] : []),
    );
    expect(registered).toEqual(["forge"]);

    // The /pr command sees the saved package settings and draws the card from three GETs.
    const current = await peer.contributionSnapshot("forgejo-panel");
    const record = current.snapshot.records.find(
      (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "forge",
    );
    if (!record) throw new Error("pr command missing");
    const before = calls.mock.results.length;
    expect(
      await peer.invokePluginCommand({
        attachmentId: "forgejo-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `forgejo-${++serial}`,
        arguments: { text: "acme/app pr 7" },
      }),
    ).toMatchObject({ status: "admitted" });
    await calls.mock.results[before]?.value;
    expect(await panel()).toContain("alice  ·  feature/x → main");
    expect(
      received.map((r) => r.url.replace(/\?.*/u, "")).toSorted((x, y) => x.localeCompare(y)),
    ).toEqual(
      [
        `${API}/commits/${pullRequest(7).head.sha}/status`,
        `${API}/pulls/7`,
        `${API}/pulls/7.diff`,
        `${API}/pulls/7/files`,
        `${API}/pulls/7/reviews`,
      ].toSorted((x, y) => x.localeCompare(y)),
    );

    // The model reads a pull request, then proposes a comment: the tool stages it and the server
    // has seen no POST. Every network effect was put to the user first.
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
      payload: { text: "Comment on issue 9" },
    });
    const press = async (nodeId: string) => {
      const latest = await peer.contributionSnapshot("forgejo-panel");
      const binding = latest.viewBindings.find(
        (entry) =>
          entry.scope.viewId === "forgejo" && entry.actions.some((a) => a.nodeId === nodeId),
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "forgejo-panel",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value: { kind: "press" },
      });
    };
    // The comment tool call is waiting for the user: the card is up and nothing was sent.
    await vi.waitFor(async () => expect(await panel()).toContain("Approve: Comment on issue #9"), {
      timeout: 20000,
    });
    expect(received.every((r) => r.method === "GET")).toBe(true);
    // Every request the plugin made was put to the user first.
    expect(consentOperations.filter((op) => op.includes('"network.request"'))).toHaveLength(
      received.length,
    );
    const shown = await panel();
    expect(shown).toContain("#7 Add feature 7");
    expect(shown).toContain("alice  ·  feature/x → main");
    expect(shown).toContain("ci / test (push)");
    expect(shown).toContain("src/feature.ts");
    expect(shown).toContain("Fixed in #12");
    expect(received.filter((r) => r.method === "POST")).toEqual([]);

    // Pressing Post is the user's approval: exactly the previewed comment is sent, once, and the
    // model's tool call then completes.
    await press("approve-w1");
    // The model then proposes the merge: a second card, and still only the comment was sent.
    await vi.waitFor(
      async () => expect(await panel()).toContain("Approve: Merge pull request #7"),
      {
        timeout: 20000,
      },
    );
    expect(received.filter((r) => r.method === "POST")).toHaveLength(1);
    await press("approve-w2");
    await finished;
    await Promise.all(approvals);
    // The model's last request carries the outcome of its comment tool call.
    expect(turns).toBe(4);
    const results = (
      JSON.parse(lastRequest) as {
        messages: {
          content: string | { type: string; tool_use_id?: string; content?: string }[];
        }[];
      }
    ).messages.flatMap((message) => (Array.isArray(message.content) ? message.content : []));
    const outcome = JSON.parse(results.find((r) => r.tool_use_id === "call-2")?.content ?? "{}");
    expect(outcome.value).toMatchObject({ status: "posted", target: "acme/app#9" });
    expect(outcome.value.note).toContain("HTTP 201");
    expect(received.filter((r) => r.method === "POST")).toEqual([
      { method: "POST", url: `${API}/issues/9/comments`, body: '{"body":"Fixed in #12"}' },
      {
        method: "POST",
        url: `${API}/pulls/7/merge`,
        body: `{"Do":"merge","delete_branch_after_merge":false,"head_commit_id":"${pullRequest(7).head.sha}"}`,
      },
    ]);
    expect(consentOperations.filter((op) => op.includes('"method":"POST"'))).toHaveLength(2);
    const merged = JSON.parse(results.find((r) => r.tool_use_id === "call-3")?.content ?? "{}");
    expect(merged.value).toMatchObject({
      status: "posted",
      target: "acme/app#7: feature/x → main",
    });
    // The host attached the stored token to every request; the plugin never supplied one.
    expect(new Set(authorizations)).toEqual(new Set([`token ${TOKEN}`]));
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
}, 60000);
