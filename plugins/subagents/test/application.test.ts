import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { createSync, extractSync, listSync } from "tar";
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
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { PluginCommandDispatcher } from "../../../packages/runtime/src/plugins/dispatch.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { PluginEffectLedger } from "../../../packages/runtime/src/plugins/effects.ts";
import { PluginEventPublisher } from "../../../packages/runtime/src/plugins/hooks.ts";
import { ProfileDraftCatalog } from "../../../packages/runtime/src/profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../../../packages/runtime/src/sessions/file-execution.ts";
import { SessionViewStore } from "../../../packages/runtime/src/storage/session-views.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { notification } from "../../../tests/helpers/service-provider-rpc.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((done) => {
    release = done;
  });
  return { promise, resolve: release };
}
function reply(block: ControlObject) {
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
const artifact = builtArtifact(resolve(import.meta.dirname, `../sypi-subagents-${version()}.tgz`));

const costGuard = { origin: "local:sypi-cost-guard", packageId: "cost-guard" };

/** The subagents package under another id, so it installs beside the original. */
function renamedPackage(directory: string, id: string): [string, string] {
  const source = join(directory, id);
  mkdirSync(source);
  extractSync({ file: artifact, cwd: source });
  const files = [
    "package.json",
    "sypi-plugin.json",
    "plugin-manifest.json",
    "README.md",
    "dist/main.js",
  ];
  for (const name of ["sypi-plugin.json", "plugin-manifest.json"]) {
    const manifest = JSON.parse(readFileSync(join(source, name), "utf8"));
    manifest.identity.id = id;
    writeFileSync(join(source, name), JSON.stringify(manifest));
  }
  const file = join(directory, `${id}.tgz`);
  createSync({ file, cwd: source, gzip: true, portable: true }, files);
  return [file, `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`];
}

async function fixture({
  block = false,
  delayed = false,
  cancelOnAdmission = false,
  executeCommand = false,
  invalidCodeConfig = false,
  childFailure = false,
  modelInput = { role: "review", task: "Model delegated sentinel" },
  repository = false,
  guarded = false,
}: {
  block?: boolean;
  delayed?: boolean;
  cancelOnAdmission?: boolean;
  executeCommand?: boolean;
  invalidCodeConfig?: boolean;
  childFailure?: boolean;
  modelInput?: ControlObject;
  repository?: boolean;
  /** Cost guard, when installed, refuses every request after the first. */
  guarded?: boolean;
} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-subagents-package-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  if (repository) {
    writeFileSync(join(workspaceDirectory, "README.md"), "hello\n");
    for (const args of [
      ["init", "-q"],
      ["add", "README.md"],
      ["commit", "-qm", "init"],
    ])
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: workspaceDirectory,
      });
  }
  mkdirSync(stateDirectory, { mode: 0o700 });
  if (invalidCodeConfig) writeFileSync(join(stateDirectory, "code-intelligence.json"), "{");
  const selector = {
    origin: "local:sypi-subagents",
    packageId: "subagents",
    contributionId: "delegate-tool",
  };
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "profile",
        displayName: "Parent",
        revision: "saved",
        sections: {
          authReferences: {
            local: { credentialReference: "parent", modelReference: "parent-model" },
          },
          pluginConfiguration: {
            local: {
              ...(guarded
                ? { hostSettings: [{ ...costGuard, value: { dailyTokenLimit: 1 } }] }
                : {}),
              hostSelections: {
                loop: { kind: "core" },
                tools: [selector, { ...selector, contributionId: "delegate-apply" }],
              },
              hostChildWork: {
                roles: ["delegate", "delegate-tool"].map((contributionId) => ({
                  ...selector,
                  contributionId,
                  roleId: "review",
                  revision: "role-1",
                  label: "Chosen reviewer",
                  credentialReference: "child",
                  modelReference: "child-model",
                  effort: null,
                  instructions: "Review only the explicit task",
                  tools: executeCommand ? [{ kind: "core", id: "command" }] : [],
                  fileGrantIds: [],
                })),
                limits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const started = gate();
  const release = gate();
  const messages: string[] = [];
  const childMessages: string[] = [];
  const approvals: unknown[] = [];
  let aborted = 0;
  let serial = 0;
  const commandEntered = gate();
  const commandRelease = gate();
  let commandCancel: (() => void) | undefined;
  let catalog: ProfileDraftCatalog | undefined;
  let draftClientId = "";
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
  const admit = ProfileDraftCatalog.prototype.admit;
  const profiles = vi.spyOn(ProfileDraftCatalog.prototype, "admit").mockImplementation(function (
    this: ProfileDraftCatalog,
    ...args
  ) {
    // oxlint-disable-next-line typescript/no-this-alias -- Edit the actual admitted catalog across the command gate.
    catalog = this;
    draftClientId = args[0];
    return admit.apply(this, args);
  });
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
  const invoke = ProcessPluginHost.prototype.invoke;
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke").mockImplementation(async function (
    this: ProcessPluginHost,
    ...args
  ) {
    const input = args[3];
    if (
      input &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      (input as Record<string, unknown>)["commandId"] === "delegate"
    ) {
      commandCancel = () => this.cancel(args[0], args[1]);
      commandEntered.resolve();
      if (delayed) await commandRelease.promise;
    }
    return invoke.apply(this, args);
  });
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
  const originalSubmit = RuntimeFileExecutionOwner.prototype.submit;
  const submissions = vi
    .spyOn(RuntimeFileExecutionOwner.prototype, "submit")
    .mockImplementation(async function (this: RuntimeFileExecutionOwner, ...args) {
      const result = await originalSubmit.apply(this, args);
      if (cancelOnAdmission && args[2] && result.status === "admitted") commandCancel?.();
      return result;
    });
  const provider = {
    kind: "messages" as const,
    label: "Parent",
    credentialReference: "parent",
    modelReference: "parent-model",
    selection: { accountId: "offline", apiKey: "synthetic-secret-key", model: "synthetic" },
    maxOutputTokens: 128,
    fetcher: async (_url: unknown, init?: RequestInit) => {
      if (typeof init?.body !== "string") throw new Error("Expected serialized provider body");
      const body = JSON.parse(init.body) as {
        tools: { name: string; description: string }[];
        messages: unknown;
      };
      const text = JSON.stringify(body.messages);
      messages.push(text);
      if (text.includes("Use apply tool") && !text.includes("tool_result")) {
        const tool = body.tools.find((entry) =>
          entry.description.startsWith("Apply or discard the changes"),
        );
        if (!tool) throw new Error("Selected apply tool missing");
        return reply({ type: "tool_use", id: "apply-call", name: tool.name, input: modelInput });
      }
      if (text.includes("Use child model tool") && !text.includes("tool_result")) {
        const tool = body.tools.find((entry) =>
          entry.description.includes("Spawn and await pre-approved"),
        );
        if (!tool) throw new Error("Selected child model tool missing");
        return reply({
          type: "tool_use",
          id: "child-call",
          name: tool.name,
          input: modelInput,
        });
      }
      return reply({ type: "text", text: "Parent response" });
    },
  };
  const options = {
    stateDirectory,
    workspaceDirectory,
    provider,
    ...(executeCommand
      ? {
          commandPolicy: {
            grants: [
              { id: "child-node", executable: realpathSync(process.execPath), directory: "." },
            ],
          },
        }
      : {}),
    additionalProviders: [
      {
        ...provider,
        label: "Child",
        credentialReference: "child",
        modelReference: "child-model",
        fetcher: async (_url: unknown, init?: RequestInit) => {
          if (typeof init?.body !== "string") throw new Error("Expected serialized provider body");
          childMessages.push(init.body);
          started.resolve();
          if (childFailure)
            return new Response(
              JSON.stringify({
                type: "error",
                error: {
                  type: "invalid_request_error",
                  message: "Fixture child provider failure",
                },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          if (executeCommand && !init.body.includes("tool_result")) {
            return reply({
              type: "tool_use",
              id: "child-command",
              name: "command",
              input: {
                executable: realpathSync(process.execPath),
                argv: ["-e", "require('node:fs').writeFileSync('child-command.txt', 'executed')"],
                cwd: ".",
                why: "Prove captured command approval is retained by the child.",
              },
            });
          }
          if (block) {
            let abort!: () => void;
            const cancelled = new Promise<never>((_resolve, reject) => {
              abort = () => {
                aborted++;
                reject(new DOMException("stopped", "AbortError"));
              };
            });
            init?.signal?.addEventListener("abort", abort, { once: true });
            try {
              if (init?.signal?.aborted) abort();
              await Promise.race([release.promise, cancelled]);
            } finally {
              init?.signal?.removeEventListener("abort", abort);
            }
          }
          return reply({ type: "text", text: "Chosen role handoff sentinel" });
        },
      },
    ],
  };
  let contributionFailure: unknown;
  let app: PrivateRuntimeApplication;
  let client: PrivateLocalConnection;
  let detach: (() => Promise<void>) | undefined;
  let attach!: () => Promise<void>;
  let detachApproval: (() => void) | undefined;
  async function rpc(method: string, params: ControlObject = {}) {
    const response = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `subagents-${++serial}`, params)),
    );
    if (response.kind !== "response" || "error" in response)
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  }
  async function connect() {
    app = await startPrivateRuntimeApplication(options);
    client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "subagents-user",
    });
    await rpc("client.profile.select", { profileId: "profile" });
    // Selection opens an editor draft; do not retain it across managed installation writes.
    const profilePeer = createRemoteProfilePeer(client);
    await profilePeer.openProfileEditor("profile");
    const guard = profilePeer.getProfileEditorState("profile")?.guard;
    if (!guard) throw new Error("Missing profile draft guard");
    expect(await profilePeer.discardProfileEditor("profile", guard)).toMatchObject({
      result: { status: "discarded" },
    });
    const peer = createPluginClient(client, portableContributionMode);
    attach = async () => {
      const opened = (await rpc("client.runtime.open")) as unknown as PrivateRuntimeSnapshot;
      const replay = replayEventProjection(new TextEncoder().encode(opened.frame), []);
      if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
      detach = await peer.subscribeContributions(
        { attachmentId: "subagents-panel", identity: replay.projection.identity, afterCursor: "0" },
        () => {},
        (error) => {
          contributionFailure = error;
          throw error;
        },
      );
    };
    await attach();
    detachApproval = profilePeer.onPluginApproval((approval) => {
      approvals.push(approval);
      void profilePeer.decidePluginApproval(approval, "allow-once");
    });
    return peer;
  }
  let peer = await connect();
  expect(await peer.listPluginCommands("subagents-panel")).toEqual([]);
  const review = await peer.reviewPlugin(
    artifact,
    `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`,
  );
  expect(review.binding.manifest.tools[0]?.consent).toEqual({
    family: "plugin",
    capability: "tool.invoke",
  });
  // Installation changes the captured registry/configuration; attach to the new snapshot.
  await detach?.();
  detach = undefined;
  try {
    await rpc("client.plugins.approve", { reviewId: review.reviewId });
    await attach();
  } catch (error) {
    let failure = error;
    try {
      await closeConnection();
    } catch (cleanupError) {
      failure = new Error(
        `Approval failed: ${String(error)}; contribution: ${String(contributionFailure)}; cleanup failed: ${String(cleanupError)}`,
      );
    }
    calls.mockRestore();
    profiles.mockRestore();
    submissions.mockRestore();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
    throw failure;
  }
  async function command(text: string) {
    const current = await peer.contributionSnapshot("subagents-panel");
    const record = current.snapshot.records.find(
      (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "delegate",
    );
    if (!record) throw new Error("Delegate command missing");
    const before = calls.mock.results.length;
    expect(
      await peer.invokePluginCommand({
        attachmentId: "subagents-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: "profile",
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `delegate-${++serial}`,
        arguments: { text },
      }),
    ).toMatchObject({ status: "admitted" });
    const pending = calls.mock.results[before]?.value;
    if (!(pending instanceof Promise)) throw new Error("Missing real process invocation");
    return { completed: pending as Promise<unknown> };
  }
  async function submit(text: string) {
    const opened = await rpc("client.runtime.open");
    const sequenceId = `submit-${++serial}`;
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === sequenceId,
    );
    expect(
      await rpc("client.session.submit", {
        sequenceId,
        selectionRevision: opened["selectionRevision"],
        payload: { text },
      }),
    ).toMatchObject({ status: "admitted" });
    return { terminal };
  }
  async function closeConnection() {
    await detach?.();
    detach = undefined;
    detachApproval?.();
    detachApproval = undefined;
    await client.close();
    await app.close();
  }
  return {
    rpc,
    command,
    submit,
    async installCostGuard() {
      await detach?.();
      detach = undefined;
      const guard = builtArtifact(resolve(`plugins/cost-guard/sypi-cost-guard-${version()}.tgz`));
      const guardReview = await peer.reviewPlugin(
        guard,
        `sha256:${createHash("sha256").update(readFileSync(guard)).digest("hex")}`,
      );
      await peer.approvePlugin(guardReview.reviewId);
      await attach();
    },
    async enableNotifications(url: string) {
      const profilePeer = createRemoteProfilePeer(client);
      const destination = (
        await profilePeer.setNetworkDestination?.({
          id: "child-alerts",
          url,
          method: "POST",
          allowPrivateAddresses: true,
          loopbackDevelopment: true,
          credentialReference: null,
        })
      )?.[0];
      if (!destination) throw new Error("Missing notification destination");
      await detach?.();
      detach = undefined;
      const notificationArtifact = builtArtifact(
        resolve(`plugins/notifications/sypi-notifications-${version()}.tgz`),
      );
      const notificationReview = await peer.reviewPlugin(
        notificationArtifact,
        `sha256:${createHash("sha256").update(readFileSync(notificationArtifact)).digest("hex")}`,
      );
      await peer.approvePlugin(notificationReview.reviewId);
      await attach();
      const { snapshot } = await peer.contributionSnapshot("subagents-panel");
      const notificationCommand = snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "notifications",
      );
      if (!notificationCommand) throw new Error("Missing notifications command");
      const before = calls.mock.results.length;
      expect(
        await peer.invokePluginCommand({
          attachmentId: "subagents-panel",
          command: {
            registrationId: notificationCommand.registrationId,
            expectedRevision: notificationCommand.revision,
          },
          submissionId: "notification-preferences",
          profileId: "profile",
          expectedConfigRevision: snapshot.configRevision,
          arguments: {
            preferences: {
              revision: "child-notifications",
              profileId: "profile",
              triggers: ["child.finished", "child.failed"],
              channels: ["external"],
              priority: "normal",
              quietHours: null,
              externalDestinationId: destination.id,
              destinations: [
                { id: destination.id, revision: destination.revision, adapter: "webhook" },
              ],
            },
          },
        }),
      ).toMatchObject({ status: "admitted" });
      expect(await calls.mock.results[before]?.value).toMatchObject({ status: "completed" });
    },
    commandOutput: () =>
      existsSync(join(workspaceDirectory, "child-command.txt"))
        ? readFileSync(join(workspaceDirectory, "child-command.txt"), "utf8")
        : undefined,
    commandApproval: () => notification(client, "runtime.command.approval.pending"),
    commandEntered,
    commandRelease,
    editRole() {
      const draft = catalog?.openDraft(draftClientId, "profile");
      if (!catalog || !draft) throw new Error("Missing captured draft");
      const configuration = draft.sections.pluginConfiguration?.local;
      const work = configuration?.["hostChildWork"] as { roles: ControlObject[] };
      catalog.updateDraft(draftClientId, "profile", {
        ...draft.sections,
        pluginConfiguration: {
          ...draft.sections.pluginConfiguration,
          local: {
            ...configuration,
            hostChildWork: {
              ...work,
              roles: work.roles.map((role) => ({
                ...role,
                revision: "role-2",
                instructions: "Edited role must not reach the admitted command",
              })),
            },
          },
        },
      });
    },
    started,
    release,
    messages,
    childMessages,
    approvals,
    get aborted() {
      return aborted;
    },
    get peer() {
      return peer;
    },
    async restart() {
      await closeConnection();
      peer = await connect();
    },
    async close() {
      release.resolve();
      commandRelease.resolve();
      try {
        await closeConnection();
      } finally {
        // A failed close must not leave these spies on the tests after it.
        calls.mockRestore();
        profiles.mockRestore();
        submissions.mockRestore();
        makePluginFixtureWritable(root);
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

it.each([false, true])(
  "host publishes one parent-owned child terminal observer event (failure=%s)",
  async (failed) => {
    const f = await fixture({ childFailure: failed });
    const received: ControlObject[] = [];
    const delivered = gate();
    const server = createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        received.push(JSON.parse(body) as ControlObject);
        response.end("ok");
        delivered.resolve();
      });
    });
    const published = vi.spyOn(PluginEventPublisher.prototype, "publish");
    try {
      const listening = once(server, "listening");
      server.listen(0, "127.0.0.1");
      await listening;
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing notification listener");
      await f.enableNotifications(`http://127.0.0.1:${address.port}/child`);
      await (
        await f.command("review Observer task sentinel")
      ).completed;
      const terminal = published.mock.calls
        .map(([value]) => value)
        .filter(
          (value) => value.event.phase === "child.finished" || value.event.phase === "child.failed",
        );
      expect(terminal).toHaveLength(1);
      const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
      expect(terminal[0]).toMatchObject({
        origin: { profileId: "profile" },
        event: {
          phase: failed ? "child.failed" : "child.finished",
          outcome: failed ? "failed" : "completed",
          relatedId: expect.any(String),
          context: { kind: "operation", scope: { profileId: "profile" } },
        },
      });
      const event = terminal[0]?.event;
      if (!event || event.context.kind !== "operation") throw new Error("Missing parent context");
      expect(event.context.scope.runId).not.toBe(event.relatedId);
      expect(children).toHaveLength(1);
      expect(children[0]).toMatchObject({
        child: { execution: { runId: event.relatedId } },
        parent: {
          submissionId: terminal[0]?.origin.submissionId,
          identity: {
            runtimeId: event.context.scope.runtimeId,
            historyId: event.context.scope.historyId,
            sessionId: event.context.scope.sessionId,
          },
          execution: { runId: event.context.scope.runId },
        },
      });
      await delivered.promise;
      expect(received).toEqual([
        expect.objectContaining({
          event: failed ? "child.failed" : "child.finished",
          eventId: event.eventId,
        }),
      ]);
      expect(f.childMessages).toHaveLength(1);
    } finally {
      try {
        await f.close();
      } finally {
        published.mockRestore();
        await promisify(server.close.bind(server))();
      }
    }
  },
);

it("managed delegate runs only the chosen child and records its handoff for the next request", async () => {
  const f = await fixture();
  try {
    expect(await (await f.command("unknown refuse this task")).completed).toMatchObject({
      status: "unknown",
      effects: "unknown",
      reason: expect.any(String),
    });
    expect(f.childMessages).toEqual([]);
    expect(f.messages).toEqual([]);
    expect(await (await f.command("review Command task sentinel")).completed).toMatchObject({
      status: "completed",
      output: { text: expect.stringContaining("Chosen role handoff sentinel") },
    });
    expect(f.messages).toEqual([]);
    expect(f.childMessages).toHaveLength(1);
    expect(f.childMessages[0]).toContain("Command task sentinel");
    expect(f.childMessages[0]).toContain("Review only the explicit task");
    const snapshot = await f.peer.contributionSnapshot("subagents-panel");
    const deliveries = snapshot.snapshot.deliveries;
    expect(deliveries.at(-1)).toMatchObject({
      delivery: {
        kind: "panel",
        view: {
          root: {
            kind: "text",
            text: expect.stringContaining(
              'Effective limits: {"providerRequests":2,"active":2,"queued":8,"total":16}',
            ),
          },
        },
      },
    });
    expect(JSON.stringify(deliveries.at(-1))).toContain("no automatic resume");
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({
      roleLabel: "Chosen reviewer",
      outcome: "completed",
      retirement: "quiescent",
      handoff: "accepted",
    });
    expect(await (await f.submit("Read the accepted handoff")).terminal).toMatchObject({
      params: { status: "completed" },
    });
    expect(f.messages.at(-1)).toContain("Chosen role handoff sentinel");
    expect(
      await f.rpc("client.plugins.remove", {
        origin: "local:sypi-subagents",
        packageId: "subagents",
        mode: "drain",
      }),
    ).toEqual({ status: "removed", remaining: [] });
  } finally {
    await f.close();
  }
});

it("model tool requires consent and cannot invoke command-only delegation", async () => {
  const f = await fixture();
  let refused = 0;
  // oxlint-disable-next-line typescript/unbound-method -- Call the original production ledger with its original receiver.
  const original = PluginEffectLedger.prototype.admit;
  const spy = vi.spyOn(PluginEffectLedger.prototype, "admit").mockImplementation(function (
    this: PluginEffectLedger,
    params,
  ) {
    const { effect } = params;
    if (effect.kind === "child.roles") {
      expect(() =>
        original.call(this, {
          ...params,
          effect: {
            kind: "child.delegate",
            parentRunId: effect.parentRunId,
            roleId: "review",
            task: "Forbidden model command",
          },
        }),
      ).toThrow("not-authorized");
      refused++;
    }
    return original.call(this, params);
  });
  try {
    expect(await (await f.submit("Use child model tool")).terminal).toMatchObject({
      params: { status: "completed" },
    });
    expect(refused).toBe(1);
    expect(f.approvals).toHaveLength(1);
    expect(f.childMessages).toHaveLength(1);
    expect(f.childMessages[0]).toContain("Model delegated sentinel");
    expect(f.messages.at(-1)).toContain("Chosen role handoff sentinel");
    expect(f.messages.at(-1)).toContain("providerRequests");
  } finally {
    spy.mockRestore();
    await f.close();
  }
});

it("delegate Stop cascades and restart retains stopped children without resume", async () => {
  const f = await fixture({ block: true });
  try {
    const command = await f.command("review Wait for Stop");
    await f.started.promise;
    const opened = await f.rpc("client.runtime.open");
    const { status: _status, ...target } = opened["activeStop"] as ControlObject;
    await f.rpc("client.session.stop", target);
    expect(await command.completed).toMatchObject({ status: "unknown", effects: "unknown" });
    expect(f.aborted).toBe(1);
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({
      lifecycle: "terminal",
      outcome: "interrupted",
      retirement: "quiescent",
    });
    await f.restart();
    expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual(children);
    expect(f.childMessages).toHaveLength(1);
    expect(f.messages).toEqual([]);
  } finally {
    await f.close();
  }
});

/** Stops the turn that runs, as the Stop key does. */
async function stopTurn(f: Awaited<ReturnType<typeof fixture>>) {
  const opened = await f.rpc("client.runtime.open");
  const { status: _status, ...target } = opened["activeStop"] as ControlObject;
  await f.rpc("client.session.stop", target);
}

/** Waits until the session's last row holds `text`. */
async function says(f: Awaited<ReturnType<typeof fixture>>, text: string) {
  await expect
    .poll(
      async () => {
        const opened = await f.rpc("client.runtime.open");
        return (opened as unknown as PrivateRuntimeSnapshot).transcript.at(-1)?.content;
      },
      { timeout: 20_000 },
    )
    .toContain(text);
}

it.each([
  ["stopped", "Stopped before any reply"],
  ["stopped with its agent alone", "Stopped before any reply"],
  ["failed by its agent's provider", "Fixture child provider failure"],
  ["handed to a tool and stopped", "Stopped before any reply"],
])("after a delegation is %s the session's next message is answered", async (how, shown) => {
  const failed = how.startsWith("failed");
  const f = await fixture(failed ? { childFailure: true } : { block: true });
  const invoke = vi.spyOn(PluginCommandDispatcher.prototype, "invoke");
  try {
    if (how.startsWith("handed")) {
      await (
        await f.command("unknown refuse this task")
      ).completed;
      const delegate = invoke.mock.calls[0]?.[4];
      const owner = { origin: "local:sypi-subagents", id: "subagents" };
      await delegate?.(
        { tool: "delegate-tool", input: { role: "review", task: "Handed task" } },
        new AbortController().signal,
        { package: owner, profileId: "profile" } as Parameters<typeof delegate>[2],
        "delegate",
      );
    } else await f.command("review Delegated task");
    await f.started.promise;
    if (how === "stopped with its agent alone") {
      const [row] = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
      const child = row?.["child"] as { execution: { runId: string } } | undefined;
      await f.rpc("client.child.stop", { childRunId: child?.execution.runId ?? null });
    } else if (!failed) await stopTurn(f);
    await says(f, shown);
    (await f.submit("Go on")).terminal.catch(() => undefined);
    await says(f, "Parent response");
    expect(f.messages).toHaveLength(1);
  } finally {
    invoke.mockRestore();
    await f.close();
  }
});

it("after Cost guard refused a delegated agent the session's next message is answered", async () => {
  const f = await fixture({ guarded: true });
  try {
    await f.installCostGuard();
    await (
      await f.submit("Spend the budget")
    ).terminal;
    await f.command("review Delegated task");
    await says(f, "Budget reached, nothing was sent.");
    expect(f.childMessages).toEqual([]);
    await f.rpc("client.plugins.remove", { ...costGuard, mode: "cancel" });
    (await f.submit("Go on")).terminal.catch(() => undefined);
    await says(f, "Parent response");
    expect(f.messages).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it("a delegation whose agent may not have ended keeps the next message waiting", async () => {
  const f = await fixture({ block: true });
  const views = vi.spyOn(SessionViewStore.prototype, "loadSessionView");
  try {
    const command = await f.command("review Delegated task");
    await f.started.promise;
    // Without its saved end nobody knows what became of the agent.
    views.mockReturnValue([]);
    await stopTurn(f);
    await command.completed;
    await eventually(async () =>
      expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual([
        expect.objectContaining({ retirement: "unknown" }),
      ]),
    );
    views.mockRestore();
    const next = await f.submit("Go on");
    next.terminal.catch(() => undefined);
    const queue = await f.rpc("client.queue.snapshot");
    expect(queue["pausedSessions"]).not.toEqual([]);
    expect(queue["rows"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ state: "queued" })]),
    );
    expect(f.messages).toEqual([]);
  } finally {
    views.mockRestore();
    await f.close();
  }
});

it("delayed delegate retains the exact role binding captured before an edit", async () => {
  const f = await fixture({ delayed: true, executeCommand: true });
  try {
    const command = await f.command("review Frozen command task");
    await f.commandEntered.promise;
    f.editRole();
    await f.rpc("client.command.approval.mode.set", { mode: "approve-all" });
    const pending = f.commandApproval();
    f.commandRelease.resolve();
    const approval = (
      await Promise.race([
        pending,
        command.completed.then((result) => {
          throw new Error(JSON.stringify({ result, messages: f.childMessages }));
        }),
      ])
    ).params as ControlObject;
    expect(f.commandOutput()).toBeUndefined();
    const target = {
      approvalId: approval["approvalId"],
      callId: approval["callId"],
      execution: approval["execution"],
      binding: (approval["bindings"] as ControlObject)["decision"],
    };
    const offers = await f.rpc("client.command.approval.offers.get", { target });
    await f.rpc("client.command.approval.decide", {
      target,
      decision: "allow-once",
      offerId: offers["defaultOfferId"],
      expectedEpoch: offers["epoch"],
      revision: offers["revision"],
      highRiskConfirmed: false,
    });
    expect(await command.completed).toMatchObject({ status: "completed" });
    expect(f.childMessages).toHaveLength(2);
    expect(f.commandOutput()).toBe("executed");
    expect(f.childMessages[0]).toContain("Review only the explicit task");
    expect(f.childMessages[0]).not.toContain("Edited role must not reach");
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(children[0]).toMatchObject({ roleLabel: "Chosen reviewer", outcome: "completed" });
  } finally {
    await f.close();
  }
});

it("cancelling delegate during root promotion joins the exact stopped execution", async () => {
  const f = await fixture({ block: true, cancelOnAdmission: true });
  try {
    const command = await f.command("review Cancel while promoting");
    expect(await command.completed).toMatchObject({ status: "unknown", effects: "unknown" });
    await eventually(async () => {
      const queue = await f.rpc("client.queue.snapshot");
      expect(queue["rows"], JSON.stringify(queue)).toEqual(
        expect.arrayContaining([expect.objectContaining({ state: "cancelled" })]),
      );
      expect(
        (queue["children"] as ControlObject[]).every(
          (child) => child["retirement"] === "quiescent" && child["outcome"] !== "completed",
        ),
      ).toBe(true);
    });
    expect(f.aborted).toBe(f.childMessages.length);
  } finally {
    await f.close();
  }
});

it("cancel-removal retires an active delegation without treating cancellation as cleanup failure", async () => {
  const f = await fixture({ block: true });
  try {
    const command = await f.command("review Cancel for removal");
    await f.started.promise;
    expect(
      await f.rpc("client.plugins.remove", {
        origin: "local:sypi-subagents",
        packageId: "subagents",
        mode: "cancel",
      }),
    ).toMatchObject({ status: "removed" });
    expect(await command.completed).toMatchObject({ status: "unknown", effects: "unknown" });
    expect(f.aborted).toBe(1);
    expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual([
      expect.objectContaining({ retirement: "quiescent", outcome: "interrupted" }),
    ]);
    expect(await f.peer.listPluginCommands("subagents-panel")).toEqual([]);
  } finally {
    await f.close();
  }
});

it("cancel-removal retains a delegation whose family retirement is unknown", async () => {
  const f = await fixture({ block: true });
  const work = mkdtempSync(join(tmpdir(), "sypi-subagents-control-"));
  // A missing terminal execution view cannot confirm that the delegated child retired.
  const retirement = vi.spyOn(SessionViewStore.prototype, "loadSessionView").mockReturnValue([]);
  try {
    const command = await f.command("review Unknown retirement");
    await f.started.promise;
    const removed = await f.rpc("client.plugins.remove", {
      origin: "local:sypi-subagents",
      packageId: "subagents",
      mode: "cancel",
    });
    expect(removed).toMatchObject({ status: "removal-incomplete" });
    expect(removed["remaining"]).toEqual(
      expect.arrayContaining([expect.stringContaining("Child retirement is uncertain")]),
    );
    expect(await command.completed).toMatchObject({ status: "unknown", effects: "unknown" });
    expect(f.aborted).toBe(1);
    expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual([
      expect.objectContaining({ retirement: "unknown", outcome: "unknown" }),
    ]);
    expect(await f.peer.listPluginCommands("subagents-panel")).toEqual([]);
    // A new window's session retires the removed host again; its child is still uncertain.
    await f.rpc("client.session.create", { profileId: "profile" });
    // Another package still activates: one uncertain child does not block every later start.
    const other = await f.peer.reviewPlugin(...renamedPackage(work, "subagents-control"));
    expect(await f.rpc("client.plugins.approve", { reviewId: other.reviewId })).toMatchObject({
      packages: expect.arrayContaining([
        expect.objectContaining({
          binding: expect.objectContaining({
            manifest: expect.objectContaining({
              identity: expect.objectContaining({ id: "subagents-control" }),
            }),
          }),
          state: "active",
        }),
      ]),
    });
  } finally {
    retirement.mockRestore();
    rmSync(work, { recursive: true, force: true });
    await f.close();
  }
});

it("unrelated package activates despite invalid code-intelligence configuration", async () => {
  const f = await fixture({ invalidCodeConfig: true });
  try {
    expect(await (await f.command("review Unrelated activation")).completed).toMatchObject({
      status: "completed",
    });
    expect(f.childMessages).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it("disable reports unresolved process cleanup instead of clean disabled status", async () => {
  const f = await fixture();
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
  const shutdown = ProcessPluginHost.prototype.shutdown;
  const stopping = vi
    .spyOn(ProcessPluginHost.prototype, "shutdown")
    .mockImplementation(async function (this: ProcessPluginHost, ...args) {
      const result = await shutdown.apply(this, args);
      return { ...result, cleanup: { ...result.cleanup, status: "unknown" } } as typeof result;
    });
  try {
    const result = await f.rpc("client.plugins.enabled.set", {
      origin: "local:sypi-subagents",
      packageId: "subagents",
      scope: "project",
      enabled: false,
    });
    expect(result).toMatchObject({
      packages: [
        expect.objectContaining({
          enabled: false,
          state: "failed",
          remaining: [expect.stringContaining("process cleanup unknown")],
        }),
      ],
    });
    expect(await f.peer.listPluginCommands("subagents-panel")).toEqual([]);
  } finally {
    stopping.mockRestore();
    await f.close();
  }
});

it("disabling during delegate waits for the admitted child before switching", async () => {
  const f = await fixture({ block: true });
  try {
    const command = await f.command("review Finish before disable");
    await f.started.promise;
    let settled = false;
    const disabling = f
      .rpc("client.plugins.enabled.set", {
        origin: "local:sypi-subagents",
        packageId: "subagents",
        scope: "project",
        enabled: false,
      })
      .then(() => {
        settled = true;
        return undefined;
      });
    await eventually(async () => {
      expect(await f.rpc("client.plugins.list")).toMatchObject({
        packages: [expect.objectContaining({ enabled: false })],
      });
    });
    expect(settled).toBe(false);
    f.release.resolve();
    await disabling;
    expect(await command.completed).toMatchObject({ status: "completed" });
    expect(f.aborted).toBe(0);
    expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual([
      expect.objectContaining({
        outcome: "completed",
        retirement: "quiescent",
        handoff: "accepted",
      }),
    ]);
    expect(await f.peer.listPluginCommands("subagents-panel")).toEqual([]);
  } finally {
    await f.close();
  }
});

it("packed core omits subagents code and package dependencies", () => {
  const entries: string[] = [];
  listSync({
    file: builtArtifact(
      resolve(import.meta.dirname, `../../../.cache/package/synthryn-sypi-${version()}.tgz`),
    ),
    onEntry: (entry) => {
      entries.push(entry.path);
    },
  });
  expect(entries.length).toBeGreaterThan(0);
  expect(
    entries.filter(
      (path) =>
        path.includes("plugins/subagents/") ||
        path.includes("node_modules/@synthryn/sypi-subagents/"),
    ),
  ).toEqual([]);
  const manifest = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "../../../package.json"), "utf8"),
  ) as { dependencies?: Record<string, unknown> };
  expect(manifest.dependencies?.["@synthryn/sypi-subagents"]).toBeUndefined();
});

it("one call runs several children through a pool bounded by the active limit", async () => {
  const f = await fixture({
    block: true,
    modelInput: {
      tasks: ["Task A", "Task B", "Task C"].map((task) => ({ role: "review", task })),
    },
  });
  try {
    const turn = await f.submit("Use child model tool");
    await eventually(() => expect(f.childMessages).toHaveLength(2));
    // The third waits for a slot: all three are asked for, two (the profile's limit) were started.
    expect((await f.rpc("client.queue.snapshot"))["children"]).toHaveLength(2);
    f.release.resolve();
    expect(await turn.terminal).toMatchObject({ params: { status: "completed" } });
    expect(f.childMessages).toHaveLength(3);
    for (const task of ["Task A", "Task B", "Task C"])
      expect(f.childMessages.some((message) => message.includes(task))).toBe(true);
    const summary = f.messages.at(-1) ?? "";
    expect(summary).toContain("Delegated 3 tasks, up to 2 at once");
    for (const index of [1, 2, 3])
      expect(summary).toContain(`[${index}/3 Chosen reviewer: completed]`);
    expect(summary.match(/Chosen role handoff sentinel/gu)).toHaveLength(3);
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(children).toHaveLength(3);
  } finally {
    await f.close();
  }
});

it("Stop cancels every child of a parallel call and starts no more", async () => {
  const f = await fixture({
    block: true,
    modelInput: {
      tasks: ["Task A", "Task B", "Task C"].map((task) => ({ role: "review", task })),
    },
  });
  try {
    const turn = await f.submit("Use child model tool");
    await eventually(() => expect(f.childMessages).toHaveLength(2));
    const opened = await f.rpc("client.runtime.open");
    const { status: _status, ...target } = opened["activeStop"] as ControlObject;
    await f.rpc("client.session.stop", target);
    await eventually(() => expect(f.aborted).toBe(2));
    // Once the parent turn is over, its call can start no more children.
    await turn.terminal;
    expect(f.childMessages).toHaveLength(2);
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(children.length).toBeGreaterThan(0);
    expect(children.every((child) => child["lifecycle"] === "terminal")).toBe(true);
  } finally {
    await f.close();
  }
});

it("an isolated child needs a git workspace and works in its own worktree there", async () => {
  const plain = await fixture({
    modelInput: {
      tasks: [{ role: "review", task: "Isolated task", isolate: true }],
    },
  });
  try {
    await (
      await plain.submit("Use child model tool")
    ).terminal;
    expect(plain.childMessages).toHaveLength(0);
    expect(plain.messages.at(-1)).toContain("worktree isolation failed");
  } finally {
    await plain.close();
  }
  const repo = await fixture({
    modelInput: { tasks: [{ role: "review", task: "Isolated task", isolate: true }] },
    repository: true,
  });
  try {
    await (
      await repo.submit("Use child model tool")
    ).terminal;
    expect(repo.childMessages).toHaveLength(1);
    expect(repo.messages.at(-1)).toContain("[1/1 Chosen reviewer: completed]");
    expect(repo.messages.at(-1)).toContain("no files changed; dropped with this call");
  } finally {
    await repo.close();
  }
});

it("applying a child that does not exist is a plain tool error and the session goes on", async () => {
  const f = await fixture({
    modelInput: {
      child: "none",
      action: "apply",
    },
  });
  try {
    expect(await (await f.submit("Use apply tool")).terminal).toMatchObject({
      params: { status: "completed" },
    });
    expect(f.messages.at(-1)).toContain("not-authorized");
    expect(await (await f.submit("Next prompt")).terminal).toMatchObject({
      params: { status: "completed" },
    });
    expect(f.messages.at(-1)).toContain("Next prompt");
  } finally {
    await f.close();
  }
});

const detachedDelegation = {
  delegation: "balanced",
  structured: true,
  maxBackground: 1,
  maxDetached: 1,
  revive: true,
  directorMode: false,
  allowedModels: [],
  maxEffort: "medium",
  isolatedCommands: "deny",
  isolationBackend: "git-worktree",
  ovnfsPath: "",
  roleDirs: [],
};
const collectRejection = (error: unknown) => void unhandled.push(error);
const unhandled: unknown[] = [];

it("closing the runtime stops a running detached worker and records how it ended", async () => {
  const f = await fixture({
    block: true,
    modelInput: {
      role: "review",
      task: "Detached task",
      detached: true,
    },
  });
  unhandled.length = 0;
  process.on("unhandledRejection", collectRejection);
  try {
    await f.rpc("client.runtime.policy.set", {
      resumeJitterSeconds: 15,
      redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
      childWork: {
        worktreeBase: "",
        branchPrefix: "sypi/child-",
        keepWorktrees: false,
        isolation: false,
        autoApply: false,
        maxRuntimeSeconds: 0,
      },
      childDelegation: detachedDelegation,
    });
    const turn = await f.submit("Use child model tool");
    await f.started.promise;
    // The parent turn ends on its own; the detached worker is still waiting on its provider.
    expect(await turn.terminal).toMatchObject({ params: { status: "completed" } });
    await f.restart();
    expect(f.aborted).toBe(1);
    // A worker the old runtime let run on would finish now, against a closed journal.
    f.release.resolve();
    // The round trip to the new runtime gives a stray worker the turns to reject.
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(unhandled).toEqual([]);
    expect(children).toEqual([
      expect.objectContaining({
        lifecycle: "terminal",
        outcome: "interrupted",
        retirement: "quiescent",
      }),
    ]);
  } finally {
    process.off("unhandledRejection", collectRejection);
    await f.close();
  }
});
