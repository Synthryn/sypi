import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSync } from "tar";
import { expect, vi } from "vitest";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../packages/runtime/src/service/application/types.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeCommandApproval } from "../../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { notification } from "../../../tests/helpers/service-provider-rpc.ts";
import { makeRepo, write } from "../../../tests/helpers/git-repo.ts";

const ORIGIN = "local:sypi-shell-hooks";
const packageRoot = resolve(import.meta.dirname, "..");

/** Packs the current build into `root`: the ignored `sypi-shell-hooks-*.tgz` may be from an older build. */
function pack(root: string): string {
  for (const file of ["dist/main.js", "plugin-manifest.json"])
    if (!existsSync(join(packageRoot, file)))
      throw new Error(`${file} is missing: run \`pnpm run build\` in plugins/shell-hooks`);
  const artifact = join(root, "shell-hooks.tgz");
  createSync({ cwd: packageRoot, file: artifact, gzip: true, portable: true }, [
    "package.json",
    "sypi-plugin.json",
    "plugin-manifest.json",
    "README.md",
    "dist/main.js",
  ]);
  return artifact;
}
const PANEL = "hooks-panel";

export function reply(block: ControlObject): Response {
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

const bodyText = (init?: RequestInit): string => {
  if (typeof init?.body !== "string") throw new Error("Expected a serialized provider body");
  return init.body;
};

interface Body {
  tools: { name: string; description: string }[];
}
/** What the scripted main agent does with each request it receives (the whole serialized body). */
export type Script = (raw: string, body: Body) => Response;

export interface Options {
  /** Package settings for shell-hooks; `undefined` leaves the defaults. */
  readonly settings?: ControlObject;
  readonly parent: Script;
}

/** A real runtime with the packed plugin installed and a scripted main agent. */
export async function hooksApp(options: Options) {
  const repo = makeRepo();
  write(repo.root, "a.txt", "one\nTWO\nthree\n");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-shell-hooks-app-")));
  const stateDirectory = join(root, "state");
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory: repo.root }).create(
      {
        id: "profile",
        displayName: "Main",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "main", modelReference: "main-model" } },
          pluginConfiguration: {
            local: {
              hostSelections: { loop: { kind: "core" }, tools: [] },
              ...(options.settings
                ? {
                    hostSettings: [
                      { origin: ORIGIN, packageId: "shell-hooks", value: options.settings },
                    ],
                  }
                : {}),
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const parentBodies: string[] = [];
  const provider = {
    kind: "messages" as const,
    label: "Main",
    credentialReference: "main",
    modelReference: "main-model",
    selection: { accountId: "offline", apiKey: "synthetic-secret-key", model: "synthetic" },
    maxOutputTokens: 256,
    fetcher: async (_url: unknown, init?: RequestInit) => {
      const raw = bodyText(init);
      parentBodies.push(raw);
      return options.parent(raw, JSON.parse(raw) as Body);
    },
  };
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  const approvals: unknown[] = [];
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
  let detachApproval: (() => void) | undefined;
  let serial = 0;
  app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: repo.root,
    commandPolicy: { grants: [] },
    // Reads are what the post-tool hook tests drive; edits and writes stay ungranted.
    grants: [{ id: "hooks-read", directory: ".", operations: ["read"] }],
    provider,
  });
  connection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
    clientInstanceId: "hooks-user",
  });
  const active = connection;
  const rpc = async (method: string, params: ControlObject = {}) => {
    const response = parseRpcEnvelope(
      await active.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
    );
    if (response.kind !== "response" || !("result" in response))
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  };
  await rpc("client.profile.select", { profileId: "profile" });
  const profilePeer = createRemoteProfilePeer(active);
  await profilePeer.openProfileEditor("profile");
  const guard = profilePeer.getProfileEditorState("profile")?.guard;
  if (!guard) throw new Error("Missing profile draft guard");
  await profilePeer.discardProfileEditor("profile", guard);
  detachApproval = profilePeer.onPluginApproval((approval) => {
    approvals.push(approval);
    void profilePeer.decidePluginApproval(approval, "allow-once");
  });
  const peer = createPluginClient(active, portableContributionMode);
  // Commands the scripted model runs are approved once, as the user would.
  const detachCommands = active.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    // A file read waits for the user too; the scripted user allows it once.
    if (notice.kind === "notification" && notice.method === "runtime.approval.pending") {
      void profilePeer.decideApproval(
        notice.params as unknown as Parameters<typeof profilePeer.decideApproval>[0],
        "allow-once",
      );
      return;
    }
    if (notice.kind !== "notification" || notice.method !== "runtime.command.approval.pending")
      return;
    const request = privateRuntimeCommandApproval(notice.params);
    if (!request) return;
    void profilePeer.decideCommandApproval(
      {
        approvalId: request.approvalId,
        callId: request.callId,
        execution: request.execution,
        binding: request.bindings.decision,
      },
      "allow-once",
    );
  });
  const attach = async () => {
    const opened = (await rpc("client.runtime.open")) as unknown as PrivateRuntimeSnapshot;
    const replay = replayEventProjection(new TextEncoder().encode(opened.frame), []);
    if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
    detach = await peer.subscribeContributions(
      { attachmentId: PANEL, identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
  };
  await attach();
  const artifact = pack(root);
  const review = await peer.reviewPlugin(
    artifact,
    `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`,
  );
  await detach?.();
  detach = undefined;
  expect(
    (await rpc("client.plugins.approve", { reviewId: review.reviewId }))["packages"],
  ).toMatchObject([{ state: "active" }]);
  await attach();

  /** Sends a user message and resolves with the terminal notice of that turn. */
  async function submit(text: string) {
    const opened = await rpc("client.runtime.open");
    const sequenceId = `submit-${++serial}`;
    const terminal = notification(
      active,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === sequenceId,
    );
    await rpc("client.session.submit", {
      sequenceId,
      selectionRevision: opened["selectionRevision"],
      payload: { text },
    });
    return terminal;
  }
  /** The transcript rows a client would draw now. */
  async function transcript() {
    const opened = await rpc("client.runtime.open");
    return opened["transcript"] as readonly {
      kind: string;
      status: string;
      title: string;
      content: string;
      tool?: string;
    }[];
  }
  const snapshot = async () => JSON.stringify((await peer.contributionSnapshot(PANEL)).snapshot);
  /** Runs `/hooks <text>` and resolves with the panel as it stands afterwards. */
  async function command(text: string) {
    const current = await peer.contributionSnapshot(PANEL);
    const record = current.snapshot.records.find(
      (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "hooks",
    );
    if (!record) throw new Error("hooks command missing");
    const before = calls.mock.results.length;
    expect(
      await peer.invokePluginCommand({
        attachmentId: PANEL,
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: "profile",
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `hooks-${++serial}`,
        arguments: { text },
      }),
    ).toMatchObject({ status: "admitted" });
    const pending = calls.mock.results[before]?.value;
    if (!(pending instanceof Promise)) throw new Error("Missing process invocation");
    expect(await pending).toMatchObject({ status: "completed" });
    return snapshot();
  }
  return {
    repo,
    parentBodies,
    approvals,
    submit,
    command,
    snapshot,
    transcript,
    async close() {
      calls.mockRestore();
      detachApproval?.();
      detachCommands();
      await detach?.();
      await connection?.close();
      await app?.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
      repo.remove();
    },
  };
}
