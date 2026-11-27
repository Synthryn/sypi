import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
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
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { makePng } from "../../../apps/sypi/src/testing/fixture/png.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const ORIGIN = "local:sypi-image-gen";
const TOKEN = "image-token-0123456789";
const revisionOf = (list: Record<string, unknown>, id: string) =>
  (list["destinations"] as { id: string; revision: string }[]).find((d) => d.id === id)?.revision ??
  "";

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

// Noise does not compress: two of these encode to far more than a 64 KiB host frame.
let seed = 7;
const noise = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed & 255;
};
const PICTURE = makePng(160, 120, () => [noise(), noise(), noise()]);

it("generates pictures through a consented destination, saves them without overwriting and reports failures", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-image-gen-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  writeFileSync(join(workspaceDirectory, "ref.png"), PICTURE);

  // A stand-in image server on loopback; it records what it receives.
  const received: { url: string; type: string; auth: string; body: Buffer }[] = [];
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (chunk: Buffer) => parts.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      received.push({
        url: req.url ?? "",
        type: String(req.headers["content-type"]),
        auth: String(req.headers["authorization"]),
        body,
      });
      const generations = received.filter((r) => r.url === "/v1/images/generations").length;
      if (req.url === "/v1/images/generations" && generations === 2) {
        res.writeHead(429, { "content-type": "application/json" });
        res.end('{"error":{"message":"slow down"}}');
        return;
      }
      const n = req.url === "/v1/images/edits" ? 1 : (JSON.parse(body.toString()).n as number);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          created: 1,
          data: Array.from({ length: n }, () => ({ b64_json: PICTURE.toString("base64") })),
        }),
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  const base = `http://127.0.0.1:${address.port}`;

  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "image-profile",
        displayName: "Images",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: [
                  { origin: ORIGIN, packageId: "image-gen", contributionId: "image.generate" },
                ],
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);

  const artifact = join(packageRoot, "sypi-image-gen-0.1.0.tgz");
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const consentOperations: string[] = [];
  const results: Record<string, string> = {};
  const script: (string | null)[] = [
    '{"prompt":"A red fox, watercolor!","count":2,"size":"512x512"}',
    '{"prompt":"quota test"}',
    // A run ends after two tool rounds in this harness, so the edit is a second run.
    null,
    '{"prompt":"make it blue","reference":"ref.png"}',
  ];
  let turns = 0;
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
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
          const sent = JSON.parse(typeof init?.body === "string" ? init.body : "") as {
            tools?: { name: string }[];
            messages: {
              content: string | { type: string; tool_use_id?: string; content?: string }[];
            }[];
          };
          for (const message of sent.messages)
            if (Array.isArray(message.content))
              for (const part of message.content)
                if (part.tool_use_id) results[part.tool_use_id] = part.content ?? "";
          const input = script[turns];
          turns += 1;
          if (input === undefined || input === null) return sse([start, ...stop("end_turn")]);
          const tool = sent.tools?.find((entry) =>
            JSON.stringify(entry).includes("Generate up to four pictures"),
          );
          if (!tool) throw new Error("image.generate was not offered to the model");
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
              delta: { type: "input_json_delta", partial_json: input },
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
      clientInstanceId: "images-user",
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
    const consentConnection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "images-consent",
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
    const detach = await peer.subscribeContributions(
      { attachmentId: "images-panel", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    try {
      const review = await peer.reviewPlugin(artifact, digest);
      expect(review.binding.manifest.requestedCapabilities).toEqual(["network.request"]);
      expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
        state: "active",
      });

      const destination = (id: string, path: string) =>
        rpc("client.network.destinations.set", {
          destination: {
            id,
            credentialReference: "images",
            returnCredentialedResponseBody: true,
            maxFileBytes: 8 * 1024 * 1024,
            url: `${base}${path}`,
            method: "POST",
            allowPrivateAddresses: true,
            loopbackDevelopment: true,
          },
        });
      await destination("images", "/v1/images/generations");
      const set = await destination("images-edit", "/v1/images/edits");
      await createRemoteProfilePeer(active).setNetworkCredential?.("images", TOKEN, "Bearer");

      const editor = createRemoteProfilePeer(active);
      await editor.openWorkspace();
      expect(await editor.getPluginSettings?.(snapshot.profile.id)).toEqual([]);
      const guard = editor.getProfileEditorState(snapshot.profile.id)?.guard;
      if (!guard || !editor.setPluginSettings || !editor.saveProfileEditor)
        throw new Error("profile settings API unavailable");
      await editor.setPluginSettings(
        snapshot.profile.id,
        [
          {
            origin: ORIGIN,
            packageId: "image-gen",
            value: {
              generations: {
                destinationId: "images",
                destinationRevision: revisionOf(set, "images"),
              },
              edits: {
                destinationId: "images-edit",
                destinationRevision: revisionOf(set, "images-edit"),
              },
              model: "test-image-model",
              folder: "pictures/ai",
            },
          },
        ],
        guard,
      );
      const updated = editor.getProfileEditorState(snapshot.profile.id)?.guard;
      if (!updated) throw new Error("updated settings guard missing");
      expect(await editor.saveProfileEditor(snapshot.profile.id, updated)).toMatchObject({
        result: { status: "saved" },
      });

      const ask = async (text: string) => {
        const finished = new Promise<void>((done) => {
          const stopFrame = active.onFrame((frame) => {
            const envelope = parseRpcEnvelope(frame);
            if (
              envelope.kind === "notification" &&
              envelope.method === "runtime.session.terminal"
            ) {
              stopFrame();
              done();
            }
          });
        });
        const reopened = await rpc("client.runtime.open", {});
        await rpc("client.session.submit", {
          sequenceId: `talk-${++serial}`,
          selectionRevision: reopened["selectionRevision"] as string,
          payload: { text },
        });
        await finished;
      };
      await ask("Draw a fox, then try again");
      await ask("Now edit ref.png");
      await Promise.all(approvals);
      expect(turns).toBe(5);

      const folder = join(workspaceDirectory, "pictures", "ai");
      const files = readdirSync(folder).toSorted((a, b) => a.localeCompare(b));
      // Two pictures from the first call, one from the edit; temporary spool files are gone.
      expect(files).toHaveLength(3);
      expect(files.every((name) => /^[a-z0-9-]+\.png$/u.test(name))).toBe(true);
      expect(files.filter((name) => name.startsWith("a-red-fox-watercolor-"))).toHaveLength(2);
      for (const name of files) expect(readFileSync(join(folder, name)).equals(PICTURE)).toBe(true);

      const first = JSON.parse(results["call-1"] ?? "{}").value;
      expect(first.size).toBe("512x512");
      expect(first.model).toBe("test-image-model");
      expect(first.paths).toHaveLength(2);
      for (const path of first.paths as string[]) expect(existsSync(path)).toBe(true);
      // A refusal by the server reaches the model as text, with no picture and no failed run.
      const refused = JSON.parse(results["call-2"] ?? "{}").value;
      expect(refused.paths).toEqual([]);
      expect(refused.error).toContain("HTTP 429");
      expect(refused.error).toContain("rate limiting");
      expect(JSON.parse(results["call-4"] ?? "{}").value.paths).toHaveLength(1);

      expect(received.map((r) => r.url)).toEqual([
        "/v1/images/generations",
        "/v1/images/generations",
        "/v1/images/edits",
      ]);
      expect(JSON.parse(received[0]?.body.toString() ?? "")).toEqual({
        model: "test-image-model",
        prompt: "A red fox, watercolor!",
        n: 2,
        size: "512x512",
        response_format: "b64_json",
      });
      expect(received[2]?.type).toMatch(/^multipart\/form-data; boundary=sypi-/u);
      expect(received[2]?.body.includes(PICTURE)).toBe(true);
      expect(received[2]?.body.toString("latin1")).toContain('name="prompt"\r\n\r\nmake it blue');
      // The host attached the stored token; the plugin never supplied one and consent never held it.
      expect(received.map((r) => r.auth)).toEqual(Array(3).fill(`Bearer ${TOKEN}`));
      expect(consentOperations.filter((op) => op.includes('"network.request"'))).toHaveLength(3);
      expect(consentOperations.filter((op) => op.includes("image.generate"))).toHaveLength(3);
      expect(consentOperations.join("\n")).not.toContain(TOKEN);
    } finally {
      stopConsent();
      await detach();
      await consentConnection.close();
    }
  } finally {
    await connection?.close();
    await app?.close();
    server.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
