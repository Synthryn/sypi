import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { ContributionRegistry } from "../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginCommandDispatcher } from "../../packages/runtime/src/plugins/dispatch.ts";
import { PluginGenerationRegistry } from "../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../packages/runtime/src/plugins/hooks.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { seam } from "./reset-probe.ts";
import type { RuntimeContext } from "../../packages/runtime/src/service/application/context.ts";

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

/** Must run before the application starts: the accounts fetcher is bound at bootstrap. */
export function stubResetEndpoints() {
  seam.probes.length = 0;
  vi.stubGlobal("fetch", resetEndpoints);
}

/** An OAuth record, so an allowed spend really succeeds. */
export function saveOAuthAccount(ctx: RuntimeContext) {
  seam.credential = ctx.accounts.auth.store.save(
    { provider: "anthropic", accountId: "acct", model: "default", kind: "subscription" },
    {
      type: "oauth",
      accessToken: "sk-ant-oat01-FIXTURE",
      refreshToken: "refresh-FIXTURE",
      expiresAt: Date.now() + 3_600_000,
    },
  ).id;
}

function profileIdOf(opened: RpcEnvelope): string {
  const profile =
    opened.kind === "response" && "result" in opened
      ? (opened.result as ControlObject)["profile"]
      : null;
  const id = profile && typeof profile === "object" ? (profile as ControlObject)["id"] : undefined;
  if (typeof id !== "string") throw new Error("runtime.open did not name a profile");
  return id;
}

export function reply(text: string): Response {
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
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** A role the delegator resolves: package `fixture/route`, contribution `contribution`. */
const ROLE = {
  origin: "fixture",
  packageId: "route",
  contributionId: "contribution",
  roleId: "review",
  revision: "role-1",
  label: "Reviewer",
  credentialReference: "fixture-credential",
  modelReference: "fixture-model",
  effort: null,
  instructions: "Review",
  tools: [],
  fileGrantIds: [],
};

export interface StartOptions {
  /** Answers the primary model's first request: a status to fail with, or a gate to hold it on. */
  first?: { status: number } | { gate: Promise<void> };
  /** Saves a profile with a child role and selects it, so a package can delegate. */
  role?: boolean;
}

/** Registers the per-test setup and teardown and returns the harness starter. */
export function resetHarness() {
  let cleanup: (() => Promise<void>) | undefined;
  beforeEach(stubResetEndpoints);
  afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
    seam.credential = "";
    vi.unstubAllGlobals();
  });
  return async function start({ first, role }: StartOptions = {}) {
    let primaryCalls = 0;
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-reset-reentry-"));
    const workspace = join(root, "workspace");
    const stateDirectory = join(root, "state");
    mkdirSync(workspace);
    mkdirSync(stateDirectory, { mode: 0o700 });
    if (role)
      openPrivateProfileStore({ stateDirectory, workspaceDirectory: workspace }).create(
        {
          id: "delegating",
          displayName: "Delegating",
          revision: "saved",
          sections: {
            authReferences: {
              local: { credentialReference: "fixture-credential", modelReference: "fixture-model" },
            },
            pluginConfiguration: { local: { hostChildWork: { roles: [ROLE] } } },
          },
        },
        [],
      );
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
          selection: {
            accountId: "standby-account",
            apiKey: "standby-key",
            model: "standby-model",
          },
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
    const ctx = seam.ctx as RuntimeContext;
    // Saved before the profile is selected: a new account moves the selection revision.
    saveOAuthAccount(ctx);
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    let sequence = 0;
    const call = async (method: string, params: ControlObject = {}) =>
      parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest(method, `rr-${++sequence}`, params)),
      );
    const opened = await call("client.runtime.open", {});
    cleanup = async () => {
      await client.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    };
    if (role) await createRemoteProfilePeer(client).selectProfile("delegating");
    const profile = role ? "delegating" : profileIdOf(opened);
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
  };
}
