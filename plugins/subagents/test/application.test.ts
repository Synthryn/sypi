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
import { t } from "tar";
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
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../../packages/runtime/src/plugins/runtime.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { PluginEffectLedger } from "../../../packages/runtime/src/plugins/effects.ts";
import { ProfileDraftCatalog } from "../../../packages/runtime/src/profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../../../packages/runtime/src/sessions/file-execution.ts";
import { SessionViewStore } from "../../../packages/runtime/src/storage/session-views.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-contract.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { notification } from "../../../tests/helpers/service-provider-rpc.ts";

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
async function fixture(
  block = false,
  delayed = false,
  cancelOnAdmission = false,
  executeCommand = false,
  invalidCodeConfig = false,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-subagents-package-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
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
              hostSelections: { loop: { kind: "core" }, tools: [selector] },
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
      input["commandId"] === "delegate"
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
      if (text.includes("Use child model tool") && !text.includes("tool_result")) {
        const tool = body.tools.find((entry) =>
          entry.description.includes("Spawn and await one pre-approved"),
        );
        if (!tool) throw new Error("Selected child model tool missing");
        return reply({
          type: "tool_use",
          id: "child-call",
          name: tool.name,
          input: { role: "review", task: "Model delegated sentinel" },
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
  let app: PrivateRuntimeApplication;
  let client: PrivateLocalConnection;
  let detach: (() => Promise<void>) | undefined;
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
    const opened = (await rpc("client.runtime.open")) as unknown as PrivateRuntimeSnapshot;
    const replay = replayEventProjection(new TextEncoder().encode(opened.frame), []);
    if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
    const peer = createPluginClient(client, portableContributionMode);
    detach = await peer.subscribeContributions(
      { attachmentId: "subagents-panel", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    const profilePeer = createRemoteProfilePeer(client);
    detachApproval = profilePeer.onPluginApproval((approval) => {
      approvals.push(approval);
      void profilePeer.decidePluginApproval(approval, "allow-once");
    });
    return peer;
  }
  let peer = await connect();
  const artifact = resolve(import.meta.dirname, "../sypi-subagents-0.1.0.tgz");
  expect(await peer.listPluginCommands("subagents-panel")).toEqual([]);
  const review = await peer.reviewPlugin(
    artifact,
    `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`,
  );
  expect(review.binding.manifest.tools[0]?.consent).toEqual({
    family: "plugin",
    capability: "tool.invoke",
  });
  try {
    await rpc("client.plugins.approve", { reviewId: review.reviewId });
  } catch (error) {
    await closeConnection();
    calls.mockRestore();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
    throw error;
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
      await closeConnection();
      calls.mockRestore();
      profiles.mockRestore();
      submissions.mockRestore();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("managed delegate runs only the chosen child and records its handoff for the next request", async () => {
  const f = await fixture();
  try {
    expect(await (await f.command("unknown refuse this task")).completed).toMatchObject({
      status: "failed",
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
    ).toMatchObject({ status: "removed" });
  } finally {
    await f.close();
  }
}, 20000);

it("model tool requires consent and cannot invoke command-only delegation", async () => {
  const f = await fixture();
  let refused = 0;
  // oxlint-disable-next-line typescript/unbound-method -- Call the original production ledger with its original receiver.
  const original = PluginEffectLedger.prototype.admit;
  const spy = vi
    .spyOn(PluginEffectLedger.prototype, "admit")
    .mockImplementation(function (this: PluginEffectLedger, params) {
      if (params.effect.kind === "child.roles") {
        expect(() =>
          original.call(this, {
            ...params,
            effect: {
              kind: "child.delegate",
              parentRunId: params.effect.parentRunId,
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
}, 20000);

it("delegate Stop cascades and restart retains stopped children without resume", async () => {
  const f = await fixture(true);
  try {
    const command = await f.command("review Wait for Stop");
    await f.started.promise;
    const opened = await f.rpc("client.runtime.open");
    const { status: _status, ...target } = opened["activeStop"] as ControlObject;
    await f.rpc("client.session.stop", target);
    expect(await command.completed).toMatchObject({ status: "failed" });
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
}, 20000);

it("delayed delegate retains the exact role binding captured before an edit", async () => {
  const f = await fixture(false, true, false, true);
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
}, 20000);

it("cancelling delegate during root promotion joins the exact stopped execution", async () => {
  const f = await fixture(true, false, true);
  try {
    const command = await f.command("review Cancel while promoting");
    expect(await command.completed).toMatchObject({ status: "failed" });
    await vi.waitFor(async () => {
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
}, 20000);

it("cancel-removal retires an active delegation without treating cancellation as cleanup failure", async () => {
  const f = await fixture(true);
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
    expect(await command.completed).toMatchObject({ status: "failed" });
    expect(f.aborted).toBe(1);
    expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual([
      expect.objectContaining({ retirement: "quiescent", outcome: "interrupted" }),
    ]);
    expect(await f.peer.listPluginCommands("subagents-panel")).toEqual([]);
  } finally {
    await f.close();
  }
}, 20000);

it("cancel-removal retains a delegation whose family retirement is unknown", async () => {
  const f = await fixture(true);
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
    expect(await command.completed).toMatchObject({ status: "failed" });
    expect(f.aborted).toBe(1);
    expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual([
      expect.objectContaining({ retirement: "unknown", outcome: "unknown" }),
    ]);
    expect(await f.peer.listPluginCommands("subagents-panel")).toEqual([]);
  } finally {
    retirement.mockRestore();
    await f.close();
  }
}, 20000);

it("unrelated package activates despite invalid code-intelligence configuration", async () => {
  const f = await fixture(false, false, false, false, true);
  try {
    expect(await (await f.command("review Unrelated activation")).completed).toMatchObject({
      status: "completed",
    });
    expect(f.childMessages).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 20000);

it("disable reports unresolved process cleanup instead of clean disabled status", async () => {
  const f = await fixture();
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the production receiver.
  const shutdown = ProcessPluginHost.prototype.shutdown;
  const stopping = vi
    .spyOn(ProcessPluginHost.prototype, "shutdown")
    .mockImplementation(async function (this: ProcessPluginHost, ...args) {
      const result = await shutdown.apply(this, args);
      return { ...result, cleanup: { ...result.cleanup, status: "unknown" } };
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
}, 20000);

it("disabling during delegate waits for the admitted child before switching", async () => {
  const f = await fixture(true);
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
    await vi.waitFor(async () => {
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
}, 20000);

it("packed core omits subagents code and package dependencies", () => {
  const entries: string[] = [];
  t({
    sync: true,
    file: resolve(import.meta.dirname, "../../../.cache/package/sypi-0.5.0.tgz"),
    onReadEntry: (entry) => {
      entries.push(entry.path);
    },
  });
  expect(entries.length).toBeGreaterThan(0);
  expect(
    entries.filter(
      (path) =>
        path.includes("plugins/subagents/") || path.includes("node_modules/@sypi/subagents/"),
    ),
  ).toEqual([]);
  const manifest = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "../../../package.json"), "utf8"),
  ) as { dependencies?: Record<string, unknown> };
  expect(manifest.dependencies?.["@sypi/subagents"]).toBeUndefined();
});
