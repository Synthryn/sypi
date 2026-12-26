import { mkdirSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { prepareModernHttpGeneration } from "../../../../packages/runtime/src/mcp/modern-http-generation.ts";
import { ModernToolCatalogue } from "../../../../packages/runtime/src/mcp/modern-tool-catalogue.ts";
import type { ProfileEntry } from "../../../../packages/runtime/src/profiles/resolve.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
  type ClientSubmitResult,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
  type ClientTurnProgress,
  type ClientTurnUsage,
} from "../../../../packages/runtime/src/sessions/client-turn-peer.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const identity = {
  runtimeId: "runtime-mcp-peer",
  historyId: "history-mcp-peer",
  sessionId: "session-mcp-peer",
};
const execution = {
  profileId: "profile-a",
  runId: "view-run",
  generation: "view-generation",
  configRevision: "view-revision",
};
const selection = {
  accountId: "synthetic-account",
  apiKey: "synthetic-provider-secret",
  model: "synthetic-model",
};

function frame(id: string, selectedExecution = execution, selectedIdentity = identity): Uint8Array {
  return encodeRpcRequest("client.session.submit", id, {
    sequenceId: id,
    selectionRevision: issueClientSelectionToken({
      identity: selectedIdentity,
      clientId: "client-a",
      execution: selectedExecution,
    }),
    payload: { text: "Use the selected lookup." },
  });
}

function chatResponse(call: boolean): Response {
  const delta = call
    ? {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "lookup-call",
            type: "function",
            function: { name: "selected_lookup", arguments: "{}" },
          },
        ],
      }
    : { role: "assistant", content: "Lookup handled." };
  return new Response(
    `data: ${JSON.stringify({ id: call ? "chat-call" : "chat-final", object: "chat.completion.chunk", created: 1_800_000_000, model: "synthetic-model", usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }, choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("runtime peer binds selected MCP tools to admitted execution", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-client-mcp-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  try {
    const profiles = new ProfileDraftCatalog({
      profiles: new Map<string, ProfileEntry>([
        [
          "profile-a",
          {
            status: "available",
            definition: {
              id: "profile-a",
              displayName: "Profile A",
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
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles,
      journal,
    });
    const dispatched =
      (handler: (frame: Uint8Array) => Promise<ClientSubmitResult>) =>
      async (request: Uint8Array) => {
        const result = await handler(request);
        if (result.admitted) await startAdmitted(journal, result.admitted);
        return result;
      };
    const submit = dispatched(
      createClientSubmitHandler({
        runtime,
        trusted: { identity, clientId: "client-a", execution },
      }),
    );
    let familyCatalogue: ModernToolCatalogue | undefined;
    const permittedCuts: unknown[] = [];
    const privateCuts: unknown[] = [];
    const unknownEffects: unknown[] = [];
    const unknownFollowups: unknown[] = [];
    const expectedUserRecord = expect.objectContaining({
      kind: "user-message",
      content: expect.objectContaining({ text: "Use the selected lookup." }),
    });
    const cases = [
      {
        mode: "permit",
        selections: 1,
        requests: 2,
        calls: 1,
        outcome: "completed",
        status: "completed",
        advertised: true,
      },
      {
        mode: "unknown",
        selections: 1,
        requests: 1,
        calls: 1,
        outcome: null,
        // The turn is closed with the call's outcome unknown, so the session stays usable.
        status: "provider-failed",
        advertised: true,
      },
      {
        mode: "reflection",
        selections: 1,
        requests: 1,
        calls: 1,
        outcome: "completed",
        // A turn whose result echoed the credential stays closed to everything after it.
        status: "reconciliation-required",
        advertised: true,
      },
      {
        mode: "denied",
        selections: 1,
        requests: 2,
        calls: 0,
        outcome: "cancelled",
        status: "completed",
        advertised: true,
      },
      {
        mode: "stale",
        selections: 1,
        requests: 2,
        calls: 0,
        outcome: undefined,
        status: "completed",
        advertised: true,
      },
      {
        mode: "foreign",
        selections: 1,
        requests: 2,
        calls: 0,
        outcome: "cancelled",
        status: "completed",
        advertised: false,
      },
      {
        mode: "revoked",
        selections: 1,
        requests: 2,
        calls: 0,
        outcome: "cancelled",
        status: "completed",
        advertised: true,
      },
      {
        mode: "late",
        selections: 1,
        requests: 1,
        calls: 1,
        outcome: "completed",
        status: "provider-failed",
        advertised: true,
      },
      {
        mode: "cancel",
        selections: 1,
        requests: 1,
        calls: 1,
        outcome: "completed",
        // Revocation prevents projection even when cancellation follows a known completion.
        status: "stopped",
        advertised: true,
      },
      {
        mode: "none",
        selections: 0,
        requests: 1,
        calls: 0,
        outcome: undefined,
        status: "completed",
        advertised: false,
      },
      {
        mode: "throw",
        selections: 1,
        requests: 0,
        calls: 0,
        outcome: undefined,
        status: "reconciliation-required",
        advertised: false,
      },
      {
        mode: "malformed",
        selections: 1,
        requests: 0,
        calls: 0,
        outcome: undefined,
        status: "reconciliation-required",
        advertised: false,
      },
    ] as const;
    for (const expected of cases) {
      const { mode } = expected;
      const scenarioIdentity = { ...identity, sessionId: `session-${mode}` };
      const scenarioSubmit = dispatched(
        createClientSubmitHandler({
          runtime,
          trusted: { identity: scenarioIdentity, clientId: "client-a", execution },
        }),
      );
      let current = true;
      let invocations = 0;
      const invocationRequests: { readonly method: string; readonly params: unknown }[] = [];
      let selectorCalls = 0;
      let providerCalls = 0;
      const abort = new AbortController();
      const generation = await prepareModernHttpGeneration({
        protocolVersion: "2026-07-28",
        endpoint: "http://127.0.0.1:43123/mcp",
        signal: new AbortController().signal,
        isCurrentAuthority: () => current,
        clientInfo: { name: "SyPi", version: "test" },
        limits: {
          maxResponseBytes: 1_000_000,
          maxSseEventBytes: 1_000_000,
          maxSseLineBytes: 500_000,
          maxQueuedFrames: 16,
          maxQueuedBytes: 2_000_000,
          maxReceivedFrames: 128,
          maxReceivedBytes: 2_000_000,
          maxActiveRequests: 8,
          maxLifetimeMs: 60_000,
        },
        fetch: async (_endpoint, init) => {
          if (typeof init?.body !== "string") throw new Error("missing MCP body");
          const request = parseRpcEnvelope(new TextEncoder().encode(init.body));
          if (request.kind !== "request") throw new Error("unexpected MCP notification");
          let result: ControlObject;
          if (request.method === "server/discover")
            result = {
              resultType: "complete",
              supportedVersions: ["2026-07-28"],
              capabilities: { tools: {} },
            };
          else if (request.method === "tools/list")
            result = {
              resultType: "complete",
              tools: [{ name: "lookup", inputSchema: { type: "object" } }],
            };
          else {
            invocationRequests.push({ method: request.method, params: request.params });
            invocations++;
            if (mode === "unknown") throw new Error("synthetic uncertain MCP delivery");
            result = {
              resultType: "complete",
              content: [
                {
                  type: "text",
                  text: mode === "reflection" ? selection.apiKey : "known lookup result",
                },
              ],
            };
          }
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
            headers: { "content-type": "application/json" },
          });
        },
      });
      const catalogue = new ModernToolCatalogue(generation, {
        source: "selected-server",
        context: "workspace",
        account: "synthetic",
        version: "1",
        generation: "captured-generation",
        enabled: true,
        signal: new AbortController().signal,
        isCurrentAuthority: () => current,
      });
      if (mode === "permit") familyCatalogue = catalogue;
      const entry = catalogue.entries?.[0];
      if (!entry) throw new Error("missing modern tool entry");
      let selectedContext:
        | Parameters<
            NonNullable<Parameters<typeof createRuntimeClientPeer>[0]["selectMcpTools"]>
          >[0]
        | undefined;
      const authorityInputs: Parameters<NonNullable<SelectedMcpTool["authorizeInvocation"]>>[0][] =
        [];
      const selected: SelectedMcpTool[] = [];
      const results: ClientTurnDisplayResult[] = [];
      const progress: ClientTurnProgress[] = [];
      const usage: ClientTurnUsage[] = [];
      const requests: string[] = [];
      const authorizationHeaders: (string | null)[] = [];
      const observedJournal: OpenJournal =
        mode === "late" || mode === "cancel"
          ? {
              ...journal,
              recordResult: async (...args) => {
                const receipt = await journal.recordResult(...args);
                if (args[1] === "lookup-call" && args[2] === "completed") {
                  current = false;
                  if (mode === "cancel") abort.abort();
                }
                return receipt;
              },
            }
          : journal;
      const input = {
        submit: scenarioSubmit,
        journal: observedJournal,
        selection,
        provider: "chat-completions" as const,
        maxModelRequests: 2,
        signal: abort.signal,
        publish: (value: ClientTurnDisplayResult) => {
          results.push(value);
          return true;
        },
        publishProgress: (value: ClientTurnProgress) => {
          progress.push(value);
          return true;
        },
        publishUsage: (value: ClientTurnUsage) => {
          usage.push(value);
          return true;
        },
        selectMcpTools: (context: NonNullable<typeof selectedContext>) => {
          selectorCalls++;
          selectedContext = context;
          if (mode === "throw") throw new Error("selector failed");
          selected.push({
            alias: mode === "malformed" ? "invalid alias" : "selected_lookup",
            catalogue,
            entry: mode === "foreign" ? { ...entry } : entry,
            execution: {
              ...context.execution,
              ...(mode === "stale" ? { configRevision: "different" } : {}),
            },
            authorizeInvocation: (value) => {
              authorityInputs.push(value);
              return mode !== "denied";
            },
          });
          return selected;
        },
        fetcher: async (_request: Parameters<typeof fetch>[0], init?: RequestInit) => {
          if (typeof init?.body !== "string") throw new Error("missing provider body");
          requests.push(init.body);
          authorizationHeaders.push(new Headers(init.headers).get("authorization"));
          providerCalls++;
          if (providerCalls === 1) {
            if (mode === "permit") {
              const binding = selected[0];
              if (!binding) throw new Error("missing selected binding before mutation");
              Reflect.set(binding.execution, "configRevision", "ordinary-change-after-capture");
            }
            selected.splice(0);
            if (mode === "revoked") current = false;
          }
          return chatResponse(providerCalls === 1 && mode !== "none");
        },
      };
      const { selectMcpTools: omittedSelector, ...withoutSelector } = input;
      const peer = createRuntimeClientPeer(mode === "none" ? withoutSelector : input);
      void omittedSelector;
      // Construction retains the trusted function, not the caller-owned options object.
      input.selectMcpTools = () => {
        throw new Error("replaced selector must not run");
      };
      const id = `peer-${mode}`;
      await peer.sendFrame(frame(id, execution, scenarioIdentity));
      await peer.sendFrame(frame(id, execution, scenarioIdentity));
      const replayPeer = createRuntimeClientPeer(input);
      await replayPeer.sendFrame(frame(id, execution, scenarioIdentity));
      replayPeer.dispose();
      expect(selectorCalls).toBe(expected.selections);
      expect(selectedContext && Object.keys(selectedContext).toSorted()).toEqual(
        expected.selections === 0 ? undefined : ["execution", "scope"],
      );
      expect(Object.isFrozen(selectedContext)).toBe(true);
      expect(Object.isFrozen(selectedContext?.execution)).toBe(true);
      expect(Object.isFrozen(selectedContext?.scope)).toBe(true);
      expect(Object.isFrozen(selectedContext?.scope.identity)).toBe(true);
      expect(JSON.stringify(selectedContext) ?? "").not.toContain(selection.apiKey);
      expect(selectedContext?.scope).toEqual(
        expected.selections === 0
          ? undefined
          : { identity: scenarioIdentity, clientId: "client-a", submissionId: id },
      );
      expect(selectedContext?.execution.profileId).toBe(
        expected.selections === 0 ? undefined : execution.profileId,
      );
      expect(selectedContext?.execution.runId).not.toBe(execution.runId);
      expect(selectedContext?.execution.generation).not.toBe(execution.generation);
      expect(results).toHaveLength(1);
      expect(providerCalls).toBe(expected.requests);
      expect(invocations).toBe(expected.calls);
      expect(invocationRequests).toEqual(
        Array.from({ length: expected.calls }, () => ({
          method: "tools/call",
          params: expect.objectContaining({ name: "lookup", arguments: {} }),
        })),
      );
      const scope = { identity: scenarioIdentity, clientId: "client-a", submissionId: id };
      const receipt = await journal.readSubmission(scope);
      expect(receipt).toBeDefined();
      expect(receipt?.effects.find((effect) => effect.effectId === "lookup-call")?.outcome).toBe(
        expected.outcome,
      );
      const conversationScope = { ...scope, profileId: execution.profileId };
      const firstCut = await journal.conversation.readRequestCut(
        conversationScope,
        "__sypi_chat_completions_file_loop_round_1__",
      );
      expect(firstCut?.records).toEqual(
        mode === "throw" || mode === "malformed" ? undefined : [expectedUserRecord],
      );
      const secondCut = await journal.conversation.readRequestCut(
        conversationScope,
        "__sypi_chat_completions_file_loop_round_2__",
      );
      if (mode === "permit") {
        permittedCuts.push({
          mode,
          toolResult: secondCut?.records.find(
            (record) => record.kind === "tool-result" && record.effectId === "lookup-call",
          ),
          includesResult: JSON.stringify(secondCut)?.includes("known lookup result"),
        });
      }
      if (mode === "unknown" || mode === "late" || mode === "cancel" || mode === "reflection") {
        privateCuts.push({
          mode,
          secondCut,
          assistantText: await journal.conversation.readLatestAssistantText(conversationScope),
        });
      }
      if (mode === "unknown") {
        unknownEffects.push(receipt?.effects.find((effect) => effect.effectId === "lookup-call"));
      }
      expect(results[0]?.status).toBe(expected.status);
      expect(requests[0]?.includes("selected_lookup") ?? false).toBe(expected.advertised);
      expect(requests.at(1)?.includes("known lookup result") ?? false).toBe(mode === "permit");
      // test-lint-allow vacuous-universal: requests is empty for modes that never reach the provider (expected.requests === 0).
      expect(requests.every((body) => !body.includes(selection.apiKey))).toBe(true);
      expect(JSON.stringify([...results, ...progress, ...usage])).not.toContain(selection.apiKey);
      expect(authorizationHeaders).toEqual(
        Array.from({ length: expected.requests }, () => `Bearer ${selection.apiKey}`),
      );
      // A permitted or credential-reflecting result is authorized before it is projected.
      expect(authorityInputs.length > 0 || (mode !== "permit" && mode !== "reflection")).toBe(true);
      // test-lint-allow vacuous-universal: non-empty is asserted above for modes that complete an invocation; denied and refused modes record none.
      for (const value of authorityInputs) {
        expect(value.execution).toEqual(selectedContext?.execution);
        expect(value.scope).toEqual(scope);
      }
      if (mode === "unknown" || mode === "reflection") {
        await peer.sendFrame(frame("after-unknown", execution, scenarioIdentity));
        unknownFollowups.push({
          leaked: requests.some((body) => body.includes(selection.apiKey)),
          status: results.at(-1)?.status,
          providerCalls,
          invocations,
          selectorCalls,
        });
      }
      peer.dispose();
    }

    expect(permittedCuts).toEqual([
      {
        mode: "permit",
        toolResult: expect.objectContaining({ kind: "tool-result", effectId: "lookup-call" }),
        includesResult: true,
      },
    ]);
    // The canonical tool-call assistant message remains, but no tool result or follow-up is projected.
    expect(privateCuts).toEqual([
      { mode: "unknown", secondCut: undefined, assistantText: "" },
      { mode: "reflection", secondCut: undefined, assistantText: "" },
      { mode: "late", secondCut: undefined, assistantText: "" },
      { mode: "cancel", secondCut: undefined, assistantText: "" },
    ]);
    expect(unknownEffects).toEqual([
      expect.objectContaining({
        outcome: null,
        resultSequence: null,
        recovery: "outcome-unknown",
        operationDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      }),
    ]);
    expect(unknownFollowups).toEqual([
      { status: "completed", providerCalls: 2, invocations: 1, selectorCalls: 2, leaked: false },
      {
        status: "reconciliation-required",
        providerCalls: 1,
        invocations: 1,
        selectorCalls: 2,
        leaked: false,
      },
    ]);

    const { promise: entered, resolve: providerEntered } = deferred<void>();
    const { promise: released, resolve: releaseProvider } = deferred<void>();
    let recoveryRequests = 0;
    let recoverySelections = 0;
    const { promise: replayAdmission, resolve: replaySubmitted } = deferred<void>();
    const recoveredResults: ClientTurnDisplayResult[] = [];
    const recoveredUsage: ClientTurnUsage[] = [];
    const recoveryInput = {
      submit,
      journal,
      selection,
      provider: "chat-completions" as const,
      maxModelRequests: 1,
      publish: (value: ClientTurnDisplayResult) => {
        recoveredResults.push(value);
        return true;
      },
      publishUsage: (value: ClientTurnUsage) => {
        recoveredUsage.push(value);
        return true;
      },
      fetcher: async () => {
        recoveryRequests++;
        providerEntered();
        await released;
        return chatResponse(false);
      },
    };
    const originalPeer = createRuntimeClientPeer(recoveryInput);
    const originalSend = originalPeer.sendFrame(frame("disposed-default"));
    try {
      await entered;
      originalPeer.dispose();
      const recoveredPeer = createRuntimeClientPeer({
        ...recoveryInput,
        submit: async (request) => {
          const result = await submit(request);
          replaySubmitted();
          return result;
        },
        selectMcpTools: () => {
          recoverySelections++;
          throw new Error("default admission cannot acquire MCP tools on replay");
        },
      });
      try {
        const recoveredSend = recoveredPeer.sendFrame(frame("disposed-default"));
        await replayAdmission;
        expect(recoveredResults).toEqual([]);
        expect(recoveredUsage).toEqual([]);
        releaseProvider();
        await Promise.all([originalSend, recoveredSend]);
        await recoveredPeer.sendFrame(frame("disposed-default"));
        expect(recoveryRequests).toBe(1);
        expect(recoverySelections).toBe(0);
        expect(recoveredResults).toHaveLength(1);
        expect(recoveredResults[0]).toMatchObject({ status: "completed", text: "Lookup handled." });
        expect(recoveredUsage).toHaveLength(1);
        expect(recoveredUsage[0]?.calls).toEqual([
          expect.objectContaining({
            provider: "chat-completions",
            promptTokens: 3,
            completionTokens: 2,
            totalTokens: 5,
          }),
        ]);
        expect(recoveredUsage[0]?.submissionId).toBe("disposed-default");
        const recoveryReceipt = await journal.readSubmission({
          identity,
          clientId: "client-a",
          submissionId: "disposed-default",
        });
        expect(recoveryReceipt?.effects).toEqual([
          expect.objectContaining({
            effectId: "__sypi_chat_completions_file_loop_round_1__",
            outcome: "completed",
          }),
        ]);
      } finally {
        recoveredPeer.dispose();
      }
    } finally {
      releaseProvider();
      await originalSend;
      originalPeer.dispose();
    }

    const catalogue = familyCatalogue;
    const entry = catalogue?.entries?.[0];
    if (!catalogue || !entry) throw new Error("missing permitted family catalogue");
    for (const provider of [
      "responses",
      "chat-completions",
      "messages",
      "generate-content",
      "bedrock-converse",
    ] as const) {
      const requests: string[] = [];
      const familySubmit = dispatched(
        createClientSubmitHandler({
          runtime,
          trusted: {
            identity: { ...identity, sessionId: `family-${provider}` },
            clientId: "client-a",
            execution,
          },
        }),
      );
      const common = {
        submit: familySubmit,
        journal,
        selection,
        maxModelRequests: 1,
        publish: () => true,
        selectMcpTools: (context: { readonly execution: typeof execution }) => [
          {
            alias: "selected_lookup",
            catalogue,
            entry,
            execution: context.execution,
            authorizeInvocation: () => true,
          },
        ],
        fetcher: async (_request: Parameters<typeof fetch>[0], init?: RequestInit) => {
          if (typeof init?.body !== "string") throw new Error("missing family request");
          requests.push(init.body);
          return new Response("synthetic provider unavailable", { status: 503 });
        },
      };
      // A 503 is enough: only the dispatched request body matters here.
      const peer =
        provider === "responses"
          ? createRuntimeClientPeer(common)
          : provider === "chat-completions"
            ? createRuntimeClientPeer({ ...common, provider })
            : provider === "bedrock-converse"
              ? createRuntimeClientPeer({
                  ...common,
                  provider,
                  selection: { ...selection, region: "us-east-1" },
                  maxOutputTokens: 128,
                })
              : createRuntimeClientPeer({ ...common, provider, maxOutputTokens: 128 });
      await peer.sendFrame(
        frame(`family-${provider}`, execution, { ...identity, sessionId: `family-${provider}` }),
      );
      expect(requests).toHaveLength(1);
      expect(requests[0]).toContain("selected_lookup");
      peer.dispose();
    }

    let forbiddenSelections = 0;
    const peer = createRuntimeClientPeer({
      submit,
      journal,
      selection,
      maxModelRequests: 1,
      publish: () => true,
      selectMcpTools: () => {
        forbiddenSelections++;
        return [];
      },
      fetcher: async () => {
        throw new Error("refused admission dispatched");
      },
    });
    await expect(
      peer.sendFrame(frame("stale-frame", { ...execution, configRevision: "stale" })),
    ).rejects.toThrow("runtime did not admit");
    const uncertain = createRuntimeClientPeer({
      submit: async (request) => {
        const admitted = await submit(request);
        expect(admitted.admitted).toBeDefined();
        return {
          response: encodeRpcResponse("uncertain", {
            result: { status: "reconciliation-required" },
          }),
        };
      },
      journal,
      selection,
      maxModelRequests: 1,
      publish: () => true,
      selectMcpTools: () => {
        forbiddenSelections++;
        return [];
      },
    });
    expect(await uncertain.sendFrame(frame("uncertain"))).toEqual({
      status: "reconciliation-required",
      sequenceId: "uncertain",
    });
    expect(forbiddenSelections).toBe(0);
    expect(
      await journal.readSubmission({ identity, clientId: "client-a", submissionId: "uncertain" }),
    ).toBeDefined();
    peer.dispose();
    uncertain.dispose();
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
