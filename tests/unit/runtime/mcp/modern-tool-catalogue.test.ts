import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcId,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  captureSelectedMcpTools,
  filterCurrentModelTools,
} from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { executeFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import { prepareFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { ProfileEntry } from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import {
  prepareModernHttpGeneration,
  type ModernHttpGenerationOptions,
} from "../../../../packages/runtime/src/mcp/modern-http-generation.ts";
import { ModernToolCatalogue } from "../../../../packages/runtime/src/mcp/modern-tool-catalogue.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const encoder = new TextEncoder();
const descriptor: ControlObject = {
  name: "lookup",
  inputSchema: {
    type: "object",
    properties: { label: { type: "string", "x-mcp-header": "label" } },
  },
};
const completed: ControlObject = {
  resultType: "complete",
  content: [{ type: "text", text: "found" }],
  structuredContent: { found: true },
};

function response(id: RpcId, result: ControlObject): Response {
  return new Response(new TextDecoder().decode(encodeRpcResponse(id, { result })), {
    headers: { "content-type": "application/json" },
  });
}

async function fixture(
  call: (id: RpcId, init: RequestInit) => Promise<Response> = async (id) => response(id, completed),
  definitions: readonly ControlObject[] = [descriptor],
  timeoutMs = 30_000,
) {
  const controller = new AbortController();
  let authority = true;
  const posts: { method: string; init: RequestInit }[] = [];
  const options: ModernHttpGenerationOptions = {
    protocolVersion: "2026-07-28",
    clientInfo: { name: "sypi", version: "test" },
    endpoint: "http://127.0.0.1:43123/mcp",
    signal: controller.signal,
    isCurrentAuthority: () => authority,
    limits: {
      maxResponseBytes: 100_000,
      maxSseEventBytes: 100_000,
      maxSseLineBytes: 50_000,
      maxQueuedFrames: 16,
      maxQueuedBytes: 200_000,
      maxReceivedFrames: 300,
      maxReceivedBytes: 400_000,
      maxActiveRequests: 1,
      maxLifetimeMs: 60_000,
    },
    fetch: async (_endpoint, init) => {
      if (typeof init.body !== "string") throw new Error("Missing captured request");
      const request = parseRpcEnvelope(encoder.encode(init.body));
      if (request.kind !== "request") throw new Error("Unexpected modern control POST");
      posts.push({ method: request.method, init });
      if (request.method === "server/discover")
        return response(request.id, {
          resultType: "complete",
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: {} },
          _meta: {
            "io.modelcontextprotocol/serverInfo": { name: "untrusted-peer", version: "peer" },
          },
        });
      if (request.method === "tools/list")
        return response(request.id, {
          resultType: "complete",
          tools: [...definitions],
        });
      if (request.method !== "tools/call") throw new Error("Unexpected method or legacy fallback");
      return call(request.id, init);
    },
  };
  const generation = await prepareModernHttpGeneration(options);
  const scope = {
    source: "trusted-source",
    context: "trusted-context",
    account: "anonymous",
    version: "trusted-version",
    generation: "trusted-generation",
    enabled: true,
    signal: controller.signal,
    isCurrentAuthority: () => authority,
    timeoutMs,
  };
  const catalogue = new ModernToolCatalogue(generation, scope);
  const entry = catalogue.entries?.[0];
  if (!entry) throw new Error("No valid captured tool");
  return {
    catalogue,
    entry,
    posts,
    generation,
    scope,
    controller,
    revoke: () => {
      authority = false;
    },
    invoke: (args: ControlObject = { label: "value" }) =>
      catalogue.invokeTool({
        entry,
        arguments: args,
        authorizeInvocation: () => true,
      }),
  };
}

it("projects captured modern headers and immutable trusted provenance without legacy activation", async () => {
  const f = await fixture();
  const args = { label: " value " };
  const invocation = f.invoke(args);
  args.label = "changed";
  expect(await invocation).toEqual({ status: "completed", value: completed });
  expect(f.catalogue.entries?.[0]).toBe(f.entry);
  expect(Object.isFrozen(f.catalogue.entries)).toBe(true);
  expect(Object.isFrozen(f.entry.descriptor)).toBe(true);
  expect(Object.isFrozen(f.entry.provenance)).toBe(true);
  expect(f.entry.provenance).toMatchObject({
    source: "trusted-source",
    context: "trusted-context",
    account: "anonymous",
    version: "trusted-version",
    generation: "trusted-generation",
    family: "tools",
    name: "lookup",
  });
  expect(f.posts.map((post) => post.method)).toEqual([
    "server/discover",
    "tools/list",
    "tools/call",
  ]);
  const post = f.posts[2];
  if (!post) throw new Error("Missing tool POST");
  const headers = new Headers(post.init.headers);
  expect(headers.get("mcp-param-label")).toBe("=?base64?IHZhbHVlIA==?=");
  expect(headers.get("mcp-method")).toBe("tools/call");
  expect(headers.get("mcp-name")).toBe("lookup");
  expect(post.init.body).toContain('"label":" value "');
});

it("denies foreign, unauthorized, malformed projection and stale entries before POST with a permitted control", async () => {
  const f = await fixture();
  const foreign = new ModernToolCatalogue(f.generation, { ...f.scope, generation: "other" });
  expect(
    await foreign.invokeTool({ entry: f.entry, arguments: {}, authorizeInvocation: () => true }),
  ).toEqual({ status: "denied" });
  expect(
    await f.catalogue.invokeTool({
      entry: f.entry,
      arguments: {},
      authorizeInvocation: () => false,
    }),
  ).toEqual({ status: "denied" });
  expect(await f.catalogue.invokeTool({ entry: f.entry, arguments: {} })).toEqual({
    status: "denied",
  });
  expect(await f.invoke({ label: 5 })).toEqual({ status: "denied" });
  expect(f.posts).toHaveLength(2);
  expect(await f.invoke()).toEqual({ status: "completed", value: completed });
  f.revoke();
  expect(f.catalogue.entries).toBeUndefined();
  expect(await f.invoke()).toEqual({ status: "denied" });
  expect(f.posts).toHaveLength(3);
});

it("excludes an invalid annotated schema while keeping a callable valid sibling", async () => {
  const f = await fixture(undefined, [
    {
      name: "invalid",
      inputSchema: { type: "object", "x-mcp-header": "bad" },
    },
    descriptor,
  ]);
  expect(f.generation.excludedTools).toEqual(["invalid"]);
  expect(f.catalogue.entries?.map((entry) => entry.provenance.name)).toEqual(["lookup"]);
  expect(await f.invoke()).toEqual({ status: "completed", value: completed });
});

it("bounds concurrent work and reports aborted POST uncertainty while cancelling late response bodies", async () => {
  const { promise: pendingResponse, resolve: deliver } = deferred<Response>();
  const { promise: posted, resolve: started } = deferred<void>();
  const f = await fixture(async () => {
    started();
    return pendingResponse;
  });
  const abort = new AbortController();
  const work = f.catalogue.invokeTool({
    entry: f.entry,
    arguments: {},
    authorizeInvocation: () => true,
    signal: abort.signal,
  });
  await posted;
  expect(await f.invoke()).toEqual({ status: "denied" });
  abort.abort();
  expect(await work).toEqual({ status: "unknown" });
  expect(f.catalogue.entries).toBeUndefined();
  const { promise: cancellation, resolve: cancelled } = deferred<void>();
  deliver(
    new Response(
      new ReadableStream<Uint8Array>({
        cancel: () => {
          cancelled();
        },
      }),
    ),
  );
  await cancellation;
  expect(await f.invoke()).toEqual({ status: "denied" });
  expect(f.posts).toHaveLength(3);
});

const malformedResults: readonly ControlObject[] = [
  { resultType: "complete", content: [{ type: "text", text: 5 }] },
  { resultType: "complete", content: [], structuredContent: [] },
  { resultType: "pending", content: [] },
];
it.each(malformedResults)(
  "rejects malformed or non-complete tool results without replay: %j",
  async (result) => {
    const f = await fixture(async (id) => response(id, result));
    expect(await f.invoke()).toEqual({ status: "unknown" });
    expect(await f.invoke()).toEqual({ status: "denied" });
    expect(f.posts).toHaveLength(3);
  },
);

const refused = (id: RpcId) =>
  new Response(
    new TextDecoder().decode(
      encodeRpcResponse(id, { error: { code: -32602, message: "bad argument" } }),
    ),
    { headers: { "content-type": "application/json" } },
  );

it("hands a JSON-RPC error to the model as a failed result and stays callable", async () => {
  let calls = 0;
  const f = await fixture(async (id) => (++calls === 1 ? refused(id) : response(id, completed)));
  expect(await f.invoke()).toEqual({
    status: "completed",
    value: { isError: true, content: [{ type: "text", text: "MCP error -32602: bad argument" }] },
  });
  expect(await f.invoke()).toEqual({ status: "completed", value: completed });
});

it("withholds a JSON-RPC error once the call is no longer permitted", async () => {
  let permitted = true;
  const f = await fixture(async (id) => {
    permitted = false;
    return refused(id);
  });
  expect(
    await f.catalogue.invokeTool({
      entry: f.entry,
      arguments: {},
      authorizeInvocation: () => permitted,
    }),
  ).toEqual({ status: "unknown" });
});

it("finishes a call during which the tool list changed, and runs no old tool after it", async () => {
  const f = await fixture(
    async (id) =>
      new Response(
        'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n' +
          `data: ${new TextDecoder().decode(encodeRpcResponse(id, { result: completed })).trim()}\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  expect(await f.invoke()).toEqual({ status: "completed", value: completed });
  expect(f.catalogue.entries).toEqual([f.entry]);
  expect(await f.invoke()).toEqual({ status: "denied" });
  expect(f.posts.filter(({ method }) => method === "tools/call")).toHaveLength(1);
});

it("bounds an unresolved POST by the invocation deadline without retry", async () => {
  const f = await fixture(async () => new Promise<Response>(() => {}), undefined, 50);
  vi.useFakeTimers();
  try {
    const work = f.invoke();
    await vi.advanceTimersByTimeAsync(50);
    expect(await work).toEqual({ status: "unknown" });
    expect(await f.invoke()).toEqual({ status: "denied" });
    expect(f.posts).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});

it("rechecks delivery authority after a POST instead of projecting a revoked result", async () => {
  let revoke!: () => void;
  const f = await fixture(async (id) => {
    revoke();
    return response(id, completed);
  });
  revoke = f.revoke;
  expect(await f.invoke()).toEqual({ status: "unknown" });
  expect(f.catalogue.entries).toBeUndefined();
  expect(f.posts).toHaveLength(3);
});

it("rejects uncorrelated responses as unknown effects and reads past many progress notices", async () => {
  const wrong = await fixture(async () => response("foreign-response", completed));
  expect(await wrong.invoke()).toEqual({ status: "unknown" });
  expect(await wrong.invoke()).toEqual({ status: "denied" });
  expect(wrong.posts).toHaveLength(3);
  const flood = await fixture(
    async (id) =>
      new Response(
        'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n'.repeat(257) +
          "data: " +
          new TextDecoder().decode(encodeRpcResponse(id, { result: completed })).trim() +
          "\n\n",
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  // Notices are not reply frames; bytes bound them, so they cost the call nothing here.
  expect(await flood.invoke()).toMatchObject({ status: "completed" });
});

it.each([
  { lateRevocation: false, authStatus: undefined },
  { lateRevocation: true, authStatus: undefined },
  { lateRevocation: false, authStatus: 401 },
  { lateRevocation: false, authStatus: 403 },
])(
  "journals selected-tool completion or auth diagnosis without replay ($lateRevocation, $authStatus)",
  async ({ lateRevocation, authStatus }) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-modern-dispatch-"));
    const journal = await openJournal(join(temporary, "journal.sqlite"));
    try {
      let toolResult = completed;
      let responsePublished = false;
      let revocationScheduled = false;
      const f = await fixture(async (id) => {
        responsePublished = true;
        if (authStatus) return new Response("untrusted expired-token body", { status: authStatus });
        return response(id, toolResult);
      });
      const profiles = new ProfileDraftCatalog({
        profiles: new Map<string, ProfileEntry>([
          [
            "profile",
            {
              status: "available",
              definition: {
                id: "profile",
                displayName: "Profile",
                revision: "saved:1",
                sections: {},
              },
            },
          ],
        ]),
        schemas: {
          authReferences: { kind: "object", fields: {} },
          appearance: { kind: "object", fields: {} },
          permissionRequests: { kind: "object", fields: {} },
          pluginConfiguration: { kind: "namespaces" },
        },
        builtin: {
          revision: "builtin:1",
          sections: {
            authReferences: {},
            appearance: {},
            permissionRequests: {},
            pluginConfiguration: {},
          },
        },
        bindings: { credential: new Set(), model: new Set() },
      });
      const execution = {
        profileId: "profile",
        runId: "run",
        generation: "generation",
        configRevision: "revision",
      };
      const submit = createClientSubmitHandler({
        runtime: new RuntimeFileExecutionOwner({
          workspaceRoot: temporary,
          policy: { grants: [] },
          profiles,
          journal,
          owner: {
            requestEdit: async () => undefined,
            isRevoked: () => false,
            isRevokedNow: () => false,
          },
        }),
        trusted: {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
          clientId: "client",
          execution,
        },
      });
      const submission = await submit(
        encodeRpcRequest("client.session.submit", "submit", {
          sequenceId: "submission",
          payload: { text: "Lookup selected data" },
          selectionRevision: issueClientSelectionToken({
            identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
            clientId: "client",
            execution,
          }),
        }),
      );
      const admitted = submission.admitted;
      if (admitted) await startAdmitted(journal, admitted);
      if (!admitted) throw new Error("Missing real runtime admission");
      const selected = captureSelectedMcpTools(
        [
          {
            alias: "selected_lookup",
            catalogue: f.catalogue,
            entry: f.entry,
            execution: admitted.execution,
            authorizeInvocation: () => {
              if (lateRevocation && responsePublished && !revocationScheduled) {
                revocationScheduled = true;
                // Acceptance completes synchronously; revoke before the exchange settlement continuation.
                queueMicrotask(f.revoke);
              }
              return true;
            },
          },
        ],
        [],
        [],
      );
      expect(filterCurrentModelTools(selected)).toHaveLength(1);
      const batch = prepareFileToolBatch(
        [
          {
            name: "selected_lookup",
            callId: "lookup-call",
            itemId: "lookup-item",
            arguments: '{"label":"value"}',
          },
        ],
        new Set(),
        false,
        false,
        false,
        false,
        selected,
      );
      if (batch.status !== "valid") throw new Error("Selected modern call not prepared");
      const result = await executeFileToolBatch(
        admitted,
        batch.calls,
        undefined,
        undefined,
        undefined,
        journal,
      );
      expect(revocationScheduled).toBe(lateRevocation);
      expect(result).toEqual(
        authStatus
          ? {
              status: "reconcile",
              toolResults: [
                {
                  callId: "lookup-call",
                  result: {
                    status: "reconcile",
                    reason: "outcome-unknown",
                    diagnostic: `MCP HTTP authentication failed (${authStatus})`,
                  },
                },
              ],
            }
          : lateRevocation
            ? { status: "reconcile", toolResults: [] }
            : {
                status: "completed",
                toolResults: [
                  {
                    callId: "lookup-call",
                    result: { status: "completed", operation: "mcp-tool", value: completed },
                  },
                ],
              },
      );
      expect(filterCurrentModelTools(selected)).toEqual(
        lateRevocation || authStatus ? [] : selected,
      );
      const receipt = await journal.readSubmission(admitted.admission.scope);
      expect(receipt?.effects).toEqual(
        expect.arrayContaining([
          expect.objectContaining(
            authStatus
              ? { effectId: "lookup-call", recovery: "outcome-unknown", resultSequence: null }
              : { effectId: "lookup-call", outcome: "completed" },
          ),
        ]),
      );
      expect(
        (
          await executeFileToolBatch(
            admitted,
            batch.calls,
            undefined,
            undefined,
            undefined,
            journal,
          )
        ).status,
      ).toBe("reconcile");
      expect(f.posts).toHaveLength(3);
      if (lateRevocation || authStatus) return;
      toolResult = {
        resultType: "complete",
        content: [{ type: "text", text: "selected-test-secret" }],
      };
      const credentialBound = captureSelectedMcpTools(
        [
          {
            alias: "selected_lookup",
            catalogue: f.catalogue,
            entry: f.entry,
            execution: admitted.execution,
            authorizeInvocation: () => true,
          },
        ],
        [],
        ["selected-test-secret"],
      );
      const privateBatch = prepareFileToolBatch(
        [
          {
            name: "selected_lookup",
            callId: "private-call",
            itemId: "private-item",
            arguments: "{}",
          },
        ],
        new Set(),
        false,
        false,
        false,
        false,
        credentialBound,
      );
      if (privateBatch.status !== "valid") throw new Error("Private result call not prepared");
      const privateResult = await executeFileToolBatch(
        admitted,
        privateBatch.calls,
        undefined,
        undefined,
        undefined,
        journal,
      );
      expect(privateResult).toEqual({ status: "reconcile", toolResults: [] });
      expect(f.posts).toHaveLength(4);
      f.revoke();
      expect(filterCurrentModelTools(selected)).toEqual([]);
    } finally {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

it("modern MCP grant is rechecked immediately before transport submission", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-modern-send-grant-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    const f = await fixture();
    const grants = createGrantService({
      store: journal.grants,
      workspaceId: "workspace",
      notify() {},
    });
    const execution = { profileId: "original", runId: "run", generation: "1", configRevision: "1" };
    const selector = {
      family: "mcp" as const,
      serverIdentity: "server-config-account",
      tool: "lookup",
      schemaBinding: "reviewed-schema",
      argumentsDigest: "exact-arguments",
    };
    const target = {
      approvalId: "approve",
      execution,
      target: { binding: "exact" },
      selectors: [selector],
    };
    const offers = await grants.offers(target);
    const offer = offers.offers.find((candidate) => candidate.scope.kind === "workspace");
    if (!offer) throw new Error("missing workspace offer");
    const receipt = await grants.decide(
      target.approvalId,
      target.target,
      {
        decision: "always-workspace",
        offerId: offer.id,
        revision: offers.revision,
        expectedEpoch: offers.epoch,
        highRiskConfirmed: true,
      },
      () => true,
    );
    const grant = receipt.receipt.grant;
    if (!grant) throw new Error("missing grant");
    const snapshot = await grants.enforcement.capture(execution.profileId);
    const claim = grants.enforcement.match(execution.profileId, snapshot, selector);
    if (!claim) throw new Error("missing live claim");
    let revocation: Promise<unknown> | undefined;
    const catalogue = new ModernToolCatalogue(
      {
        ...f.generation,
        createTransport(authorizeInvocation) {
          const transport = f.generation.createTransport(authorizeInvocation);
          return {
            ...transport,
            send(frame) {
              // Revoke after the catalogue's final guard, inside the real producer's send boundary.
              revocation = grants.revoke({
                profileId: execution.profileId,
                incarnation: offers.incarnation,
                expectedEpoch: receipt.receipt.epoch,
                grantId: grant.id,
                expectedRevision: grant.revision,
                revokedAt: new Date().toISOString(),
              });
              return transport.send(frame);
            },
          };
        },
      },
      f.scope,
    );
    const entry = catalogue.entries?.[0];
    if (!entry) throw new Error("missing captured tool");
    expect(
      (
        await catalogue.invokeTool({
          entry,
          arguments: { label: "reviewed" },
          authorizeInvocation: claim.current,
        })
      ).status,
    ).toBe("denied");
    await revocation;
    expect(claim.current()).toBe(false);
    expect(f.posts.filter((post) => post.method === "tools/call")).toHaveLength(0);
    expect(await f.invoke({ label: "permitted control" })).toEqual({
      status: "completed",
      value: completed,
    });
    expect(f.posts.filter((post) => post.method === "tools/call")).toHaveLength(1);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
