import { version } from "../../packages/runtime/src/package-version.ts";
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
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import { ProcessPluginHost } from "../../packages/runtime/src/plugins/process-host.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { confirmReadConsent } from "../fixtures/private-read-consent.ts";
import { makePluginFixtureWritable } from "../helpers/plugin-activation.ts";
import { notification, object } from "../helpers/service-provider-rpc.ts";

function response(block: ControlObject) {
  const events = [
    {
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "synthetic",
        content: [],
        usage: {},
      },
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

async function fixture(extensionLoop = false) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-workflow-impact-")));
  const stateDirectory = join(root, "state"),
    workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  writeFileSync(join(workspaceDirectory, "review.txt"), "review input\n");
  writeFileSync(
    join(workspaceDirectory, "result.txt"),
    "ordinary line\n".repeat(800) + "ERROR: preserve diagnostic\n",
  );
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "profile",
        displayName: "Profile",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          instructions: { local: { text: "Composition base" } },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: extensionLoop
                  ? {
                      kind: "extension",
                      selector: {
                        origin: "fixture:composition",
                        packageId: "loop",
                        contributionId: "loop",
                      },
                    }
                  : { kind: "core" },
                tools: [],
              },
              hostChildWork: {
                roles: [
                  {
                    origin: extensionLoop ? "fixture:composition" : "local:sypi-subagents",
                    packageId: extensionLoop ? "loop" : "subagents",
                    contributionId: extensionLoop ? "loop" : "delegate",
                    roleId: "review",
                    revision: "role-1",
                    label: "Offline reviewer",
                    credentialReference: "child",
                    modelReference: "child-model",
                    effort: null,
                    instructions: "Review the explicit task",
                    tools: [],
                    fileGrantIds: [],
                  },
                ],
                limits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
              },
              hostSettings: [
                {
                  origin: "local:sypi-reducer",
                  packageId: "reducer",
                  value: { resultProjection: { read: { maxBytes: 256 } } },
                },
              ],
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  await confirmReadConsent(stateDirectory, workspaceDirectory, "profile");
  const requests: ControlObject[] = [];
  let readNext = false;
  let reviewing = false;
  // Replies a review has given; a nudge after its JSON answer is met the way a model in plan mode
  // meets it, by calling plan__submit, then with prose.
  let reviewReplies = 0;
  const invokes = vi.spyOn(ProcessPluginHost.prototype, "invoke");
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
      fetcher: async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("Missing provider body");
        const body = object(JSON.parse(init.body));
        requests.push(body);
        if (readNext) {
          readNext = false;
          return response({
            type: "tool_use",
            id: `read-${requests.length}`,
            name: "read",
            input: { path: reviewing ? "review.txt" : "result.txt" },
          });
        }
        if (reviewing && reviewReplies > 0)
          return reviewReplies++ === 1
            ? response({
                type: "tool_use",
                id: `submit-${requests.length}`,
                name: "plan__submit",
                input: { title: "Review", steps: ["Answer the review"], risks: [] },
              })
            : response({ type: "text", text: "Submitted." });
        if (reviewing) {
          reviewReplies = 1;
          const messages = body["messages"] as ControlObject[];
          const text = messages
            .flatMap((message) =>
              typeof message["content"] === "string"
                ? [message["content"]]
                : (message["content"] as ControlObject[]).map((block) => block["text"]),
            )
            .filter((value): value is string => typeof value === "string")
            .join("\n");
          const request = text.split("\n").find((line) => line.startsWith('{"plan":'));
          if (!request) throw new Error("Missing review request");
          const stages = object(JSON.parse(request))["stages"] as string[];
          return response({
            type: "text",
            text: JSON.stringify({
              files: [{ path: "review.txt", text: "review input\n" }],
              stages: stages.map((stage) => ({ stage, findings: [] })),
            }),
          });
        }
        return response({ type: "text", text: "done" });
      },
    },
    additionalProviders: [
      {
        kind: "messages",
        label: "Offline child",
        credentialReference: "child",
        modelReference: "child-model",
        selection: {
          accountId: "account",
          apiKey: "synthetic-child-key",
          model: "synthetic-child",
        },
        maxOutputTokens: 128,
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("Missing child provider body");
          requests.push(object(JSON.parse(init.body)));
          return response({ type: "text", text: "Measured child result" });
        },
      },
    ],
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  const plugins = createPluginClient(client, portableContributionMode);
  let sequence = 0;
  const rpc = async (method: string, params: ControlObject = {}) => {
    const reply = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `impact-${++sequence}`, params)),
    );
    if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
    return object(reply.result);
  };
  await peer.openWorkspace();
  await peer.selectProfile("profile");
  const opened = await peer.openWorkspace();
  const detach = await plugins.subscribeContributions(
    { attachmentId: "impact", identity: opened.runtime.projection.identity, afterCursor: "0" },
    () => {},
    (error) => {
      throw error;
    },
  );
  return {
    root,
    peer,
    plugins,
    invokes,
    async install(artifact: string) {
      const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
      const review = await plugins.reviewPlugin(artifact, digest);
      await plugins.approvePlugin(review.reviewId);
      await peer.discardDraft("profile");
      await peer.loadDraft("profile");
      return { digest, review };
    },
    async turn(read = true, expectedStatus = "completed") {
      const before = requests.length,
        invoked = invokes.mock.calls.length;
      readNext = read;
      const submissionId = `turn-${++sequence}`;
      const terminal = notification(
        client,
        "runtime.session.terminal",
        (notice) => object(notice.params)["submissionId"] === submissionId,
      );
      const current = await rpc("client.runtime.open");
      expect(
        await rpc("client.session.submit", {
          sequenceId: submissionId,
          selectionRevision: current["selectionRevision"],
          payload: { text: "Read result.txt once" },
        }),
      ).toMatchObject({ status: "admitted" });
      const ended = object((await terminal).params);
      const invocations = await Promise.all(
        invokes.mock.results.slice(invoked).map((result) => result.value),
      );
      if (expectedStatus !== "completed") expect(ended["outcomeUnknown"]).not.toBe(true);
      expect(
        ended,
        JSON.stringify({ invocations, status: ended["status"], text: ended["text"] }),
      ).toMatchObject(
        expectedStatus === "completed"
          ? { status: "completed", text: "done" }
          : { status: expectedStatus },
      );
      const sent = requests.slice(before);
      // The last request carries the whole turn's history, so a result is counted once even when a
      // turn-end controller kept the turn going for another request.
      const messages = (sent.at(-1)?.["messages"] ?? []) as ControlObject[];
      const results = messages
        .flatMap((message) =>
          Array.isArray(message["content"]) ? message["content"].map(object) : [],
        )
        .filter(
          (block) =>
            block["type"] === "tool_result" && block["tool_use_id"] === `read-${before + 1}`,
        );
      expect(results).toHaveLength(read ? 1 : 0);
      expect(JSON.stringify(results)).toContain(read ? "preserve diagnostic" : "[]");
      return {
        requests: sent,
        modelRequests: sent.length,
        toolCalls: results.length,
        handlers: invokes.mock.calls.slice(invoked).map((call) => call[2].id),
        invocations,
      };
    },
    async command(name: string, text?: string) {
      const current = await plugins.contributionSnapshot("impact");
      const record = current.snapshot.records.find(
        (entry) =>
          entry.state === "eligible" &&
          entry.descriptor.kind === "command" &&
          entry.descriptor.name === name,
      );
      if (!record) throw new Error(`Missing installed command ${name}`);
      reviewing = name === "plan-review";
      readNext = reviewing;
      reviewReplies = 0;
      const before = requests.length,
        invoked = invokes.mock.results.length;
      expect(
        await plugins.invokePluginCommand({
          attachmentId: "impact",
          command: { registrationId: record.registrationId, expectedRevision: record.revision },
          profileId: "profile",
          expectedConfigRevision: current.snapshot.configRevision,
          submissionId: `command-${++sequence}`,
          arguments: text === undefined ? null : { text },
        }),
      ).toMatchObject({ status: "admitted" });
      const outcome = await invokes.mock.results[invoked]?.value;
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: "completed" });
      const sent = requests.slice(before);
      const toolCalls = sent
        .flatMap((request) => request["messages"] as ControlObject[])
        .flatMap((message) =>
          Array.isArray(message["content"]) ? message["content"].map(object) : [],
        )
        .filter(
          (block) =>
            block["type"] === "tool_result" &&
            typeof block["tool_use_id"] === "string" &&
            Array.from(
              { length: sent.length },
              (_, index) => `read-${before + index + 1}`,
            ).includes(block["tool_use_id"]),
        );
      reviewing = false;
      return {
        modelRequests: sent.length,
        toolCalls: new Set(toolCalls.map((block) => block["tool_use_id"])).size,
        handlers: invokes.mock.calls.slice(invoked).map((call) => call[2].id),
      };
    },
    async close() {
      try {
        await detach();
        await client.close();
        await app.waitForActiveDispatches();
        await app.close();
      } finally {
        invokes.mockRestore();
        makePluginFixtureWritable(root);
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

function transformArchive(root: string, id: string, contributions: string[]) {
  return contributionArchive(
    root,
    id,
    contributions.map((contributionId) => ({
      kind: "transforming-hook",
      contributionId,
      phase: "model.before_request",
      handler: {
        id: contributionId,
        inputContract: "hook-input-v1",
        outputContract: "hook-output-v1",
      },
    })),
  );
}

function contributionArchive(root: string, id: string, declarations: ControlObject[]) {
  const directory = join(root, id);
  mkdirSync(directory);
  copyFileSync(resolve("tests/fixtures/protocol-peer/live-peer.mjs"), join(directory, "peer.mjs"));
  copyFileSync(
    resolve("tests/fixtures/protocol-peer/customization.mjs"),
    join(directory, "customization.mjs"),
  );
  // Its tools are replaced below, so the official tool titles do not apply.
  const { toolTitles: _titles, ...base } = JSON.parse(
    readFileSync(resolve("plugins/reducer/sypi-plugin.json"), "utf8"),
  ) as PluginManifest;
  const manifest: PluginManifest = {
    ...base,
    identity: { ...base.identity, origin: "fixture:composition", id },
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
    loops: declarations.filter((item) => item["kind"] === "loop") as unknown as NonNullable<
      PluginManifest["loops"]
    >,
    hooks: [
      { event: "model.before_request", activation: "enabled" },
      { event: "message.before_request", activation: "enabled" },
    ],
    requestedCapabilities: [],
  };
  writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
  const artifact = join(root, `${id}.tgz`);
  createSync({ cwd: directory, file: artifact, gzip: true, portable: true }, [
    "plugin-manifest.json",
    "peer.mjs",
    "customization.mjs",
  ]);
  return artifact;
}

const entry = (packageId: string) => ({ origin: "fixture:composition", packageId });

it("installed workflow hooks compose in user order and last replacement wins", async () => {
  const f = await fixture();
  try {
    await f.install(resolve(`.cache/catalog/sypi-reducer-${version()}.tgz`));
    // Install in the opposite order to the first user selection.
    await f.install(transformArchive(f.root, "b", ["tag-b"]));
    await f.install(transformArchive(f.root, "a", ["tag-a"]));
    await f.install(transformArchive(f.root, "disabled", ["tag-disabled"]));
    await f.plugins.setPluginEnabled("fixture:composition", "disabled", "profile", false);
    if (!f.peer.setPluginExecutionOrder) throw new Error("Missing execution-order API");
    for (const ids of [
      ["a", "b"],
      ["b", "a"],
    ]) {
      await f.peer.discardDraft("profile");
      await f.peer.loadDraft("profile");
      await f.peer.setPluginExecutionOrder("profile", ids.map(entry));
      expect((await f.peer.saveDraft("profile")).status).toBe("saved");
      const run = await f.turn();
      expect(run.modelRequests).toBe(2);
      expect(run.toolCalls).toBe(1);
      expect(run.handlers.filter((id) => id === "reduce")).toHaveLength(1);
      expect(run.handlers).not.toContain("tag-disabled");
      expect(run.requests.length).toBeGreaterThan(0);
      for (const request of run.requests) {
        const text = JSON.stringify(request["system"]);
        expect(text.indexOf(`[tag-${ids[0]}]`)).toBeGreaterThanOrEqual(0);
        expect(text.indexOf(`[tag-${ids[1]}]`)).toBeGreaterThan(text.indexOf(`[tag-${ids[0]}]`));
        expect(text).not.toContain("tag-disabled");
      }
      expect(JSON.stringify(run.requests[1])).toContain("reducer");
    }
    await f.plugins.setPluginEnabled("fixture:composition", "a", "profile", false);
    await f.plugins.setPluginEnabled("fixture:composition", "b", "profile", false);
    await f.install(transformArchive(f.root, "replace-a", ["replace-a"]));
    await f.install(transformArchive(f.root, "replace-b", ["replace-b"]));
    for (const ids of [
      ["replace-a", "replace-b"],
      ["replace-b", "replace-a"],
    ]) {
      await f.peer.setPluginExecutionOrder("profile", ids.map(entry));
      expect((await f.peer.saveDraft("profile")).status).toBe("saved");
      const run = await f.turn(false);
      expect(new Set(run.handlers)).toEqual(new Set(ids));
      expect(JSON.stringify(run.requests[0]?.["system"])).toContain(`[${ids[1]}]`);
      expect(JSON.stringify(run.requests[0]?.["system"])).not.toContain(`[${ids[0]}]`);
    }
  } finally {
    await f.close();
  }
}, 40_000);

it("a message hook reads the provider's stored replies but cannot rewrite them", async () => {
  const f = await fixture();
  try {
    await f.install(
      contributionArchive(f.root, "tag", [
        {
          kind: "transforming-hook",
          contributionId: "message-tag",
          phase: "message.before_request",
          handler: {
            id: "message-tag",
            inputContract: "hook-input-v1",
            outputContract: "hook-output-v1",
          },
        },
      ]),
    );
    // Only the user's message exists on the first request; the tag lands on it.
    const first = await f.turn(false);
    expect(JSON.stringify(first.requests[0]?.["messages"])).toContain("[message-tag]");
    // The second request carries the stored reply; the hook tags it too, and that fails closed.
    const second = await f.turn(false, "failed");
    expect(JSON.stringify(second.invocations)).toContain('"role":"assistant","text":"done');
    expect(second.requests).toEqual([]);
  } finally {
    await f.close();
  }
}, 40_000);

it("installed extension loops compose request transforms and refuse failed or authority-changing hooks", async () => {
  const f = await fixture(true);
  try {
    await f.install(
      contributionArchive(f.root, "loop", [
        {
          kind: "loop",
          contributionId: "loop",
          label: "Request loop",
          handler: {
            id: "request-loop",
            inputContract: "turn.loop.input.v1",
            outputContract: "turn.loop.output.v1",
          },
          inputContract: "turn.loop.input.v1",
          outputContract: "turn.loop.output.v1",
        },
        {
          kind: "transforming-hook",
          contributionId: "message-tag",
          phase: "message.before_request",
          handler: {
            id: "message-tag",
            inputContract: "hook-input-v1",
            outputContract: "hook-output-v1",
          },
        },
      ]),
    );
    await f.install(transformArchive(f.root, "a", ["tag-a"]));
    await f.install(transformArchive(f.root, "b", ["tag-b"]));
    if (!f.peer.setPluginExecutionOrder) throw new Error("Missing execution-order API");
    for (const ids of [
      ["a", "b"],
      ["b", "a"],
    ]) {
      await f.peer.setPluginExecutionOrder("profile", ids.map(entry));
      expect((await f.peer.saveDraft("profile")).status).toBe("saved");
      const run = await f.turn(false);
      expect(run.modelRequests).toBe(1);
      expect(JSON.stringify(run.requests[0]?.["messages"])).toContain("[message-tag]");
      expect(run.handlers.filter((id) => id.startsWith("tag-"))).toEqual(
        ids.map((id) => `tag-${id}`),
      );
      const text = JSON.stringify(run.requests[0]?.["system"]);
      expect(text.indexOf(`[tag-${ids[0]}]`)).toBeGreaterThanOrEqual(0);
      expect(text.indexOf(`[tag-${ids[1]}]`)).toBeGreaterThan(text.indexOf(`[tag-${ids[0]}]`));
    }
    for (const id of ["fail-transform", "add-tools"]) {
      await f.install(transformArchive(f.root, id, [id]));
      const run = await f.turn(false, "failed");
      expect(run.requests).toEqual([]);
      expect(run.handlers).toContain(id);
      const loop = run.invocations.find(
        (result) =>
          result.status === "completed" && typeof object(result.output)["finalText"] === "string",
      );
      expect(loop?.status).toBe("completed");
      if (loop?.status !== "completed") throw new Error("Missing loop result");
      expect(JSON.parse(object(loop.output)["finalText"] as string)).toMatchObject({
        status: "failed",
        effects: "none",
      });
      await f.plugins.setPluginEnabled("fixture:composition", id, "profile", false);
    }
  } finally {
    await f.close();
  }
}, 40_000);

it("a failed request transform fences both admitted and new loop child effects", async () => {
  const f = await fixture(true);
  const errors: unknown[] = [];
  const detach = f.peer.onPluginApproval((approval) => {
    void f.peer.decidePluginApproval(approval, "allow-once").catch((error: unknown) => {
      errors.push(error);
    });
  });
  try {
    await f.install(
      contributionArchive(f.root, "loop", [
        {
          kind: "loop",
          contributionId: "loop",
          label: "Child admission loop",
          handler: {
            id: "request-child-loop",
            inputContract: "turn.loop.input.v1",
            outputContract: "turn.loop.output.v1",
          },
          inputContract: "turn.loop.input.v1",
          outputContract: "turn.loop.output.v1",
        },
      ]),
    );
    const control = await f.turn(false);
    expect(control.modelRequests).toBe(2);
    expect(control.requests.some((request) => request["model"] === "synthetic-child")).toBe(true);

    await f.install(transformArchive(f.root, "fail-transform", ["fail-transform"]));
    const run = await f.turn(false, "failed");
    expect(run.requests).toEqual([]);
    const loop = run.invocations.find(
      (result) =>
        result.status === "completed" && typeof object(result.output)["finalText"] === "string",
    );
    if (loop?.status !== "completed") throw new Error("Missing loop result");
    expect(JSON.parse(object(loop.output)["finalText"] as string)).toMatchObject({
      status: "failed",
      effects: "none",
      child: {
        execute: { status: "refused", effects: "none", reason: "not-authorized" },
        admit: { refused: "not-authorized" },
      },
    });
    expect(errors).toEqual([]);
  } finally {
    detach();
    await f.close();
  }
}, 40_000);

it("installed official workflows disclose measured active and inactive marginal calls", async () => {
  const f = await fixture();
  const evidence: unknown[] = [];
  try {
    const bare = await f.turn();
    expect(bare.modelRequests).toBe(2);
    expect(bare.toolCalls).toBe(1);
    for (const id of [
      "goal",
      "plan",
      "subagents",
      "reducer",
      "memory",
      "notifications",
      "search-fetch",
    ]) {
      const installed = await f.install(resolve(`.cache/catalog/sypi-${id}-${version()}.tgz`));
      const active = await f.turn();
      expect(active.modelRequests - bare.modelRequests, id).toBe(0);
      expect(active.toolCalls - bare.toolCalls, id).toBe(0);
      // Reducer, plan, memory (recall) and goal have request hooks: they answer each request, even
      // idle; goal and plan (10b7efd85) also answer the turn-end controller, adding no request or
      // tool call.
      expect(active.handlers).toEqual(
        id === "reducer"
          ? ["reduce"]
          : id === "goal"
            ? ["goal-request", "goal-request", "goal-request", "goal-request", "goal-settle"]
            : id === "memory"
              ? Array.from({ length: 4 }, () => [
                  "memory-recall-request",
                  "memory-recall-message",
                ]).flat()
              : id === "plan"
                ? [
                    "plan-before-model",
                    "plan-before-model",
                    "plan-before-tool",
                    "plan-before-model",
                    "plan-before-model",
                    "plan-settle",
                  ]
                : [],
      );
      const commands: Record<string, { modelRequests: number; toolCalls: number }> = {};
      const count = async (name: string, text?: string) => {
        const { modelRequests, toolCalls } = await f.command(name, text);
        return { modelRequests, toolCalls };
      };
      if (id === "goal") commands["goal"] = await count("goal", "Measured goal");
      if (id === "plan") {
        commands["plan"] = await count("plan", "Measured plan");
        commands["checklist"] = await count("plan", "checklist Measured checklist");
        commands["review"] = await count("plan-review", "review.txt");
      }
      if (id === "subagents")
        commands["delegate"] = await count("delegate", "review Measured task");
      if (id === "memory") commands["memory-list"] = await count("memory-list");
      if (id === "notifications") commands["notifications"] = await count("notifications");
      const expectedCommands: Record<
        string,
        Record<string, { modelRequests: number; toolCalls: number }>
      > = {
        goal: { goal: { modelRequests: 0, toolCalls: 0 } },
        plan: {
          plan: { modelRequests: 0, toolCalls: 0 },
          checklist: { modelRequests: 0, toolCalls: 0 },
          review: { modelRequests: 2, toolCalls: 1 },
        },
        subagents: { delegate: { modelRequests: 1, toolCalls: 0 } },
        memory: { "memory-list": { modelRequests: 0, toolCalls: 0 } },
        notifications: { notifications: { modelRequests: 0, toolCalls: 0 } },
      };
      expect(commands).toEqual(expectedCommands[id] ?? {});
      await f.plugins.setPluginEnabled(`local:sypi-${id}`, id, "profile", false);
      await f.peer.discardDraft("profile");
      await f.peer.loadDraft("profile");
      const inactive = await f.turn();
      expect(inactive.modelRequests - bare.modelRequests, id).toBe(0);
      expect(inactive.toolCalls - bare.toolCalls, id).toBe(0);
      expect(inactive.handlers).toEqual([]);
      expect(inactive.requests[0]?.["tools"]).toEqual(bare.requests[0]?.["tools"]);
      evidence.push({
        package: id,
        digest: installed.digest,
        workload: "one core read, no selected optional model tools",
        active: {
          extraModelRequests: active.modelRequests - bare.modelRequests,
          extraToolCalls: active.toolCalls - bare.toolCalls,
        },
        inactive: {
          extraModelRequests: inactive.modelRequests - bare.modelRequests,
          extraToolCalls: inactive.toolCalls - bare.toolCalls,
        },
        commands,
        otherInvocations:
          "not measured; counts describe these workloads, not arbitrary model-selected tools or network effects",
      });
    }
    process.stdout.write(
      JSON.stringify({ evidence: "official-workflow-marginal-calls", measurements: evidence }) +
        "\n",
    );
  } finally {
    await f.close();
  }
}, 60_000);

it("a turn a package submits is never kept going by a turn-end controller; the user's turn is", async () => {
  const f = await fixture();
  try {
    await f.install(resolve(`.cache/catalog/sypi-goal-${version()}.tgz`));
    await f.install(resolve(`.cache/catalog/sypi-plan-${version()}.tgz`));
    await f.command("goal", "Ship the review");
    await f.command("plan", "Plan the review");
    // Planning without a plan: the user's turn is sent back once (10b7efd85), and both packages'
    // controllers are asked.
    const user = await f.turn();
    expect(user.modelRequests).toBe(3);
    expect(user.handlers).toEqual(expect.arrayContaining(["goal-settle", "plan-settle"]));
    await f.command("plan", "checklist Ship the review");
    // The review's own turn binds the request hooks but no controller from either package, so its
    // reply reaches the command unchanged.
    const review = await f.command("plan-review", "review.txt");
    expect(review).toMatchObject({ modelRequests: 2, toolCalls: 1 });
    expect(review.handlers).toContain("plan-before-model");
    expect(review.handlers).not.toContain("plan-settle");
    expect(review.handlers).not.toContain("goal-settle");
  } finally {
    await f.close();
  }
}, 60_000);
