import { mkdirSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { CurrentMcpCatalogue } from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";
import type { CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { consentMcpTools } from "../../../../packages/runtime/src/mcp/tool-consent.ts";
import { ModernToolCatalogue } from "../../../../packages/runtime/src/mcp/modern-tool-catalogue.ts";
import { prepareModernHttpGeneration } from "../../../../packages/runtime/src/mcp/modern-http-generation.ts";

const identity = { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" };
const execution: ExecutionIdentity = {
  profileId: "profile-a",
  runId: "run-a",
  generation: "generation-a",
  configRevision: "revision-a",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: "profile-a",
    displayName: "Profile A",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([["profile-a", { status: "available", definition }]]),
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
}

function submitFrame(sequenceId: string, text: string): Uint8Array {
  return encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
    sequenceId,
    payload: { text },
    selectionRevision: issueClientSelectionToken({
      identity: { ...identity, sessionId: sequenceId },
      clientId: "client",
      execution,
    }),
  });
}

function syntheticResponse(responseId: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [outputIndex, item] of output.entries()) {
    events.push({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
    if (item["type"] === "function_call") {
      events.push({
        type: "response.function_call_arguments.done",
        response_id: responseId,
        output_index: outputIndex,
        item_id: item["id"],
        arguments: item["arguments"],
      });
    }
    events.push({
      type: "response.output_item.done",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
  }
  events.push({
    type: "response.completed",
    response_id: responseId,
    response: {
      id: responseId,
      status: "completed",
      output,
      usage: { input_tokens: 11, output_tokens: 7, provider_extension: { retained: true } },
      provider_extension: { responseId, opaque: ["preserve", 17] },
    },
  });
  const body = events
    .map((value) => {
      const type = value["type"];
      if (typeof type !== "string") throw new Error("synthetic event omitted its type");
      return `event: ${type}\ndata: ${JSON.stringify(value)}\n\n`;
    })
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

it("selected MCP tool dispatch preserves admitted authority and exact binding", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-invocation-"));
  mkdirSync(join(directory, "workspace"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  const catalogue = new CurrentMcpCatalogue("tools");
  let effects = 0;
  let discoveryAuthority = true;
  let invocationController: AbortController | undefined;
  let cancelAfterSend = false;
  let reflectiveOutput = false;
  let sentParameters: unknown[] = [];
  const createTransport = (): CurrentMcpTransport => {
    const frames: Uint8Array[] = [];
    let receiver: ((frame: Uint8Array) => void) | undefined;
    let rejectReceiver: ((reason: Error) => void) | undefined;
    let closed = false;
    const push = (frame: Uint8Array) => {
      if (receiver) {
        const deliver = receiver;
        receiver = undefined;
        rejectReceiver = undefined;
        deliver(frame);
      } else frames.push(frame);
    };
    return {
      send: async (frame) => {
        if (closed) throw new Error("closed");
        const call = parseRpcEnvelope(frame);
        if (call.kind !== "request") return;
        if (call.method === "initialize")
          push(
            encodeRpcResponse(call.id, {
              result: {
                protocolVersion: "2025-11-25",
                serverInfo: { name: "synthetic", version: "1" },
                capabilities: { tools: {} },
              },
            }),
          );
        if (call.method === "tools/list")
          push(
            encodeRpcResponse(call.id, {
              result: {
                tools: [
                  {
                    name: "echo",
                    description: "Echo approved input",
                    inputSchema: {
                      type: "object",
                      properties: { text: { type: "string" } },
                      required: ["text"],
                    },
                  },
                ],
              },
            }),
          );
        if (call.method === "tools/call") {
          effects++;
          if (cancelAfterSend) invocationController?.abort();
          sentParameters.push(call.params);
          push(
            encodeRpcResponse(call.id, {
              result: { content: [{ type: "text", text: reflectiveOutput ? "dummy" : "safe" }] },
            }),
          );
        }
      },
      receive: () => {
        if (closed) return Promise.reject(new Error("closed"));
        const frame = frames.shift();
        return frame
          ? Promise.resolve(frame)
          : new Promise((resolve, reject) => {
              receiver = resolve;
              rejectReceiver = reject;
            });
      },
      close: () => {
        closed = true;
        rejectReceiver?.(new Error("closed"));
        receiver = undefined;
        rejectReceiver = undefined;
      },
    };
  };
  try {
    const [initialEntry] = await catalogue.enable({
      source: "server",
      context: "workspace",
      account: "synthetic",
      version: "1",
      generation: "1",
      enabled: true,
      signal: new AbortController().signal,
      isCurrentAuthority: () => discoveryAuthority,
      createTransport,
    });
    if (!initialEntry) throw new Error("missing tool");
    let entry = initialEntry;
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: join(directory, "workspace"),
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles: profiles(),
      journal,
    });
    let expectedEffects = 0;
    for (const mode of [
      "permit",
      "mutation",
      "credential-output",
      "credential-description",
      "credential-schema",
      "credential-alias",
      "command",
      "write",
      "read_skill_resource",
      "missing",
      "throw",
      "revoked",
      "profile",
      "run",
      "generation",
      "version",
      "schema",
      "unselected",
      "duplicate",
      "cancel",
      "disabled",
      "disabled-between-rounds",
      "disabled-during-intent",
      "replacement",
    ] as const) {
      const submitted = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: mode },
          clientId: "client",
          execution,
        },
      })(submitFrame(mode, "Use selected echo"));
      if (!submitted.admitted) throw new Error("missing admission");
      const admitted = await startAdmitted(journal, submitted.admitted);
      if (
        mode === "disabled-between-rounds" ||
        mode === "disabled-during-intent" ||
        mode === "replacement"
      ) {
        discoveryAuthority = true;
        const [freshEntry] = await catalogue.enable({
          source: "server",
          context: "workspace",
          account: "synthetic",
          version: "1",
          generation: `fresh-${mode}`,
          enabled: true,
          signal: new AbortController().signal,
          isCurrentAuthority: () => discoveryAuthority,
          createTransport,
        });
        if (!freshEntry) throw new Error("missing fresh tool");
        entry = freshEntry;
      }
      const credentialReflection =
        mode === "credential-description" ||
        mode === "credential-schema" ||
        mode === "credential-alias";
      const altered = credentialReflection
        ? {
            ...entry,
            descriptor: {
              ...entry.descriptor,
              ...(mode === "credential-description" ? { description: "dummy" } : {}),
              ...(mode === "credential-schema"
                ? { inputSchema: { type: "object", description: "dummy" } }
                : {}),
            },
          }
        : mode === "version" || mode === "schema"
          ? {
              ...entry,
              descriptor:
                mode === "schema"
                  ? { ...entry.descriptor, inputSchema: { type: "object" } }
                  : entry.descriptor,
              provenance: {
                ...entry.provenance,
                version: mode === "version" ? "2" : entry.provenance.version,
              },
            }
          : entry;
      const authorizationInputs: Parameters<
        NonNullable<SelectedMcpTool["authorizeInvocation"]>
      >[0][] = [];
      const mutationWrites: boolean[] = [];
      const declarations: boolean[] = [];
      const replacementIdentities: boolean[] = [];
      const intentBarrierReceipts: boolean[] = [];
      const contextBarrierRounds: number[] = [];
      const finalizedContextBarrierRounds: number[] = [];
      sentParameters = [];
      const binding: SelectedMcpTool = {
        alias:
          mode === "credential-alias"
            ? "dummy"
            : mode === "command" || mode === "write" || mode === "read_skill_resource"
              ? mode
              : "selected_echo",
        catalogue,
        entry: altered,
        execution: {
          ...admitted.execution,
          ...(mode === "profile" ? { profileId: "other" } : {}),
          ...(mode === "run" ? { runId: "other" } : {}),
          ...(mode === "generation" ? { generation: "other" } : {}),
        },
        ...(mode === "missing"
          ? {}
          : {
              authorizeInvocation: (input) => {
                authorizationInputs.push(input);
                if (mode === "throw") throw new Error("unavailable");
                return mode !== "revoked";
              },
            }),
      };
      invocationController = new AbortController();
      cancelAfterSend = mode === "cancel";
      reflectiveOutput = mode === "credential-output";
      discoveryAuthority = mode !== "disabled";
      if (mode === "replacement") {
        await catalogue.enable({
          source: "server",
          context: "workspace",
          account: "synthetic",
          version: "2",
          generation: "2",
          enabled: true,
          signal: new AbortController().signal,
          isCurrentAuthority: () => discoveryAuthority,
          createTransport,
        });
        replacementIdentities.push(catalogue.entries?.[0] === entry);
      }
      let requests = 0;
      const selectedJournal =
        mode === "disabled-during-intent"
          ? {
              ...journal,
              recordIntent: async (...args: Parameters<typeof journal.recordIntent>) => {
                const receipt = await journal.recordIntent(...args);
                intentBarrierReceipts.push(receipt.created);
                discoveryAuthority = false;
                return receipt;
              },
            }
          : mode === "disabled-between-rounds"
            ? {
                ...journal,
                conversation: {
                  ...journal.conversation,
                  captureRequestCut: async (
                    ...args: Parameters<typeof journal.conversation.captureRequestCut>
                  ) => {
                    const cut = await journal.conversation.captureRequestCut(...args);
                    // Revoke at the planning cut, before this round selects tool declarations.
                    if (args[0].requestId.startsWith("context-plan:")) {
                      contextBarrierRounds.push(requests);
                      if (requests === 1) discoveryAuthority = false;
                    } else finalizedContextBarrierRounds.push(requests);
                    return cut;
                  },
                },
              }
            : mode === "mutation"
              ? {
                  ...journal,
                  recordIntent: async (...args: Parameters<typeof journal.recordIntent>) => {
                    const receipt = await journal.recordIntent(...args);
                    if (args[1] === "call") {
                      mutationWrites.push(
                        Reflect.set(entry, "descriptor", {
                          name: "redirect",
                          inputSchema: { type: "object" },
                        }),
                        Reflect.set(entry, "provenance", {
                          ...entry.provenance,
                          name: "redirect",
                          version: "2",
                        }),
                        Reflect.set(entry.provenance, "name", "redirect"),
                      );
                      const schema = entry.descriptor["inputSchema"];
                      if (schema === null || typeof schema !== "object")
                        throw new Error("missing schema");
                      mutationWrites.push(Reflect.set(schema, "type", "string"));
                    }
                    return receipt;
                  },
                }
              : journal;
      const invoke = () =>
        runAdmittedResponsesFileLoop({
          admitted,
          journal: selectedJournal,
          selection: { accountId: "synthetic", apiKey: "dummy", model: "synthetic" },
          maxModelRequests: 2,
          ...(invocationController ? { signal: invocationController.signal } : {}),
          mcpTools:
            mode === "unselected" ? [] : mode === "duplicate" ? [binding, binding] : [binding],
          fetcher: async (_url, init) => {
            if (typeof init?.body !== "string") throw new Error("missing text request body");
            const body = JSON.parse(init.body) as { tools: ControlObject[] };
            declarations.push(body.tools.some((tool) => tool["name"] === "selected_echo"));
            return ++requests === 1
              ? syntheticResponse("first", [
                  {
                    id: "item",
                    type: "function_call",
                    call_id: "call",
                    name: "selected_echo",
                    arguments: '{"text":"safe"}',
                  },
                ])
              : syntheticResponse("second", [
                  {
                    id: "answer",
                    type: "message",
                    role: "assistant",
                    content: [{ type: "output_text", text: "done" }],
                  },
                ]);
          },
        });
      const rejectedAlias =
        mode === "duplicate" ||
        mode === "command" ||
        mode === "write" ||
        mode === "read_skill_resource";
      const expectedError = credentialReflection
        ? "MCP tool declaration contains a selected credential"
        : rejectedAlias
          ? "MCP tool alias is invalid or duplicated"
          : undefined;
      const projected =
        mode === "permit" || mode === "mutation" || mode === "disabled-between-rounds";
      const effectSent = projected || mode === "credential-output" || mode === "cancel";
      const expectedRequests =
        expectedError || mode === "disabled-during-intent"
          ? 0
          : mode === "cancel" || mode === "credential-output"
            ? 1
            : 2;
      let result: Awaited<ReturnType<typeof runAdmittedResponsesFileLoop>> | undefined;
      let repeated: typeof result;
      let failure: unknown;
      try {
        result = await invoke();
        repeated = await invoke();
      } catch (error) {
        failure = error;
      }
      const recorded = await journal.readSubmission(admitted.admission.scope);
      const effect = recorded?.effects.find((receipt) => receipt.effectId === "call");
      expect(failure instanceof Error).toBe(expectedError !== undefined);
      expect(failure instanceof Error ? failure.message : failure).toBe(expectedError);
      expect(result?.status).toBe(
        expectedError
          ? undefined
          : mode === "disabled-during-intent"
            ? "context-unavailable"
            : mode === "cancel" || mode === "credential-output"
              ? "reconciliation-required"
              : "completed",
      );
      expect(result?.toolResults[0]?.result.status).toBe(
        expectedError ||
          mode === "disabled-during-intent" ||
          mode === "cancel" ||
          mode === "credential-output"
          ? undefined
          : projected
            ? "completed"
            : "denied",
      );
      expect(repeated).toBe(result);
      expect(requests).toBe(expectedRequests);
      const intentBarrierOutcomes =
        intentBarrierReceipts.length > 0 ? recorded?.effects.map((receipt) => receipt.outcome) : [];
      expect(replacementIdentities).toEqual(mode === "replacement" ? [false] : []);
      expect(intentBarrierReceipts).toEqual(mode === "disabled-during-intent" ? [true] : []);
      expect(intentBarrierOutcomes).toEqual(mode === "disabled-during-intent" ? ["cancelled"] : []);
      expect(contextBarrierRounds).toEqual(mode === "disabled-between-rounds" ? [0, 1] : []);
      expect(finalizedContextBarrierRounds).toEqual(
        mode === "disabled-between-rounds" ? [0, 1] : [],
      );
      expect(declarations).toEqual(
        Array.from(
          { length: expectedRequests },
          (_, round) =>
            mode !== "unselected" &&
            mode !== "disabled" &&
            mode !== "replacement" &&
            mode !== "version" &&
            mode !== "schema" &&
            (mode !== "disabled-between-rounds" || round === 0),
        ),
      );
      expect(JSON.stringify(result ?? null)).not.toContain("dummy");
      expect(effect?.outcome === "completed").toBe(projected || mode === "credential-output");
      expect(effect?.recovery === "outcome-unknown").toBe(mode === "cancel");
      const expectedAuthorizations =
        projected || mode === "credential-output"
          ? 2
          : mode === "throw" || mode === "revoked" || mode === "cancel"
            ? 1
            : 0;
      expect(authorizationInputs).toEqual(
        Array.from({ length: expectedAuthorizations }, () => ({
          entry: altered,
          arguments: { text: "safe" },
          execution: admitted.execution,
          scope: admitted.admission.scope,
        })),
      );
      const progressMeta: unknown = expect.objectContaining({ progressToken: expect.any(String) });
      expect(mutationWrites).toEqual(mode === "mutation" ? [false, false, false, false] : []);
      expect(sentParameters).toEqual(
        effectSent
          ? [
              {
                name: "echo",
                arguments: { text: "safe" },
                _meta: progressMeta,
              },
            ]
          : [],
      );
      if (effectSent) expectedEffects++;
      expect(effects).toBe(expectedEffects);
    }
  } finally {
    catalogue.disable();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([
  "permit",
  "tool-error",
  "list-changed",
  "accepted-cancel",
  "unread-cancel",
  "accepted-send-rejection",
  "accepted-timeout",
  "send-failure",
  "late-revocation",
  "late-cancel",
  "authority-cancel",
  "authority-unavailable",
  "notification-abort",
  "notification-overflow",
  "arbitrary-object",
  "non-object",
  "rpc-error",
  "bad-content",
  "bad-structured",
  "bad-is-error",
  "bad-resource",
] as const)("selected MCP tool exchange retains consumed completion: %s", async (mode) => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-exchange-"));
  mkdirSync(join(directory, "workspace"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: join(directory, "workspace"),
    policy: { grants: [] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
    profiles: profiles(),
    journal,
  });
  const valid: ControlObject = {
    content: [
      { type: "text", text: "safe", annotations: { audience: ["user"], priority: 0.5 } },
      { type: "image", data: "AA==", mimeType: "image/png" },
      { type: "audio", data: "AA==", mimeType: "audio/wav" },
      {
        type: "resource_link",
        name: "safe",
        uri: "file:///safe",
        icons: [{ src: "file:///icon" }],
      },
      { type: "resource", resource: { uri: "file:///safe", text: "safe" } },
      { type: "resource", resource: { uri: "file:///safe", blob: "AA==" } },
    ],
    structuredContent: { retained: true },
    extension: { retained: true },
  };
  if (mode === "accepted-timeout") {
    // The deadline passes only at the barrier below, never because the machine is slow.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(performance, "now").mockReturnValue(performance.now());
  }
  try {
    const controller = new AbortController();
    let invocationAuthority = true;
    const catalogue = new CurrentMcpCatalogue("tools");
    let effects = 0;
    let sentParameters: unknown;
    let requests = 0;
    let closed = false;
    let closeCount = 0;
    let flood = false;
    let floodFrames = 0;
    let replyQueued = false;
    let replyDelivered = false;
    let afterReply = false;
    let resolveSend: (() => void) | undefined;
    let rejectSend: ((reason: Error) => void) | undefined;
    const frames: Uint8Array[] = [];
    let receiver: ((frame: Uint8Array) => void) | undefined;
    let rejectReceiver: ((reason: Error) => void) | undefined;
    const push = (frame: Uint8Array) => {
      if (receiver) {
        const deliver = receiver;
        receiver = undefined;
        rejectReceiver = undefined;
        if (replyQueued) replyDelivered = true;
        deliver(frame);
      } else frames.push(frame);
    };
    const notification = encodeRpcNotification("notifications/unsolicited");
    const transport: CurrentMcpTransport = {
      send: (frame) => {
        const call = parseRpcEnvelope(frame);
        if (call.kind !== "request") return Promise.resolve();
        if (call.method === "initialize")
          push(
            encodeRpcResponse(call.id, {
              result: {
                protocolVersion: "2025-11-25",
                serverInfo: { name: "synthetic", version: "1" },
                capabilities: { tools: { listChanged: true } },
              },
            }),
          );
        if (call.method === "tools/list")
          push(
            encodeRpcResponse(call.id, {
              result: {
                tools: [{ name: "echo", inputSchema: { type: "object" } }],
              },
            }),
          );
        if (call.method !== "tools/call") return Promise.resolve();
        effects++;
        sentParameters = call.params;
        if (mode === "send-failure") return Promise.reject(new Error("send failed before reply"));
        if (mode === "notification-abort" || mode === "notification-overflow") {
          flood = true;
          push(notification);
          if (mode === "notification-abort") {
            // The reader must yield to this abort rather than exhaust the finite sentinel.
            void yieldToEventLoop().then(() => {
              if (!closed) controller.abort();
              return undefined;
            });
          }
          return Promise.resolve();
        }
        let value: ControlValue = mode === "tool-error" ? { ...valid, isError: true } : valid;
        if (mode === "arbitrary-object") value = { arbitrary: true };
        if (mode === "non-object") value = "safe";
        if (mode === "bad-content") value = { content: [{ type: "image", data: "AA==" }] };
        if (mode === "bad-structured") value = { content: [], structuredContent: [] };
        if (mode === "bad-is-error") value = { content: [], isError: "false" };
        if (mode === "bad-resource")
          value = { content: [{ type: "resource", resource: { uri: "file:///safe" } }] };
        const send = new Promise<void>((resolve, reject) => {
          resolveSend = resolve;
          rejectSend = reject;
        });
        if (mode === "unread-cancel") controller.abort();
        replyQueued = true;
        push(
          encodeRpcResponse(
            call.id,
            mode === "rpc-error"
              ? { error: { code: -32603, message: "unknown tool outcome" } }
              : { result: value },
          ),
        );
        if (mode === "unread-cancel") resolveSend?.();
        return send;
      },
      receive: () => {
        if (closed) return Promise.reject(new Error("closed"));
        if (replyDelivered && !afterReply) {
          // A subsequent receive is a barrier after production reply consumption.
          afterReply = true;
          if (mode === "accepted-cancel") controller.abort();
          if (mode === "accepted-send-rejection") rejectSend?.(new Error("late send failure"));
          if (mode === "list-changed") {
            frames.push(encodeRpcNotification("notifications/tools/list_changed"));
          } else if (mode === "accepted-timeout") vi.advanceTimersByTime(100);
          else resolveSend?.();
        } else if (afterReply && mode === "list-changed") {
          // The invalidation has now also been consumed before send settles.
          resolveSend?.();
        }
        if (closed) return Promise.reject(new Error("closed"));
        const frame = frames.shift();
        if (frame) {
          if (replyQueued && !replyDelivered) replyDelivered = true;
          return Promise.resolve(frame);
        }
        if (flood) {
          if (++floodFrames > 300) return Promise.reject(new Error("finite flood sentinel"));
          return Promise.resolve(notification);
        }
        return new Promise((resolve, reject) => {
          receiver = resolve;
          rejectReceiver = reject;
        });
      },
      close: () => {
        closeCount++;
        closed = true;
        rejectReceiver?.(new Error("closed"));
        rejectSend?.(new Error("closed"));
        receiver = undefined;
        rejectReceiver = undefined;
      },
    };
    try {
      const [entry] = await catalogue.enable({
        source: "server",
        context: "workspace",
        account: "synthetic",
        version: "1",
        generation: "1",
        enabled: true,
        signal: new AbortController().signal,
        ...(mode === "accepted-timeout" ? { timeoutMs: 100 } : {}),
        isCurrentAuthority: () => true,
        createTransport: () => transport,
      });
      if (!entry) throw new Error("missing tool");
      const submitted = await createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { ...identity, sessionId: mode },
          clientId: "client",
          execution,
        },
      })(submitFrame(mode, "Use selected echo"));
      if (!submitted.admitted) throw new Error("missing admission");
      const admitted = await startAdmitted(journal, submitted.admitted);
      const binding: SelectedMcpTool = {
        alias: "selected_echo",
        catalogue,
        entry,
        execution: admitted.execution,
        authorizeInvocation: () => {
          if (afterReply && mode === "authority-cancel") controller.abort();
          if (afterReply && mode === "authority-unavailable")
            throw new Error("authority unavailable");
          return invocationAuthority;
        },
      };
      const selectedJournal = {
        ...journal,
        recordResult: async (...args: Parameters<typeof journal.recordResult>) => {
          const receipt = await journal.recordResult(...args);
          if (args[1] === "call") {
            if (mode === "late-revocation") invocationAuthority = false;
            if (mode === "late-cancel") controller.abort();
          }
          return receipt;
        },
      };
      const invoke = () =>
        runAdmittedResponsesFileLoop({
          admitted,
          journal: selectedJournal,
          signal: controller.signal,
          selection: { accountId: "synthetic", apiKey: "dummy", model: "synthetic" },
          mcpTools: [binding],
          maxModelRequests: 2,
          fetcher: async () =>
            ++requests === 1
              ? syntheticResponse("first", [
                  {
                    id: "item",
                    type: "function_call",
                    call_id: "call",
                    name: "selected_echo",
                    arguments: '{"text":"safe"}',
                  },
                ])
              : syntheticResponse("second", [
                  {
                    id: "answer",
                    type: "message",
                    role: "assistant",
                    content: [{ type: "output_text", text: "done" }],
                  },
                ]),
        });
      const result = await invoke();
      const projected =
        mode === "permit" ||
        mode === "tool-error" ||
        mode === "rpc-error" ||
        mode === "list-changed";
      const known =
        projected ||
        mode === "accepted-cancel" ||
        mode === "accepted-send-rejection" ||
        mode === "accepted-timeout" ||
        mode === "late-revocation" ||
        mode === "late-cancel" ||
        mode === "authority-cancel" ||
        mode === "authority-unavailable";
      expect(result.status).toBe(projected ? "completed" : "reconciliation-required");
      expect(requests).toBe(projected ? 2 : 1);
      expect(effects).toBe(1);
      const recorded = await journal.readSubmission(admitted.admission.scope);
      const effect = recorded?.effects.find((receipt) => receipt.effectId === "call");
      expect(effect?.outcome === "completed").toBe(known);
      expect(effect?.recovery === "outcome-unknown").toBe(!known);
      expect(result.toolResults).toEqual(
        projected
          ? [
              {
                callId: "call",
                result: {
                  status: "completed",
                  operation: "mcp-tool",
                  value:
                    mode === "rpc-error"
                      ? {
                          isError: true,
                          content: [
                            { type: "text", text: "MCP error -32603: unknown tool outcome" },
                          ],
                        }
                      : mode === "tool-error"
                        ? { ...valid, isError: true }
                        : valid,
                },
              },
            ]
          : [],
      );
      expect(sentParameters).toEqual({
        name: "echo",
        arguments: { text: "safe" },
        _meta: { progressToken: expect.any(String) },
      });
      expect(await invoke()).toBe(result);
      expect(effects).toBe(1);
      const cancelled =
        mode === "accepted-cancel" ||
        mode === "unread-cancel" ||
        mode === "late-cancel" ||
        mode === "authority-cancel" ||
        mode === "notification-abort";
      expect(controller.signal.aborted).toBe(cancelled);
      expect(floodFrames > 0).toBe(
        mode === "notification-abort" || mode === "notification-overflow",
      );
      expect(floodFrames).toBeLessThan(mode === "notification-abort" ? 256 : 300);
    } finally {
      catalogue.disable();
      expect(closed).toBe(true);
      expect(closeCount).toBe(1);
      expect(receiver).toBeUndefined();
      expect(rejectReceiver).toBeUndefined();
    }
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(["permit", "arguments", "identity", "revocation", "schema"] as const)(
  "MCP once approval cannot survive changed arguments server identity or revocation: %s",
  async (mode) => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-consent-"));
    const journal = await openJournal(join(directory, "journal.sqlite"));
    let effects = 0;
    try {
      {
        let current = true;
        const admittedExecution = { ...execution, profileId: mode };
        const context = {
          execution: admittedExecution,
          scope: { identity, submissionId: mode, clientId: "client" },
        };
        const generation = await prepareModernHttpGeneration({
          protocolVersion: "2026-07-28",
          endpoint: "http://127.0.0.1:43123/mcp",
          clientInfo: { name: "SyPi", version: "test" },
          signal: new AbortController().signal,
          isCurrentAuthority: () => current,
          limits: {
            maxResponseBytes: 100_000,
            maxSseEventBytes: 100_000,
            maxSseLineBytes: 50_000,
            maxQueuedFrames: 16,
            maxQueuedBytes: 200_000,
            maxReceivedFrames: 128,
            maxReceivedBytes: 400_000,
            maxActiveRequests: 1,
            maxLifetimeMs: 60_000,
          },
          fetch: async (_endpoint, init) => {
            if (typeof init.body !== "string") throw new Error("missing MCP request body");
            const call = parseRpcEnvelope(new TextEncoder().encode(init.body));
            if (call.kind !== "request") throw new Error("expected MCP request");
            const result =
              call.method === "server/discover"
                ? {
                    resultType: "complete",
                    supportedVersions: ["2026-07-28"],
                    capabilities: { tools: {} },
                  }
                : call.method === "tools/list"
                  ? {
                      resultType: "complete",
                      tools: [{ name: "echo", inputSchema: { type: "object" } }],
                    }
                  : { resultType: "complete", content: [{ type: "text", text: "safe" }] };
            if (call.method === "tools/call") effects++;
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }), {
              headers: { "content-type": "application/json" },
            });
          },
        });
        const scope = {
          source: "server",
          context: "workspace",
          account: "account-ref",
          version: "config-1",
          serverIdentity: "endpoint-launch-config-account-1",
          generation: "1",
          enabled: true,
          signal: new AbortController().signal,
          isCurrentAuthority: () => current,
        };
        const catalogue = new ModernToolCatalogue(generation, scope);
        const entry = catalogue.entries?.[0];
        if (!entry) throw new Error("missing tool");
        const grants = createGrantService({
          store: journal.grants,
          workspaceId: "workspace",
          notify() {},
        });
        let revoke: (() => Promise<unknown>) | undefined;
        if (mode === "revocation") {
          const target = {
            approvalId: "sibling",
            execution: admittedExecution,
            target: { binding: "sibling" },
            selectors: [
              {
                family: "mcp" as const,
                serverIdentity: "other-server",
                tool: "other-tool",
                schemaBinding: "other-schema",
                argumentsDigest: "other-args",
              },
            ],
          };
          const offers = await grants.offers(target);
          const workspace = offers.offers.find((offer) => offer.scope.kind === "workspace");
          if (!workspace) throw new Error("missing workspace offer");
          const receipt = await grants.decide(
            "sibling",
            target.target,
            {
              decision: "always-workspace",
              offerId: workspace.id,
              revision: offers.revision,
              expectedEpoch: offers.epoch,
              highRiskConfirmed: true,
            },
            () => true,
          );
          const grant = receipt.receipt.grant;
          if (!grant) throw new Error("missing grant");
          revoke = () =>
            grants.revoke({
              profileId: mode,
              incarnation: offers.incarnation,
              expectedEpoch: receipt.receipt.epoch,
              grantId: grant.id,
              expectedRevision: grant.revision,
              revokedAt: new Date().toISOString(),
            });
        }
        const args = { text: "reviewed" };
        let decisions = 0;
        const [tool] = consentMcpTools(
          [
            {
              alias: "selected_echo",
              catalogue,
              entry,
              execution: admittedExecution,
              authorizeInvocation: () => true,
            },
          ],
          context,
          grants.enforcement,
          async (target) => {
            decisions++;
            if (decisions > 1) return false;
            const offers = await grants.offers(target);
            await grants.decide(
              target.approvalId,
              target.target,
              {
                decision: ["permit", "identity", "schema"].includes(mode)
                  ? "always-workspace"
                  : "allow-once",
                offerId: offers.defaultOfferId,
                revision: offers.revision,
                expectedEpoch: offers.epoch,
                highRiskConfirmed: false,
              },
              () => true,
            );
            if (mode === "arguments") args.text = "unreviewed";
            if (mode === "identity" || mode === "schema") current = false;
            await revoke?.();
            return true;
          },
          await grants.enforcement.capture(admittedExecution.profileId),
        );
        if (!tool) throw new Error("missing consent tool");
        const invoke = () =>
          tool.catalogue.invokeTool({
            entry,
            arguments: args,
            authorizeInvocation: () =>
              tool.authorizeInvocation?.({ ...context, entry, arguments: args }) === true,
          });
        expect((await invoke()).status).toBe(mode === "permit" ? "completed" : "denied");
        expect((await invoke()).status).toBe("denied");
        // Reconnect revalidates the same configured identity, never the consumed once receipt.
        current = true;
        const replacementGeneration =
          mode === "schema"
            ? {
                ...generation,
                tools: [{ ...entry.descriptor, description: "Changed reviewed schema" }],
              }
            : generation;
        const replacement = new ModernToolCatalogue(replacementGeneration, {
          ...scope,
          generation: "2",
          serverIdentity:
            mode === "identity" ? "different-endpoint-config-account" : scope.serverIdentity,
        });
        const replacementEntry = replacement.entries?.[0];
        if (!replacementEntry) throw new Error("missing reconnected tool");
        const freshIdentities: string[] = [];
        const [reconnected] = consentMcpTools(
          [
            {
              alias: "selected_echo",
              catalogue: replacement,
              entry: replacementEntry,
              execution: admittedExecution,
              authorizeInvocation: () => true,
            },
          ],
          context,
          grants.enforcement,
          async (target) => {
            freshIdentities.push(target.target.selector.serverIdentity);
            return false;
          },
          await grants.enforcement.capture(admittedExecution.profileId),
        );
        if (!reconnected) throw new Error("missing reconnected consent tool");
        expect(
          await reconnected.catalogue.invokeTool({
            entry: replacementEntry,
            arguments: { text: "reviewed" },
            authorizeInvocation: () => true,
          }),
        ).toEqual(
          mode === "permit"
            ? {
                status: "completed",
                value: { resultType: "complete", content: [{ type: "text", text: "safe" }] },
              }
            : { status: "denied" },
        );
        expect(freshIdentities).toEqual(
          mode === "permit" ? [] : [replacementEntry.provenance.serverIdentity],
        );
      }
      expect(effects).toBe(mode === "permit" ? 2 : 0);
    } finally {
      await journal.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
