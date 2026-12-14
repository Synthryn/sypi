import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../../../packages/runtime/src/plugins/hooks.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type * as RouterModule from "../../../../packages/runtime/src/service/application/dispatch/router.ts";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";

/**
 * Saved resets are never spent by an internal path. Every re-entry hard-codes its method, so this
 * puts a probe at the dispatch seam: before each `client.session.submit` / `client.queue.remove`
 * goes through, the probe sends a real `client.account.spendReset` with the SAME principal,
 * connection id and re-entry marker, and records the answer. The call itself then runs unchanged.
 */
const seam = vi.hoisted(() => ({
  ctx: undefined as RuntimeContext | undefined,
  credential: "",
  probes: [] as Probe[],
}));
type Probe = {
  method: string;
  connectionId: string;
  reentry: true | undefined;
  reply: RpcEnvelope;
};

vi.mock("../../../../packages/runtime/src/service/application/dispatch/router.ts", async (load) => {
  const real = await load<typeof RouterModule>();
  const { encodeRpcRequest: encode, parseRpcEnvelope: parse } =
    await import("../../../../packages/protocol/src/rpc-envelope.ts");
  return {
    ...real,
    installDispatchCore(ctx: RuntimeContext) {
      real.installDispatchCore(ctx);
      const inner = ctx.dispatchCore;
      seam.ctx = ctx;
      ctx.dispatchCore = async (frame, principal, sendFrame, connectionId, reentry) => {
        const call = parse(frame);
        if (
          seam.credential &&
          call.kind === "request" &&
          (call.method === "client.session.submit" || call.method === "client.queue.remove")
        ) {
          const spend = encode("client.account.spendReset", "probe", {
            accountId: seam.credential,
            creditId: "g1",
            confirm: true,
          });
          const answer = await inner(spend, principal, sendFrame, connectionId, reentry);
          if (answer)
            seam.probes.push({ method: call.method, connectionId, reentry, reply: parse(answer) });
        }
        return inner(frame, principal, sendFrame, connectionId, reentry);
      };
    },
  };
});

const API = "https://api.anthropic.com/api/";
/** The accounts fetcher is the global fetch at bootstrap: only the Anthropic reset endpoints answer. */
const resetEndpoints = vi.fn<
  (input: string | URL | Request, init?: RequestInit) => Promise<Response>
>(async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (init?.method === "POST" && url.startsWith(`${API}organizations/org-1/reset_rate_limits`))
    return Response.json({ result: "reset" });
  if (url === `${API}oauth/profile`) return Response.json({ organization: { uuid: "org-1" } });
  if (url.startsWith(`${API}oauth/usage?cedar_ember=1`))
    return Response.json({
      cedar_ember: {
        eligible: true,
        next_grant_id: "g1",
        grants: [
          {
            id: "g1",
            resets_left: 1,
            usable_now: true,
            label: "Weekly",
            ends_at: "2099-01-01T00:00:00Z",
            clears: ["weekly"],
          },
        ],
      },
    });
  return new Response("not found", { status: 404 });
});

function reply(text: string): Response {
  const item = {
    type: "message",
    id: "item",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  const events = [
    { type: "response.output_item.added", output_index: 0, response_id: "r", item },
    { type: "response.output_item.done", response_id: "r", output_index: 0, item },
    {
      type: "response.completed",
      response_id: "r",
      response: { id: "r", status: "completed", output: [item] },
    },
  ];
  return new Response(
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    {
      headers: { "content-type": "text/event-stream" },
    },
  );
}

let cleanup: (() => Promise<void>) | undefined;
beforeEach(() => {
  seam.probes.length = 0;
  vi.stubGlobal("fetch", resetEndpoints);
});
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  seam.credential = "";
  vi.unstubAllGlobals();
});

/** `first` answers the primary model's first request: a status to fail with, or a gate to hold it on. */
async function start(first?: { status: number } | { gate: Promise<void> }) {
  let primaryCalls = 0;
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-reset-reentry-"));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  let admitted: ControlObject | undefined;
  const events = new PluginEventPublisher();
  events.listen((event) => {
    if (event.event.phase === "run.admitted" && event.event.context.kind === "operation")
      admitted = { ...event.event.context.scope };
  });
  const generations = new PluginGenerationRegistry();
  const graph = { revision: "reset-reentry", packages: [] };
  generations.commit(graph, [], () => graph);
  const dispatcher = new PluginCommandDispatcher(
    new ContributionRegistry("reset-reentry", {
      protocol: { major: 1, minor: 1 },
      features: ["contribution.registry.v1"],
      interactions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
    }),
    generations,
  );
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    pluginRoute: {
      dispatcher,
      events,
      authenticateAttachment: () => true,
      permissions: () => [],
    },
    additionalProviders: [
      {
        label: "Standby",
        credentialReference: "standby-credential",
        modelReference: "standby-model",
        selection: { accountId: "standby-account", apiKey: "standby-key", model: "standby-model" },
        fetcher: async () => reply("standby answer"),
      },
    ],
    provider: {
      label: "Primary",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture-account", apiKey: "primary-key", model: "fixture-model" },
      fetcher: async () => {
        primaryCalls += 1;
        // A gate holds the second request: the first (a warm-up) is what captures the configuration.
        if (!first || primaryCalls > ("gate" in first ? 2 : 1)) return reply("primary answer");
        if ("gate" in first) {
          if (primaryCalls === 1) return reply("primary answer");
          await first.gate;
          return reply("primary answer");
        }
        return new Response(JSON.stringify({ error: { message: "nope" } }), {
          status: first.status,
        });
      },
    },
  });
  // Saved before the profile is selected: a new account moves the selection revision.
  const ctx = seam.ctx as RuntimeContext;
  const record = ctx.accounts.auth.store.save(
    { provider: "anthropic", accountId: "acct", model: "default", kind: "subscription" },
    {
      type: "oauth",
      accessToken: "sk-ant-oat01-FIXTURE",
      refreshToken: "refresh-FIXTURE",
      expiresAt: Date.now() + 3_600_000,
    },
  );
  seam.credential = record.id;
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  let sequence = 0;
  const call = async (method: string, params: ControlObject = {}) =>
    parseRpcEnvelope(await client.sendFrame(encodeRpcRequest(method, `rr-${++sequence}`, params)));
  const opened = await call("client.runtime.open", {});
  const profileObject = (
    (opened.kind === "response" && "result" in opened ? opened.result : {}) as ControlObject
  )["profile"] as ControlObject;
  const profile = profileObject["id"] as string;
  cleanup = async () => {
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  };
  await call("client.runtime.policy.set", {
    resumeJitterSeconds: 15,
    redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
    providerRetry: { maxAttempts: 0, baseDelayMs: 100, maxDelayMs: 1000 },
    modelFallback: {
      chain: [{ credentialReference: "standby-credential", modelReference: "standby-model" }],
      revert: "next-turn",
      on: "all",
    },
  });
  const submit = async (id: string) => {
    const current = await call("client.runtime.open", {});
    const snapshot = ("result" in current ? current.result : {}) as ControlObject;
    return call("client.session.submit", {
      sequenceId: id,
      payload: { text: "plan" },
      selectionRevision: snapshot["selectionRevision"] as string,
    });
  };
  return { ctx, client, call, submit, profileId: profile, scope: () => admitted, dispatcher };
}

const outcomeOf = (probe: Probe | undefined) => probe?.reply;
const REFUSED = { kind: "response", error: { code: -32001 } };
const RESET = { kind: "response", result: { outcome: "reset" } };

it("a model-fallback resubmit on the person's window cannot spend a saved reset", async () => {
  const run = await start({ status: 429 });
  const terminals = new Promise<void>((resolve) => {
    let seen = 0;
    run.client.onFrame((frame) => {
      const parsed = parseRpcEnvelope(frame);
      if (
        parsed.kind === "notification" &&
        parsed.method === "runtime.session.terminal" &&
        ++seen === 2
      )
        resolve();
    });
  });
  expect(await run.submit("say-1")).toMatchObject({
    kind: "response",
    result: { status: "admitted" },
  });
  await terminals;
  const submits = seam.probes.filter((probe) => probe.method === "client.session.submit");
  expect(submits[1]?.connectionId).toBe(submits[0]?.connectionId);
  expect(outcomeOf(submits[0])).toMatchObject(RESET);
  expect(outcomeOf(submits[1])).toMatchObject(REFUSED);
  expect(submits.map((probe) => probe.reentry)).toEqual([undefined, true]);
});

it("package command callbacks cannot spend a saved reset, even when they cancel a queued turn", async () => {
  let release!: () => void;
  const run = await start({ gate: new Promise<void>((resolve) => (release = resolve)) });
  // The run that captures the admitted configuration also holds the primary model's first request.
  const busy = run.submit("busy");
  await vi.waitFor(() => expect(run.scope()).toBeDefined());
  const scope = run.scope() as ControlObject;
  let packageSubmit!: (...args: unknown[]) => Promise<string>;
  vi.spyOn(run.dispatcher, "invoke").mockImplementation(((...args: unknown[]) => {
    packageSubmit = args[3] as typeof packageSubmit;
    return {
      operationId: "op",
      invocationId: "inv",
      status: "admitted",
      package: { origin: "fixture", id: "route" },
      completed: Promise.resolve({ status: "failed", reason: "probe only" }),
    };
  }) as never);
  const invoked = await run.call("client.command.invoke", {
    attachmentId: "attachment",
    command: { registrationId: "registration", expectedRevision: "1" },
    submissionId: "command-1",
    profileId: run.profileId,
    expectedConfigRevision: scope["configRevision"] as string,
    arguments: {},
  });
  expect(invoked, JSON.stringify(invoked)).toMatchObject({ kind: "response", result: {} });

  // The person queues a message behind the busy turn and removes it: their own call may spend.
  await run.submit("queued-by-person");
  const own = [...run.ctx.queue.values()].find(
    ({ receipt }) => receipt.scope.submissionId === "queued-by-person",
  );
  expect(own).toBeDefined();
  expect(
    await run.call("client.queue.remove", {
      scope: own?.receipt.scope as never,
      expectedVersion: own?.receipt.version as never,
    }),
  ).toMatchObject({ kind: "response" });

  // The package's model submission queues behind the same turn; aborting it cancels through queue.remove.
  const abort = new AbortController();
  const pending = packageSubmit(
    "hello",
    abort.signal,
    { package: { origin: "fixture", id: "route" }, profileId: run.profileId },
    {
      operationId: "op",
      profileId: run.profileId,
      runId: "run",
      generation: "generation",
      configRevision: scope["configRevision"],
    },
    undefined,
  );
  const settled = pending.catch((error: unknown) => error);
  await vi.waitFor(() =>
    expect(
      [...run.ctx.queue.values()].some(
        ({ receipt }) => !["busy", "queued-by-person"].includes(receipt.scope.submissionId),
      ),
    ).toBe(true),
  );
  abort.abort();
  expect(String(await settled)).toContain("did not complete");
  release();
  await busy;

  const removes = seam.probes.filter((probe) => probe.method === "client.queue.remove");
  expect(removes[1]?.connectionId).toBe(removes[0]?.connectionId);
  expect(outcomeOf(removes[0])).toMatchObject(RESET);
  expect(outcomeOf(removes[1])).toMatchObject(REFUSED);
  expect(removes.map((probe) => probe.reentry)).toEqual([undefined, true]);
});
