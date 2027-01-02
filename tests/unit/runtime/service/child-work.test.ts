import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSync } from "tar";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { expect, it, vi } from "vitest";
import { RuntimeChildWork } from "../../../../packages/runtime/src/sessions/child-work.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { pluginToolFixture, toolSelector } from "../../../helpers/plugin-tools.ts";
import { makePluginFixtureWritable } from "../../../helpers/plugin-activation.ts";
import { withoutRequestContext } from "../../../helpers/request-context.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

function reply(block: ControlObject) {
  const events = [
    {
      type: "message_start",
      message: {
        id: "message",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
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
/** Whether a request is of a turn that started by itself to read an agent's result. */
const readsAgent = (request: ControlObject) =>
  JSON.stringify(request["messages"]).includes("started in the background has finished");
const sessionOf = (owner: ControlObject) => (owner["identity"] as ControlObject)["sessionId"];

async function fixture(
  mode:
    | "parallel"
    | "limits"
    | "authority"
    | "depth"
    | "drain-consent"
    | "unbound"
    | "background" = "parallel",
  managed = false,
  fallback = false,
) {
  const root = realpathSync(
    mkdtempSync(join(realpathSync(tmpdir()), "sypi-application-children-")),
  );
  const stateDirectory = join(root, "state");
  mkdirSync(stateDirectory, { mode: 0o700 });
  const runtimeId = `private-${createHash("sha256").update(stateDirectory).digest("hex").slice(0, 32)}`;
  const plugin = await pluginToolFixture("profile", undefined, runtimeId);
  const workspaceDirectory = join(plugin.root, "workspace");
  const registration = plugin.registry.discover().find((entry) => entry.descriptor.kind === "tool");
  if (!registration) throw new Error("tool not registered");
  let artifactPath: string | undefined;
  if (managed) {
    const directory = join(root, "package");
    mkdirSync(directory);
    const descriptors = plugin.registry.discover().map((entry) => entry.descriptor);
    const manifest = JSON.parse(
      readFileSync(join(plugin.root, "activation-tool-instance", "plugin-manifest.json"), "utf8"),
    );
    manifest.permissionMode = "inherit-profile";
    manifest.entry = {
      kind: "process",
      command: "node",
      args: [
        "live-peer.mjs",
        "route",
        "null",
        JSON.stringify(descriptors),
        JSON.stringify(portableContributionMode),
      ],
    };
    manifest.runtimes = [{ kind: "node", range: "22.x", managed: false }];
    writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
    for (const name of ["live-peer.mjs", "customization.mjs", "child-work.mjs"])
      copyFileSync(
        fileURLToPath(new URL(`../../../fixtures/protocol-peer/${name}`, import.meta.url)),
        join(directory, name),
      );
    artifactPath = join(root, "children.tgz");
    createSync({ cwd: directory, gzip: true, file: artifactPath, portable: true }, [
      "plugin-manifest.json",
      "live-peer.mjs",
      "customization.mjs",
      "child-work.mjs",
    ]);
  }
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(
    store.create(
      {
        id: "profile",
        displayName: "Parent",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          pluginConfiguration: {
            local: {
              hostSelections: { loop: { kind: "core" }, tools: [toolSelector] },
              hostChildWork: {
                roles: [
                  {
                    ...toolSelector,
                    roleId: "review",
                    revision: "role-1",
                    label: "Reviewer",
                    credentialReference: "child-credential",
                    // A role saved before its account re-listed models names one it no longer offers.
                    modelReference: mode === "unbound" ? "retired-model" : "child-model",
                    effort: null,
                    instructions: "Review explicit task",
                    fileGrantIds: [],
                    tools:
                      mode === "authority"
                        ? [{ kind: "core", id: "not-offered" }]
                        : mode === "depth"
                          ? [
                              {
                                kind: "extension",
                                reference: {
                                  registrationId: registration.registrationId,
                                  expectedRevision: registration.revision,
                                },
                              },
                            ]
                          : [],
                  },
                ],
                ...(fallback
                  ? {
                      fallbacks: {
                        review: [
                          { credentialReference: "fb-credential", modelReference: "fb-model" },
                        ],
                      },
                    }
                  : {}),
                limits: { providerRequests: 2, active: 2, queued: 1, total: 4 },
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const childrenStarted = gate<void>();
  const release = gate<void>();
  let active = 0;
  let maximum = 0;
  let childRequests = 0;
  let aborted = 0;
  const requests: ControlObject[] = [];
  /** While set, a turn that reads an agent's result gets no answer until it settles. */
  const reading: { until?: Promise<void> } = {};
  const approvals: PluginApproval[] = [];
  const errors: unknown[] = [];
  const provider = {
    kind: "messages" as const,
    label: "Offline parent",
    credentialReference: "credential",
    modelReference: "model",
    selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
    maxOutputTokens: 128,
    fetcher: async (_url: unknown, init?: RequestInit) => {
      if (typeof init?.body !== "string") throw new Error("missing provider request");
      const body = JSON.parse(init.body) as ControlObject;
      requests.push(body);
      if (readsAgent(body)) await reading.until;
      const tools = body["tools"] as ControlObject[];
      const tool = tools.find((entry) => JSON.stringify(entry).includes("schema-sentinel"));
      const asked = JSON.stringify((withoutRequestContext(body["messages"]) as unknown[]).at(-1));
      if (asked.includes("Use selected children") && !asked.includes("tool_result")) {
        if (!tool) return reply({ type: "text", text: "No child tool selected" });
        return reply({
          type: "tool_use",
          id: "parent-tool",
          name: tool["name"],
          input: {
            marker: `child-${asked.includes("and leave them") ? "detached" : mode === "depth" ? "parallel" : mode}`,
          },
        });
      }
      return reply({ type: "text", text: "Parent completed" });
    },
  };
  const childProvider = {
    ...provider,
    label: "Offline child",
    credentialReference: "child-credential",
    modelReference: "child-model",
    fetcher: async (_url: unknown, init?: RequestInit) => {
      if (typeof init?.body !== "string") throw new Error("missing child request");
      const body = JSON.parse(init.body) as ControlObject;
      requests.push(body);
      childRequests++;
      if (fallback) return new Response("rate limited", { status: 429 });
      active++;
      maximum = Math.max(maximum, active);
      if (childRequests >= 2) childrenStarted.resolve();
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
        const tools = body["tools"] as ControlObject[];
        const tool = tools.find((entry) => JSON.stringify(entry).includes("schema-sentinel"));
        if (mode === "depth" && !JSON.stringify(body["messages"]).includes("tool_result")) {
          if (!tool) {
            errors.push({ missingChildTool: tools });
            throw new Error("child tool absent");
          }
          return reply({
            type: "tool_use",
            id: "child-tool",
            name: tool["name"],
            input: { marker: "child-depth" },
          });
        }
        return reply({ type: "text", text: "Child result sentinel" });
      } finally {
        init?.signal?.removeEventListener("abort", abort);
        active--;
      }
    },
  };
  const fallbackProvider = {
    ...provider,
    label: "Offline fallback",
    credentialReference: "fb-credential",
    modelReference: "fb-model",
    fetcher: async (_url: unknown, init?: RequestInit) => {
      if (typeof init?.body !== "string") throw new Error("missing fallback request");
      requests.push(JSON.parse(init.body) as ControlObject);
      return reply({ type: "text", text: "Fallback result sentinel" });
    },
  };
  const options = {
    stateDirectory,
    workspaceDirectory,
    provider,
    additionalProviders: [childProvider, fallbackProvider],
    ...(managed
      ? {}
      : {
          pluginRoute: {
            dispatcher: plugin.dispatcher,
            events: plugin.events,
            authenticateAttachment: () => false,
            permissions: () => [],
          },
        }),
  };
  let app = await startPrivateRuntimeApplication(options);
  let client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  const peer = createRemoteProfilePeer(client);
  const detach = peer.onPluginApproval((approval) => {
    approvals.push(approval);
    void peer
      .decidePluginApproval(approval, "allow-once")
      .catch((error: unknown) => errors.push(error));
  });
  let serial = 0;
  const others: Awaited<ReturnType<typeof connectPrivateLocalService>>[] = [];
  /** A second window bound to its own folder or to `folder`, with every queue change it hears. */
  async function otherWindow(folder = join(root, `other-${others.length}`)) {
    mkdirSync(folder, { recursive: true });
    const connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: `other-${others.length}`,
    });
    others.push(connection);
    const pushes: ControlObject[] = [];
    connection.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.queue.changed")
        pushes.push(notice.params as ControlObject);
    });
    const call = async (method: string, params: ControlObject = {}) =>
      parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, `other-${++serial}`, params)),
      );
    await call("client.runtime.open", { workspace: folder });
    return { call, pushes };
  }
  async function rpc(method: string, params: ControlObject = {}) {
    const response = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `child-${++serial}`, params)),
    );
    if (response.kind !== "response" || "error" in response)
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  }
  async function rawRpc(method: string, params: ControlObject = {}) {
    return parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `child-${++serial}`, params)),
    );
  }
  async function submit(text = "Use selected children") {
    const opened = await rpc("client.runtime.open");
    const sequenceId = `submission-${serial}`;
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === sequenceId,
    );
    const admitted = await rpc("client.session.submit", {
      sequenceId,
      selectionRevision: opened["selectionRevision"],
      payload: { text },
    });
    expect(admitted["status"]).toBe("admitted");
    return { terminal };
  }
  await rpc("client.profile.select", { profileId: "profile" });
  if (artifactPath) {
    const review = await rpc("client.plugins.review", {
      artifactPath,
      sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
    });
    await rpc("client.plugins.approve", { reviewId: review["reviewId"] });
  }
  return {
    app,
    client,
    peer,
    plugin,
    rpc,
    rawRpc,
    otherWindow,
    submit,
    release,
    childrenStarted,
    requests,
    reading,
    approvals,
    errors,
    get maximum() {
      return maximum;
    },
    get childRequests() {
      return childRequests;
    },
    get aborted() {
      return aborted;
    },
    async restart() {
      detach();
      await client.close();
      await app.close();
      app = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        additionalProviders: [childProvider],
      });
      client = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      await rpc("client.runtime.open");
    },
    async close() {
      release.resolve();
      detach();
      for (const other of others) await other.close();
      await client.close();
      await app.close();
      await plugin.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it.each(["parallel", "limits", "depth"] as const)(
  "application child %s joins independent work and carries only accepted handoffs",
  async (mode) => {
    const f = await fixture(mode);
    try {
      const { terminal } = await f.submit();
      await Promise.race([
        f.childrenStarted.promise,
        terminal.then((value) => {
          throw new Error(
            `Parent ended before children: ${JSON.stringify({ value, errors: f.errors, requests: f.requests })}`,
          );
        }),
      ]);
      expect(f.maximum).toBe(2);
      const live = await f.rpc("client.queue.snapshot");
      expect(live["children"]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            roleLabel: "Reviewer",
            lifecycle: "running",
            model: "synthetic-model",
          }),
        ]),
      );
      // The plugin awaits its children only after its last start; an earlier release frees a slot
      // that the limits case needs taken.
      await eventually(() =>
        expect(f.plugin.host.removalStatus().pendingEffects).toBe(mode === "limits" ? 3 : 2),
      );
      f.release.resolve();
      const ended = await terminal;
      expect(
        ended,
        JSON.stringify({
          messages: f.requests.map((request) => request["messages"]),
          host: f.plugin.host.removalStatus(),
          errors: f.errors,
        }),
      ).toMatchObject({
        params: { status: "completed" },
      });
      const queue = await f.rpc("client.queue.snapshot");
      const children = queue["children"] as ControlObject[];
      expect(children).toHaveLength(mode === "limits" ? 3 : 2);
      expect(children.length).toBeGreaterThan(0);
      expect(
        children.every((child) => child["outcome"] === "completed"),
        JSON.stringify({ children, messages: f.requests.map((request) => request["messages"]) }),
      ).toBe(true);
      expect(
        children.some((child) => child["handoff"] === "accepted"),
        JSON.stringify(f.requests.map((request) => request["messages"])),
      ).toBe(true);
      const next = await f.submit("Read accepted handoff");
      expect(await next.terminal).toMatchObject({ params: { status: "completed" } });
      expect(JSON.stringify(f.requests.at(-1))).toContain("Reviewed child handoff sentinel");
      expect(JSON.stringify(f.requests.at(-1))).not.toContain("Child result sentinel");
      expect(JSON.stringify(f.requests)).toContain(
        mode === "depth"
          ? "depth-refused"
          : mode === "limits"
            ? "limits-disclosed"
            : "parallel-completed",
      );
      expect(f.errors).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

it("plugins hear of every model call once, a subagent's and a revived one's too", async () => {
  const f = await fixture();
  const heard: { phase: string; session: string; operation: string; call: string }[] = [];
  const seen = new Set<string>();
  const unlisten = f.plugin.events.listen(({ event }) => {
    // A listener hears an event when it is committed and again when it is published.
    if (event.context.kind !== "operation" || seen.has(event.eventId)) return;
    seen.add(event.eventId);
    const { sessionId, operationId } = event.context.scope;
    heard.push({
      phase: event.phase,
      session: sessionId,
      operation: operationId,
      call: `${operationId}/${event.relatedId}`,
    });
  });
  const usage = () => heard.filter(({ phase }) => phase === "model.usage");
  try {
    const { terminal } = await f.submit();
    await f.childrenStarted.promise;
    f.release.resolve();
    const parent = (await terminal).params as ControlObject;
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    const refs = children.map(({ child }) => child as ControlObject);
    expect(refs).toHaveLength(2);
    // Two calls of the parent and one of each subagent, each in the session that made it.
    expect(f.requests).toHaveLength(4);
    expect(usage()).toHaveLength(4);
    for (const [owner, calls] of [[parent, 2], ...refs.map((ref) => [ref, 1] as const)] as const)
      expect(
        usage().filter(
          ({ session, operation }) =>
            session === sessionOf(owner) && operation === owner["submissionId"],
        ),
      ).toHaveLength(calls);
    const [first] = refs;
    if (!first) throw new Error("no subagent ran");
    // Of a subagent's own run plugins hear nothing else than before.
    expect(
      heard
        .filter(({ operation }) => operation === first["submissionId"])
        .map(({ phase }) => phase),
    ).toEqual(["run.started", "model.usage", "run.settled"]);

    const { runId } = first["execution"] as ControlObject;
    await f.rpc("client.child.revive", { childRunId: runId ?? null });
    await eventually(() => expect(usage()).toHaveLength(5));
    expect(f.requests).toHaveLength(5);
    expect(usage().at(-1)?.session).toBe(sessionOf(first));
    expect(new Set(usage().map(({ call }) => call)).size).toBe(5);
  } finally {
    unlisten();
    await f.close();
  }
});

it("application child falls back to the next model on a provider limit, in a fresh admission", async () => {
  const f = await fixture("parallel", false, true);
  try {
    const { terminal } = await f.submit();
    const ended = await terminal;
    expect(ended).toMatchObject({ params: { status: "completed" } });
    const queue = await f.rpc("client.queue.snapshot");
    const children = queue["children"] as ControlObject[];
    expect(children).toHaveLength(2);
    for (const child of children) {
      expect(child).toMatchObject({
        outcome: "completed",
        served: {
          model: "fb-model",
          fellBackFrom: [{ model: "child-model", reason: "rate-limit" }],
        },
      });
    }
    // The child's own transcript is readable by run ID, with the fallback attempt's reply.
    const first = children[0] as ControlObject;
    const runId = ((first["child"] as ControlObject)["execution"] as ControlObject)["runId"];
    const read = await f.rpc("client.child.entries", { childRunId: runId as string });
    expect(JSON.stringify(read["entries"])).toContain("Fallback result sentinel");
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("application refuses a role exceeding parent offers beside permitted parallel controls", async () => {
  const f = await fixture("authority");
  try {
    const { terminal } = await f.submit();
    expect(await terminal).toMatchObject({ params: { status: "completed" } });
    expect(f.childRequests).toBe(0);
    expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual([]);
    expect(JSON.stringify(f.requests)).toContain("authority-refused");
  } finally {
    await f.close();
  }
});

it("application admits the parent while a role's model is gone, refusing only that child", async () => {
  const f = await fixture("unbound");
  try {
    const { terminal } = await f.submit();
    expect(await terminal).toMatchObject({ params: { status: "completed" } });
    expect(f.childRequests).toBe(0);
    expect((await f.rpc("client.queue.snapshot"))["children"]).toEqual([]);
    expect(JSON.stringify(f.requests)).toContain("unbound-refused");
  } finally {
    await f.close();
  }
});

it("application parent Stop cascades to both children without replay", async () => {
  const f = await fixture();
  try {
    const { terminal } = await f.submit();
    await f.childrenStarted.promise;
    const opened = await f.rpc("client.runtime.open");
    const target = opened["activeStop"] as ControlObject;
    expect(target).toBeDefined();
    const { status: _status, ...exact } = target;
    await f.rpc("client.session.stop", exact);
    expect(await terminal).toMatchObject({ params: { status: "stopped" } });
    expect(f.aborted).toBe(2);
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(children).toHaveLength(2);
    expect(
      children.every(
        (child) => child["outcome"] === "interrupted" && child["retirement"] === "quiescent",
      ),
    ).toBe(true);
    const before = f.childRequests;
    await f.restart();
    const recovered = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(recovered).toEqual(children);
    expect(f.childRequests).toBe(before);
  } finally {
    await f.close();
  }
});

it("application single connection answers child consent during plugin drain", async () => {
  const f = await fixture("drain-consent", true);
  try {
    const { terminal } = await f.submit();
    await Promise.race([
      f.childrenStarted.promise,
      terminal.then(() => {
        throw new Error("parent ended before children");
      }),
    ]);
    let settled = false;
    const drain = f.client
      .sendFrame(
        encodeRpcRequest("client.plugins.enabled.set", "disable", {
          origin: "fixture",
          packageId: "route",
          scope: "project",
          enabled: false,
        }),
      )
      .then((frame) => {
        const response = parseRpcEnvelope(frame);
        expect(
          response.kind === "response" && !("error" in response),
          JSON.stringify(response),
        ).toBe(true);
        settled = true;
        return undefined;
      });
    await eventually(async () => {
      expect(await f.rpc("client.plugins.list")).toMatchObject({
        packages: [expect.objectContaining({ enabled: false })],
      });
    });
    expect(settled).toBe(false);
    const beforeApprovals = f.approvals.length;
    f.release.resolve();
    await drain;
    const ended = await terminal;
    expect(
      ended,
      JSON.stringify({
        messages: f.requests.map((request) => request["messages"]),
        host: f.plugin.host.removalStatus(),
        errors: f.errors,
      }),
    ).toMatchObject({
      params: { status: "completed" },
    });
    expect(f.aborted).toBe(0);
    expect(f.childRequests).toBe(3);
    expect(f.approvals.length).toBeGreaterThan(beforeApprovals);
    expect(f.errors).toEqual([]);
    const before = f.childRequests;
    const next = await f.submit();
    expect(await next.terminal).toMatchObject({ params: { status: "completed" } });
    expect(f.childRequests).toBe(before);
    expect(await f.rpc("client.plugins.list")).toMatchObject({
      packages: [expect.objectContaining({ enabled: false })],
    });
  } finally {
    await f.close();
  }
});

/** The error part of a response, which must be the same for another window's child and an unknown one. */
function refusal(envelope: ReturnType<typeof parseRpcEnvelope>) {
  return envelope.kind === "response" && "error" in envelope ? envelope.error : envelope;
}
function runIdOf(entry: ControlObject): string {
  return ((entry["child"] as ControlObject)["execution"] as ControlObject)["runId"] as string;
}

it("another folder's window cannot see, read, stop or revive this window's subagents", async () => {
  const f = await fixture();
  try {
    const other = await f.otherWindow();
    const opened = await other.call("client.queue.snapshot");
    const start =
      opened.kind === "response" && "result" in opened ? (opened.result as ControlObject) : {};
    await other.call("client.queue.follow", { epoch: start["epoch"], cursor: start["cursor"] });
    const { terminal } = await f.submit();
    await f.childrenStarted.promise;
    const children = (await f.rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(children).toHaveLength(2);
    const [first, second] = children.map(runIdOf);
    const theirs = await other.call("client.queue.snapshot");
    expect(theirs).toMatchObject({ result: { children: [] } });
    for (const method of ["client.child.entries", "client.child.stop", "client.child.revive"]) {
      const unknown = refusal(await other.call(method, { childRunId: "no-such-run" }));
      expect(unknown).toMatchObject({ code: -32008 });
      expect(refusal(await other.call(method, { childRunId: first as string }))).toEqual(unknown);
    }
    expect(f.aborted).toBe(0);
    // The window that started them still reads and stops them.
    expect(
      (await f.rpc("client.child.entries", { childRunId: first as string }))["entries"],
    ).toBeDefined();
    expect(await f.rpc("client.child.stop", { childRunId: first as string })).toEqual({
      status: "ok",
    });
    await eventually(() => expect(f.aborted).toBe(1));
    f.release.resolve();
    await terminal;
    expect(await f.rpc("client.child.revive", { childRunId: first as string })).toEqual({
      status: "ok",
    });
    // A reply on the other window's own connection: every push sent before it has arrived.
    await other.call("client.queue.snapshot");
    expect(other.pushes.length).toBeGreaterThan(0);
    expect(JSON.stringify(other.pushes)).not.toContain(first as string);
    expect(JSON.stringify(other.pushes)).not.toContain(second as string);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("a window that does not show the subagent's tree cannot steer it; the owner's window can, up to the rate limit", async () => {
  const f = await fixture();
  try {
    const other = await f.otherWindow();
    const { terminal } = await f.submit();
    await f.childrenStarted.promise;
    const [first] = ((await f.rpc("client.queue.snapshot"))["children"] as ControlObject[]).map(
      runIdOf,
    );
    const unknown = refusal(
      await other.call("client.child.steer", { childRunId: "no-such-run", text: "hi" }),
    );
    expect(unknown).toMatchObject({ code: -32008, message: "that subagent is unknown" });
    // Six refused steers from the other window leave the owner's whole allowance (6 a minute) unspent.
    for (let i = 0; i < 6; i++)
      expect(
        refusal(
          await other.call("client.child.steer", { childRunId: first as string, text: "hi" }),
        ),
      ).toEqual(unknown);
    for (let i = 0; i < 6; i++)
      expect(
        await f.rpc("client.child.steer", { childRunId: first as string, text: `n${i}` }),
      ).toEqual({
        delivery: "delivered",
      });
    expect(
      refusal(await f.rawRpc("client.child.steer", { childRunId: first as string, text: "n6" })),
    ).toMatchObject({ code: -32008, message: expect.stringContaining("too many messages") });
    expect(
      refusal(await f.rawRpc("client.child.steer", { childRunId: first as string, text: " " })),
    ).toMatchObject({ code: -32602 });
    expect(
      refusal(
        await f.rawRpc("client.child.steer", {
          childRunId: first as string,
          text: "x".repeat(4097),
        }),
      ),
    ).toMatchObject({ code: -32602 });
    expect(f.aborted).toBe(0);
    f.release.resolve();
    await terminal;
  } finally {
    await f.close();
  }
});

it("a Stop while the finished reply waits for a background agent keeps the reply complete", async () => {
  const release = gate<void>();
  const joined = gate<void>();
  // Stands in for a background child that runs until Stop reaches it.
  type Real<K extends "join" | "stop"> = (
    this: RuntimeChildWork,
    ...args: Parameters<RuntimeChildWork[K]>
  ) => ReturnType<RuntimeChildWork[K]>;
  const real: { readonly join: Real<"join">; readonly stop: Real<"stop"> } =
    RuntimeChildWork.prototype;
  const realJoin = real.join;
  const realStop = real.stop;
  const joinSpy = vi.spyOn(RuntimeChildWork.prototype, "join").mockImplementation(async function (
    this: RuntimeChildWork,
    ...args
  ) {
    joined.resolve();
    await release.promise;
    return realJoin.apply(this, args);
  });
  const stopSpy = vi.spyOn(RuntimeChildWork.prototype, "stop").mockImplementation(function (
    this: RuntimeChildWork,
    ...args
  ) {
    release.resolve();
    return realStop.apply(this, args);
  });
  const f = await fixture();
  try {
    const { terminal } = await f.submit("Hello");
    await joined.promise;
    const opened = await f.rpc("client.runtime.open");
    const { status: _status, ...exact } = opened["activeStop"] as ControlObject;
    await f.rpc("client.session.stop", exact);
    expect((await terminal).params).toMatchObject({ status: "completed" });
  } finally {
    joinSpy.mockRestore();
    stopSpy.mockRestore();
    await f.close();
  }
});

it.each(["stopped", "finished"] as const)(
  "a finished turn whose background agent is %s starts a turn to read the result only if nobody pressed Stop",
  async (end) => {
    const joined = gate<void>();
    // Read as a plain function: the spy passes each call on with the instance it was made on.
    const { join: realJoin } = RuntimeChildWork.prototype as {
      readonly join: (
        this: RuntimeChildWork,
        ...args: Parameters<RuntimeChildWork["join"]>
      ) => ReturnType<RuntimeChildWork["join"]>;
    };
    const joinSpy = vi.spyOn(RuntimeChildWork.prototype, "join").mockImplementation(function (
      this: RuntimeChildWork,
      ...args
    ) {
      joined.resolve();
      return realJoin.apply(this, args);
    });
    const f = await fixture("background");
    const answer = gate<void>();
    f.reading.until = answer.promise;
    const woken = () => f.requests.filter(readsAgent);
    try {
      const { terminal } = await f.submit();
      await joined.promise;
      await eventually(() => expect(f.childRequests).toBe(1));
      if (end === "stopped") {
        const opened = await f.rpc("client.runtime.open");
        const { status: _status, ...exact } = opened["activeStop"] as ControlObject;
        await f.rpc("client.session.stop", exact);
      } else f.release.resolve();
      expect((await terminal).params).toMatchObject({ status: "completed" });
      // The turn it starts is the work of the window whose turn started the agent.
      await eventually(async () => {
        expect(woken().length > 0).toBe(end === "finished");
        expect(await f.rpc("client.window.work")).toMatchObject({ turns: end === "finished" });
      });
      answer.resolve();
      expect(f.aborted).toBe(end === "stopped" ? 1 : 0);
      // A turn started by itself is admitted before this one, so it has asked the model by its end.
      const next = await f.submit("Hello again");
      await next.terminal;
      expect(woken().length > 0).toBe(end === "finished");
      expect(f.errors).toEqual([]);
    } finally {
      answer.resolve();
      joinSpy.mockRestore();
      await f.close();
    }
  },
);

it("ends the agents of the window that stops its work, and leaves another window's in that session", async () => {
  const f = await fixture("background");
  try {
    await f.rpc("client.runtime.policy.set", {
      resumeJitterSeconds: 15,
      redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
      childWork: {
        isolation: true,
        autoApply: false,
        worktreeBase: "",
        branchPrefix: "sypi/child-",
        keepWorktrees: false,
        maxRuntimeSeconds: 0,
      },
      childDelegation: {
        delegation: "balanced",
        structured: true,
        maxBackground: 2,
        maxDetached: 1,
        revive: true,
        directorMode: false,
        allowedModels: [],
        maxEffort: "medium",
        isolatedCommands: "ask",
        isolationBackend: "git-worktree",
        ovnfsPath: "",
        roleDirs: [],
      },
    });
    const owners = await f.submit("Use selected children and leave them");
    expect((await owners.terminal).params).toMatchObject({ status: "completed" });
    await eventually(() => expect(f.childRequests).toBe(1));

    const { session } = await f.rpc("client.runtime.open");
    const joined = await f.otherWindow(join(f.plugin.root, "workspace"));
    await joined.call("client.session.open", { sessionId: (session as ControlObject)["id"] });
    const opened = (await joined.call("client.runtime.open")) as unknown as {
      result: ControlObject;
    };
    const sent = await joined.call("client.session.submit", {
      sequenceId: "joined",
      selectionRevision: opened.result["selectionRevision"],
      payload: { text: "Hello" },
    });
    expect(sent).toMatchObject({ result: { status: "admitted" } });
    expect(await joined.call("client.window.work")).toMatchObject({
      result: { turns: true, background: false },
    });
    expect(await joined.call("client.window.stop")).toMatchObject({
      result: { status: "stopped" },
    });
    expect(await joined.call("client.window.work")).toMatchObject({ result: { turns: false } });
    expect(await f.rpc("client.window.work")).toMatchObject({ turns: false, background: true });
    const { rows, children } = await f.rpc("client.queue.snapshot");
    expect((rows as ControlObject[]).map((row) => row["state"])).toEqual(["completed", "removed"]);
    expect(children).toMatchObject([{ lifecycle: "running" }]);
    expect(f.aborted).toBe(0);

    await f.rpc("client.window.stop");
    await eventually(() => expect(f.aborted).toBe(1));
  } finally {
    await f.close();
  }
});

it("stop and continue sends the next message when the finished reply only waited for its agent", async () => {
  const f = await fixture("background");
  try {
    const first = await f.submit();
    await eventually(() => expect(f.childRequests).toBe(1));
    await eventually(() => expect(JSON.stringify(f.requests)).toContain("background-started"));
    const next = await f.submit("Hello again");
    const opened = await f.rpc("client.runtime.open");
    const { status: _status, ...exact } = opened["activeStop"] as ControlObject;
    await f.rpc("client.session.stopAndContinue", exact);
    expect((await first.terminal).params).toMatchObject({ status: "completed" });
    expect((await next.terminal).params).toMatchObject({ status: "completed" });
    // The stopped agent's own session stays held; the person's goes on.
    expect((await f.rpc("client.queue.snapshot"))["pausedSessions"]).not.toContainEqual(
      exact["identity"],
    );
  } finally {
    await f.close();
  }
});
