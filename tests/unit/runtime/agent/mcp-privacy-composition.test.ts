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
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import type { SelectedMcpTool } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { CurrentMcpCatalogue } from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";
import type { CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import {
  appendAdmittedUserMessage,
  completeConversationSubmission,
} from "../../../../packages/runtime/src/context/request-conversation.ts";

// Every MCP call asks for progress under a fresh token.
const anyMeta: unknown = expect.any(Object);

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

function submitFrame(sequenceId: string, text: string, sessionId = identity.sessionId): Uint8Array {
  return encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
    sequenceId,
    payload: { text },
    selectionRevision: issueClientSelectionToken({
      identity: { ...identity, sessionId },
      clientId: "client-1",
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
const modes = [
  "permit",
  "mismatch",
  "revoked",
  "late-revoked",
  "late-cancelled",
  "cancelled",
  "unknown",
  "declaration-literal",
  "declaration-escaped",
  "input-literal",
  "input-escaped",
  "result-literal",
  "result-escaped",
  "context-literal",
  "context-escaped",
  "declaration-nested",
  "declaration-key",
  "result-nested",
  "result-key",
  "permit-nested",
  "permit-key",
] as const;

type Mode = (typeof modes)[number];
interface PrivacyFixture {
  readonly invoke: () => ReturnType<typeof runAdmittedResponsesFileLoop>;
  readonly requests: number;
  readonly effects: number;
  readonly sent: readonly unknown[];
  readonly bodies: readonly ControlObject[];
  readonly progress: readonly string[];
  readonly apiKey: string;
  readonly reflection: string;
  readonly journal: Awaited<ReturnType<typeof openJournal>>;
  readonly admitted: Parameters<typeof runAdmittedResponsesFileLoop>[0]["admitted"];
  readonly restoreSelection: () => void;
}

async function withMcpPrivacyCase(
  mode: Mode,
  assertOutcome: (fixture: PrivacyFixture) => void | Promise<void>,
): Promise<void> {
  const apiKey = 'synthetic-"selected\\credential';
  const reflection =
    mode.endsWith("-escaped") || mode.endsWith("-nested") || mode.endsWith("-key")
      ? JSON.stringify(apiKey).slice(1, -1)
      : apiKey;
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-privacy-"));
  mkdirSync(join(directory, "workspace"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  const catalogue = new CurrentMcpCatalogue("tools");
  const controller = new AbortController();
  const frames: Uint8Array[] = [];
  let receiver: ((frame: Uint8Array) => void) | undefined;
  let rejectReceiver: ((reason: Error) => void) | undefined;
  let effects = 0;
  let requests = 0;
  let authorized = mode !== "revoked";
  let closed = false;
  const sent: unknown[] = [];
  const bodies: ControlObject[] = [];
  const push = (frame: Uint8Array) => {
    if (receiver) {
      const deliver = receiver;
      receiver = undefined;
      rejectReceiver = undefined;
      deliver(frame);
    } else frames.push(frame);
  };
  const transport: CurrentMcpTransport = {
    send: async (frame) => {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") return;
      if (call.method === "initialize") {
        push(
          encodeRpcResponse(call.id, {
            result: {
              protocolVersion: "2025-11-25",
              serverInfo: { name: "synthetic", version: "1" },
              capabilities: { tools: {} },
            },
          }),
        );
      } else if (call.method === "tools/list") {
        push(
          encodeRpcResponse(call.id, {
            result: {
              tools: [
                {
                  name: "echo",
                  description:
                    mode === "declaration-literal" || mode === "declaration-escaped"
                      ? reflection
                      : "Echo approved input",
                  ...(mode === "declaration-nested"
                    ? { _meta: { nested: [{ text: reflection }] } }
                    : mode === "declaration-key"
                      ? { _meta: { nested: [{ [reflection]: "safe" }] } }
                      : {}),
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
      } else if (call.method === "tools/call") {
        effects++;
        sent.push(call.params);
        push(
          encodeRpcResponse(
            // A reply to some other request leaves this call's outcome unknown.
            mode === "unknown" ? "foreign" : call.id,
            mode === "unknown"
              ? { error: { code: -32603, message: "Unknown effect outcome" } }
              : {
                  result: {
                    content: [
                      {
                        type: "text",
                        text:
                          mode === "result-literal" || mode === "result-escaped"
                            ? reflection
                            : "safe",
                      },
                    ],
                    ...(mode === "result-nested" || mode === "permit-nested"
                      ? {
                          structuredContent: {
                            nested: [
                              { text: mode === "result-nested" ? reflection : "safe nested" },
                            ],
                          },
                        }
                      : mode === "result-key" || mode === "permit-key"
                        ? {
                            structuredContent: {
                              nested: [
                                {
                                  [mode === "result-key" ? reflection : "safe-key"]: "safe nested",
                                },
                              ],
                            },
                          }
                        : {}),
                  },
                },
          ),
        );
      }
    },
    receive: () => {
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
  try {
    const [entry] = await catalogue.enable({
      source: "server",
      context: "workspace",
      account: "synthetic",
      version: "1",
      generation: "1",
      enabled: true,
      signal: new AbortController().signal,
      isCurrentAuthority: () => true,
      createTransport: () => transport,
    });
    if (!entry) throw new Error("missing synthetic tool");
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
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "client", execution },
    });
    if (mode.startsWith("context-")) {
      const previous = await submit(submitFrame(`${mode}-history`, reflection));
      if (!previous.admitted) throw new Error("missing history admission");
      await appendAdmittedUserMessage(journal, previous.admitted);
      await completeConversationSubmission(journal, previous.admitted);
    }
    const submitted = await submit(submitFrame(mode, "Use selected echo"));
    if (!submitted.admitted) throw new Error("missing admission");
    const admitted = submitted.admitted;
    const binding: SelectedMcpTool = {
      alias: "selected_echo",
      catalogue,
      entry,
      execution: {
        ...admitted.execution,
        ...(mode === "mismatch" ? { configRevision: "other-revision" } : {}),
      },
      authorizeInvocation: () => authorized,
    };
    const selectedJournal =
      mode === "late-revoked" || mode === "late-cancelled"
        ? {
            ...journal,
            recordResult: async (...args: Parameters<typeof journal.recordResult>) => {
              const receipt = await journal.recordResult(...args);
              if (args[1] === "call") {
                if (mode === "late-revoked") authorized = false;
                else controller.abort();
              }
              return receipt;
            },
          }
        : journal;
    const selection = { accountId: "synthetic", apiKey, model: "synthetic" };
    const progress: string[] = [];
    const fetcher: typeof fetch = async (_url, init) => {
      requests++;
      if (typeof init?.body !== "string") throw new Error("missing request body");
      const body = JSON.parse(init.body) as ControlObject;
      bodies.push(body);
      expect(body["tools"]).toContainEqual({
        type: "function",
        name: "selected_echo",
        description: "Echo approved input",
        parameters: entry.descriptor["inputSchema"],
      });
      if (requests === 1) {
        // Later edits must not change the credential captured for this admitted turn.
        selection.apiKey = "different-future-key";
        if (mode === "cancelled") controller.abort();
        return syntheticResponse("first", [
          {
            id: "item",
            type: "function_call",
            call_id: "call",
            name: "selected_echo",
            arguments: JSON.stringify({ text: mode.startsWith("input-") ? reflection : "safe" }),
          },
        ]);
      }
      return syntheticResponse("second", [
        {
          id: "answer",
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "done" }],
        },
      ]);
    };
    await startAdmitted(selectedJournal, admitted);
    const invoke = () =>
      runAdmittedResponsesFileLoop({
        admitted,
        journal: selectedJournal,
        selection,
        fetcher,
        signal: controller.signal,
        onProgress: (text) => progress.push(text),
        mcpTools: [binding],
        maxModelRequests: 2,
      });
    await assertOutcome({
      invoke,
      get requests() {
        return requests;
      },
      get effects() {
        return effects;
      },
      sent,
      bodies,
      progress,
      apiKey,
      reflection,
      journal,
      admitted,
      restoreSelection: () => {
        selection.apiKey = apiKey;
      },
    });
  } finally {
    catalogue.disable();
    expect(closed).toBe(true);
    expect(receiver).toBeUndefined();
    expect(rejectReceiver).toBeUndefined();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function assertSavedPrivacy(fixture: PrivacyFixture): Promise<void> {
  const { journal, admitted, apiKey, reflection } = fixture;
  const cut = await journal.conversation.readRequestCut(
    { ...admitted.admission.scope, profileId: execution.profileId },
    `__sypi_file_loop_provider_round_${fixture.requests === 2 ? 2 : 1}__`,
  );
  if (!cut) throw new Error("missing persisted privacy request cut");
  expect(JSON.stringify(cut.records)).not.toContain(JSON.stringify(apiKey).slice(1, -1));
  expect(JSON.stringify(cut.records)).not.toContain(JSON.stringify(reflection).slice(1, -1));
  expect(
    cut.records.some((record) => record.kind === "tool-result" && record.effectId === "call"),
  ).toBe(fixture.requests === 2);
}

async function assertSavedUserPrivacy(fixture: PrivacyFixture): Promise<void> {
  const { journal, admitted, apiKey, reflection } = fixture;
  const cut = await journal.conversation.readRequestCut(
    { ...admitted.admission.scope, profileId: execution.profileId },
    "__sypi_file_loop_provider_round_1__",
  );
  if (!cut) throw new Error("missing persisted input request cut");
  expect(JSON.stringify(cut.records)).not.toContain(JSON.stringify(apiKey).slice(1, -1));
  expect(JSON.stringify(cut.records)).not.toContain(JSON.stringify(reflection).slice(1, -1));
  expect(cut.records).toMatchObject([
    {
      ...admitted.admission.scope,
      kind: "user-message",
      content: { text: "Use selected echo" },
    },
  ]);
}

async function assertUnknownRecovery(
  effect: { readonly recovery?: unknown; readonly resultSequence?: unknown } | undefined,
  fixture: PrivacyFixture,
): Promise<void> {
  expect(effect?.recovery).toBe("outcome-unknown");
  expect(effect?.resultSequence).toBeNull();
  await expect(
    fixture.journal.conversation.captureRequestCut({
      ...fixture.admitted.admission.scope,
      profileId: execution.profileId,
      requestId: "inspect-unknown",
      providerId: "openai-responses",
      accountBindingId: "synthetic",
    }),
    // The turn was closed with the outcome unknown: it can never start another provider request.
  ).rejects.toThrow("completed conversation submissions cannot start another request");
}

async function assertRuntimeOutcome(
  mode: Mode,
  fixture: PrivacyFixture,
  assertHistory?: (fixture: PrivacyFixture) => Promise<void>,
  assertRecovery?: (
    effect: { readonly recovery?: unknown; readonly resultSequence?: unknown } | undefined,
    fixture: PrivacyFixture,
  ) => void | Promise<void>,
): Promise<void> {
  const { invoke, apiKey, reflection, sent, progress, bodies, journal, admitted } = fixture;
  const turn = await invoke();
  const denied = mode === "mismatch" || mode === "revoked";
  const permitted = mode.startsWith("permit");
  const projectable = permitted || denied;
  // A user stop closes a safely settled conversation; here it lands before any MCP call is admitted.
  expect(turn.status).toBe(
    mode.startsWith("context-")
      ? "context-unavailable"
      : projectable
        ? "completed"
        : mode === "cancelled"
          ? "stopped"
          : "reconciliation-required",
  );
  expect(fixture.requests).toBe(mode.startsWith("context-") ? 0 : projectable ? 2 : 1);
  const effectSent =
    permitted ||
    mode === "late-revoked" ||
    mode === "late-cancelled" ||
    mode === "unknown" ||
    mode.startsWith("result-");
  expect(fixture.effects).toBe(effectSent ? 1 : 0);
  expect(sent).toEqual(
    effectSent ? [{ name: "echo", arguments: { text: "safe" }, _meta: anyMeta }] : [],
  );
  expect(turn.toolResults).toEqual(
    permitted
      ? [
          {
            callId: "call",
            result: {
              status: "completed",
              operation: "mcp-tool",
              value: {
                content: [{ type: "text", text: "safe" }],
                ...(mode === "permit-nested"
                  ? { structuredContent: { nested: [{ text: "safe nested" }] } }
                  : mode === "permit-key"
                    ? { structuredContent: { nested: [{ "safe-key": "safe nested" }] } }
                    : {}),
              },
            },
          },
        ]
      : denied
        ? [{ callId: "call", result: { status: "denied", reason: "policy" } }]
        : [],
  );
  const recorded = await journal.readSubmission(admitted.admission.scope);
  const effect = recorded?.effects.find((receipt) => receipt.effectId === "call");
  expect(effect?.outcome).toBe(
    mode === "revoked"
      ? "cancelled"
      : mode === "unknown"
        ? null
        : effectSent
          ? "completed"
          : undefined,
  );
  await assertRecovery?.(effect, fixture);
  expect(JSON.stringify(turn)).not.toContain(apiKey);
  expect(JSON.stringify(turn)).not.toContain(JSON.stringify(apiKey).slice(1, -1));
  expect(JSON.stringify(turn)).not.toContain(JSON.stringify(reflection).slice(1, -1));
  expect(JSON.stringify(progress)).not.toContain(JSON.stringify(apiKey).slice(1, -1));
  expect(JSON.stringify(bodies)).not.toContain(JSON.stringify(apiKey).slice(1, -1));
  await assertHistory?.(fixture);
  fixture.restoreSelection();
  expect(await invoke()).toBe(turn);
  expect(fixture.effects).toBe(effectSent ? 1 : 0);
  expect(fixture.requests).toBe(mode.startsWith("context-") ? 0 : projectable ? 2 : 1);
}

it.each([
  "declaration-literal",
  "declaration-escaped",
  "declaration-nested",
  "declaration-key",
] as const)("Responses MCP privacy composition: %s", async (mode) => {
  await withMcpPrivacyCase(mode, (fixture) => {
    expect(fixture.invoke).toThrow("MCP tool declaration contains a selected credential");
    expect(fixture.requests).toBe(0);
    expect(fixture.effects).toBe(0);
  });
});

it.each(["input-literal", "input-escaped"] as const)(
  "Responses MCP privacy composition: %s",
  async (mode) => {
    await withMcpPrivacyCase(mode, (fixture) =>
      assertRuntimeOutcome(mode, fixture, assertSavedUserPrivacy),
    );
  },
);

it.each(["context-literal", "context-escaped"] as const)(
  "Responses MCP privacy composition: %s",
  async (mode) => {
    await withMcpPrivacyCase(mode, async (fixture) => {
      await assertRuntimeOutcome(mode, fixture);
      expect(fixture.requests).toBe(0);
    });
  },
);

it("Responses MCP privacy composition: unknown", async () => {
  await withMcpPrivacyCase("unknown", (fixture) =>
    assertRuntimeOutcome("unknown", fixture, assertSavedPrivacy, assertUnknownRecovery),
  );
});

it.each([
  "permit",
  "mismatch",
  "revoked",
  "late-revoked",
  "late-cancelled",
  "cancelled",
  "result-literal",
  "result-escaped",
  "result-nested",
  "result-key",
  "permit-nested",
  "permit-key",
] as const)("Responses MCP privacy composition: %s", async (mode) => {
  await withMcpPrivacyCase(mode, (fixture) =>
    assertRuntimeOutcome(mode, fixture, assertSavedPrivacy),
  );
});
