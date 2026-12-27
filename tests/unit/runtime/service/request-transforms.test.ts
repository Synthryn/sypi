import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSync } from "tar";
import { expect, it, vi } from "vitest";
import { confirmReadConsent } from "../../../fixtures/private-read-consent.ts";
import { hostPlatform, makePluginFixtureWritable } from "../../../helpers/plugin-activation.ts";
import { notification, object } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

function response(block: ControlObject): Response {
  const events = [
    {
      type: "message_start",
      message: { id: "m", type: "message", role: "assistant", model: "m", content: [], usage: {} },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: block["type"] === "tool_use" ? "tool_use" : "end_turn" },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function signalled(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  const settled: { resolve?: () => void } = {};
  const promise = new Promise<void>((settle) => {
    settled.resolve = settle;
  });
  return { promise, resolve: () => settled.resolve?.() };
}

function eventFrame(params: unknown): ControlObject {
  const frame = object(params)["frame"];
  if (typeof frame !== "string") throw new Error("event frame missing");
  return object(JSON.parse(frame));
}

function hook(contributionId: string, phase: string) {
  return {
    kind: "transforming-hook",
    contributionId,
    phase,
    handler: {
      id: contributionId,
      inputContract: "hook-input-v1",
      outputContract: "hook-output-v1",
    },
  };
}

it("installed request transforms shape the sent request and run the transformed tool", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-request-transforms-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  writeFileSync(join(workspaceDirectory, "original.txt"), "original bytes\n");
  writeFileSync(join(workspaceDirectory, "redirected.txt"), "redirected bytes\n");
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(
    store.create(
      {
        id: "profile",
        displayName: "Profile",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          instructions: { local: { text: "Core instructions." } },
        },
      },
      [],
    ),
  ).toEqual([]);
  await confirmReadConsent(stateDirectory, workspaceDirectory, "profile");

  const directory = join(root, "package");
  mkdirSync(directory);
  copyFileSync(resolve("tests/fixtures/protocol-peer/live-peer.mjs"), join(directory, "peer.mjs"));
  const declarations = [
    hook("tag-a", "model.before_request"),
    hook("tag-b", "model.before_request"),
    hook("redirect", "tool.before_effect"),
  ];
  // Its tools are replaced below, so the official tool titles do not apply.
  const { toolTitles: _titles, ...base } = JSON.parse(
    readFileSync(resolve("plugins/reducer/sypi-plugin.json"), "utf8"),
  ) as PluginManifest;
  const manifest: PluginManifest = {
    ...base,
    platforms: [hostPlatform],
    identity: { ...base.identity, origin: "fixture:transforms", id: "transforms" },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "peer.mjs",
        "route",
        "null",
        JSON.stringify(declarations),
        JSON.stringify(portableContributionMode),
      ],
    },
    tools: [],
    hooks: [
      { event: "model.before_request", activation: "enabled" },
      { event: "tool.before_effect", activation: "enabled" },
    ],
    requestedCapabilities: [],
  };
  writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
  const artifact = join(root, "transforms.tgz");
  createSync({ cwd: directory, file: artifact, gzip: true, portable: true }, [
    "plugin-manifest.json",
    "peer.mjs",
  ]);

  const requests: ControlObject[] = [];
  let invocations = 0;
  let started = signalled();
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
  const invoke = ProcessPluginHost.prototype.invoke;
  const observe = vi.spyOn(ProcessPluginHost.prototype, "invoke").mockImplementation(function (
    this: ProcessPluginHost,
    ...args
  ) {
    if (["tag-a", "tag-b", "redirect"].includes(args[2].id)) invocations++;
    const result = invoke.apply(this, args);
    if (args[2].id === "tag-a") started.resolve();
    return result;
  });
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    grants: [{ id: "read", directory: ".", operations: ["read"] }],
    provider: {
      kind: "messages",
      label: "Offline",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic" },
      maxOutputTokens: 128,
      fetcher: async (_url: unknown, init?: RequestInit) => {
        if (typeof init?.body !== "string") throw new Error("missing request body");
        requests.push(JSON.parse(init.body) as ControlObject);
        return requests.length === 1
          ? response({
              type: "tool_use",
              id: "read-1",
              name: "read",
              input: { path: "original.txt" },
            })
          : requests.length === 3
            ? response({
                type: "tool_use",
                id: "workspace-1",
                name: "workspace_search",
                input: {
                  query: "original",
                  excludes: [],
                  maxFiles: 10,
                  maxBytes: 1024,
                  maxResults: 10,
                },
              })
            : response({ type: "text", text: "done" });
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  let serial = 0;
  const rpc = async (method: string, params: ControlObject = {}) => {
    const reply = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `transform-${++serial}`, params)),
    );
    if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
    return object(reply.result);
  };
  try {
    await rpc("client.profile.select", { profileId: "profile" });
    const plugins = createPluginClient(client, portableContributionMode);
    const review = await plugins.reviewPlugin(
      artifact,
      `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`,
    );
    await plugins.approvePlugin(review.reviewId);
    const opened = await rpc("client.runtime.open");
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === "transformed",
    );
    expect(
      await rpc("client.session.submit", {
        sequenceId: "transformed",
        selectionRevision: opened["selectionRevision"],
        payload: { text: "Read original.txt" },
      }),
    ).toMatchObject({ status: "admitted" });
    expect(object((await terminal).params)).toMatchObject({ status: "completed", text: "done" });

    expect(requests).toHaveLength(2);
    const sent = JSON.stringify(requests[0]);
    // Both model transforms applied, in their captured order, after the core instructions.
    expect(sent.indexOf("Core instructions.")).toBeGreaterThanOrEqual(0);
    expect(sent.indexOf("[tag-a]")).toBeGreaterThan(sent.indexOf("Core instructions."));
    expect(sent.indexOf("[tag-b]")).toBeGreaterThan(sent.indexOf("[tag-a]"));
    // The read ran on the transformed path; the model's original path was not read.
    const followup = JSON.stringify(requests[1]);
    expect(followup).toContain("redirected bytes");
    expect(followup).not.toContain("original bytes");
    // Instructions containing the provider credential are refused before any plugin sees them.
    const invokedBefore = invocations;
    await rpc("client.profile.instructions.set", {
      profileId: "profile",
      text: "Use synthetic-key carefully.",
    });
    await rpc("client.profile.save", { profileId: "profile" });
    const leaked = await rpc("client.runtime.open");
    const leakTerminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === "credential",
    );
    await rpc("client.session.submit", {
      sequenceId: "credential",
      selectionRevision: leaked["selectionRevision"],
      payload: { text: "hello" },
    });
    expect(object((await leakTerminal).params)["status"]).not.toBe("completed");
    expect(invocations).toBe(invokedBefore);
    expect(requests).toHaveLength(2);
    // Stop while a request hook runs is an ordinary stop: nothing is sent and the turn stops.
    // The fixture peer delays its reply for instructions containing "Hold.".
    await rpc("client.profile.instructions.set", {
      profileId: "profile",
      text: "Hold.",
    });
    await rpc("client.profile.save", { profileId: "profile" });
    started = signalled();
    const stoppable = await rpc("client.runtime.open");
    const accepted = notification(client, "runtime.session.event", (notice) => {
      const frame = eventFrame(notice.params);
      const event = object(frame["event"]);
      return event["kind"] === "submission.accepted" && event["submissionId"] === "stopped";
    });
    const stoppedTerminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === "stopped",
    );
    await rpc("client.session.submit", {
      sequenceId: "stopped",
      selectionRevision: stoppable["selectionRevision"],
      payload: { text: "hello" },
    });
    const frame = eventFrame((await accepted).params);
    await started.promise;
    await rpc("client.session.stop", {
      identity: frame["identity"],
      submissionId: "stopped",
      execution: object(frame["event"])["execution"],
    });
    const stoppedNotice = object((await stoppedTerminal).params);
    expect(stoppedNotice["status"]).toBe("stopped");
    // No request was sent, so the stop is known-safe rather than an unknown outcome.
    expect(stoppedNotice["outcomeUnknown"]).not.toBe(true);
    expect(requests).toHaveLength(2);
    const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    try {
      const submission = await journal.readUserSubmission(
        object(object(JSON.parse(opened["frame"] as string))["identity"]) as never,
        "transformed",
      );
      expect(submission?.effects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ effectId: "read-1", outcome: "completed" }),
        ]),
      );
    } finally {
      await journal.close();
    }
    await rpc("client.profile.instructions.set", {
      profileId: "profile",
      text: "Core instructions.",
    });
    await rpc("client.profile.save", { profileId: "profile" });
    const workspaceOpened = await rpc("client.runtime.open");
    const workspaceTerminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === "workspace",
    );
    await rpc("client.session.submit", {
      sequenceId: "workspace",
      selectionRevision: workspaceOpened["selectionRevision"],
      payload: { text: "Search the workspace" },
    });
    expect(object((await workspaceTerminal).params)).toMatchObject({ status: "completed" });
    expect(requests).toHaveLength(4);
    const messages = requests[3]?.["messages"] as ControlObject[];
    const content = messages.at(-1)?.["content"] as ControlObject[];
    const result = content.find((block) => block["type"] === "tool_result");
    expect(JSON.parse(result?.["content"] as string)).toMatchObject({
      status: "completed",
      operation: "workspace-search",
      matches: [{ path: "original.txt", offset: 0 }],
    });
  } finally {
    await client.close();
    await app.close();
    observe.mockRestore();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
