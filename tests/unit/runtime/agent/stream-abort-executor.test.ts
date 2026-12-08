import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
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
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import { configureLoopGuard } from "../../../../packages/runtime/src/agent/loop-guard.ts";
import { bindRequestTransforms } from "../../../../packages/runtime/src/plugins/request-transforms.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";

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

function submitFrame(
  sequenceId: string,
  text: string,
  sessionId = identity.sessionId,
  clientId = "client-1",
): Uint8Array {
  return encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
    sequenceId,
    payload: { text },
    selectionRevision: issueClientSelectionToken({
      identity: { ...identity, sessionId },
      clientId,
      execution,
    }),
  });
}

function functionCall(itemId: string, callId: string, name: string, args: string): ControlObject {
  return { id: itemId, type: "function_call", call_id: callId, name, arguments: args };
}

function messageItem(itemId: string, text: string): ControlObject {
  return {
    id: itemId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
}

function syntheticResponse(responseId: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [outputIndex, item] of output.entries()) {
    events.push({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: outputIndex,
      item: item["type"] === "message" ? { ...item, content: [] } : item,
    });
    if (item["type"] === "message") {
      const part = (item["content"] as ControlObject[])[0] as ControlObject;
      events.push({
        type: "response.output_text.delta",
        response_id: responseId,
        output_index: outputIndex,
        content_index: 0,
        item_id: item["id"],
        delta: part["text"],
      });
    }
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

afterEach(() => configureLoopGuard({ streamAbortRetries: 1 }));

/** Runs one real-journal turn whose first reply `first` says; a rule objects to "FORBIDDEN". */
async function run(first: string, retries: number) {
  configureLoopGuard({ streamAbortRetries: retries });
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-stream-abort-"));
  const workspace = join(temporary, "workspace");
  try {
    mkdirSync(join(workspace, "allowed"), { recursive: true });
    writeFileSync(join(workspace, "allowed", "notes.txt"), "before\n");
    const journal = await openJournal(join(temporary, "journal.sqlite"));
    try {
      const runtime = new RuntimeFileExecutionOwner({
        workspaceRoot: workspace,
        policy: { grants: [{ id: "g", directory: "allowed", operations: ["read"] }] },
        owner: {
          requestEdit: async () => ({ approvalId: "a" }),
          isRevoked: () => false,
          isRevokedNow: () => false,
        },
        profiles: profiles(),
        journal,
      });
      const submit = createClientSubmitHandler({
        runtime,
        trusted: { identity, clientId: "client-1", execution },
      });
      const sent = await submit(submitFrame("sub-1", "go"));
      const envelope = parseRpcEnvelope(sent.response as Uint8Array);
      expect(envelope.kind).toBe("response");
      if (!sent.admitted) throw new Error("not admitted");
      const admitted = Object.create(sent.admitted, {
        customization: {
          value: {
            bindings: [
              { registrationId: "rules", revision: "r", key: { origin: "o", packageId: "rules" } },
            ],
          },
        },
      });
      const dispatcher = {
        generations: { current: () => ({ graph: { packages: [] } }) },
        customizationDescriptor: () => ({ kind: "controller", phase: "stream.watch" }),
        invokeCustomization: async (_r: unknown, input: Record<string, unknown>) => ({
          status: "completed",
          output: String(input["text"]).includes("FORBIDDEN")
            ? { decision: "abort", reason: "no forbidden words", instruction: "Do not write that." }
            : { decision: "allow" },
        }),
      } as unknown as PluginCommandDispatcher;
      bindRequestTransforms(admitted, dispatcher);

      const replies = [
        [
          messageItem("m1", first),
          functionCall("i1", "call-1", "read", '{"path":"allowed/notes.txt"}'),
        ],
        [messageItem("m2", "All done.")],
      ];
      let requests = 0;
      const bodies: string[] = [];
      const fetcher: typeof fetch = async (_url, init) => {
        bodies.push(init?.body as string);
        return syntheticResponse(`response-${requests}`, replies[requests++] ?? replies[1] ?? []);
      };
      const turn = await runAdmittedResponsesFileLoop({
        admitted: await startAdmitted(journal, admitted),
        selection: { accountId: "acct", apiKey: "synthetic-key", model: "synthetic-model" },
        journal,
        maxModelRequests: 4,
        fetcher,
      });
      return { turn, requests, bodies };
    } finally {
      await journal.close();
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

it("retries a completed round that a rule rejects once the stream has ended", async () => {
  const { turn, requests, bodies } = await run("FORBIDDEN text", 1);
  expect(requests).toBe(2);
  expect(turn).toMatchObject({ status: "completed", text: "All done." });
  expect(bodies[1]).toContain("Do not write that.");
  expect(turn).toMatchObject({ toolResults: [] });
});

it("ends the turn with the stop notice, without throwing, when no retries are left", async () => {
  const { turn, requests } = await run("FORBIDDEN text", 0);
  expect(requests).toBe(1);
  expect(turn.status).toBe("context-unavailable");
});

it("runs the tools of a completed round that no rule rejects", async () => {
  const { turn, requests } = await run("fine text", 1);
  expect(requests).toBe(2);
  expect(turn).toMatchObject({ status: "completed", text: "All done." });
  expect(turn).toMatchObject({ toolResults: [{ callId: "call-1" }] });
});
