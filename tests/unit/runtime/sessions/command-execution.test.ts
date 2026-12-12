import { createHash } from "node:crypto";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  createGrantService,
  commandConsentSelectors,
} from "../../../../packages/runtime/src/service/grants.ts";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  watch,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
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
import {
  projectRuntimeCommandResult,
  RuntimeCommandExecutionOwner,
  type RuntimeCommandApprovalPrompt,
  type RuntimeCommandPolicy,
} from "../../../../packages/runtime/src/sessions/command-execution.ts";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { runAdmittedResponsesFileLoop } from "../../../../packages/runtime/src/agent/file-turn-loop.ts";
import { runAdmittedMessagesFileLoop } from "../../../../packages/runtime/src/agent/messages-file-turn.ts";
import { runAdmittedGenerateContentFileLoop } from "../../../../packages/runtime/src/agent/generate-content-file-turn.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const node = realpathSync(process.execPath);
const commandFixture = fileURLToPath(
  new URL("../../../fixtures/command-process.mjs", import.meta.url),
);
const profileId = "profile-command-test";
const identity = {
  runtimeId: "runtime-command-test",
  historyId: "history-command-test",
  sessionId: "session-command-test",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};
const syntheticSecret = "synthetic-review-secret";

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Command test",
    revision: "saved:command-test",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([[profileId, { status: "available", definition }]]),
    schemas,
    builtin: {
      revision: "builtin:command-test",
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

function eventStream(events: readonly ControlObject[]): Response {
  const body = events
    .map((event) => {
      const type = event["type"];
      if (typeof type !== "string") throw new Error("synthetic provider event omitted its type");
      return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function responsesResponse(id: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [outputIndex, item] of output.entries()) {
    events.push({
      type: "response.output_item.added",
      response_id: id,
      output_index: outputIndex,
      item,
    });
    if (item["type"] === "function_call") {
      events.push({
        type: "response.function_call_arguments.done",
        response_id: id,
        output_index: outputIndex,
        item_id: item["id"],
        arguments: item["arguments"],
      });
    }
    events.push({
      type: "response.output_item.done",
      response_id: id,
      output_index: outputIndex,
      item,
    });
  }
  events.push({
    type: "response.completed",
    response_id: id,
    response: { id, status: "completed", output },
  });
  return eventStream(events);
}

function responsesCommand(call: CommandToolCall): ControlObject {
  const argumentsValue = {
    executable: call.executable,
    argv: call.argv,
    cwd: call.cwd,
    why: call.why,
  };
  return {
    id: `item-${call.callId}`,
    type: "function_call",
    call_id: call.callId,
    name: "command",
    arguments: JSON.stringify(argumentsValue),
  };
}

function messageToolUse(call: CommandToolCall): ControlObject {
  return {
    type: "tool_use",
    id: call.callId,
    name: "command",
    input: {
      executable: call.executable,
      argv: call.argv,
      cwd: call.cwd,
      why: call.why,
    },
  };
}

function messagesResponse(id: string, content: readonly ControlObject[]): Response {
  const hasToolUse = content.some((block) => block["type"] === "tool_use");
  const events: ControlObject[] = [
    {
      type: "message_start",
      message: {
        type: "message",
        id,
        model: "synthetic-messages-model",
        role: "assistant",
        content: [],
        usage: { input_tokens: 1 },
      },
    },
    ...content.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: block },
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: { stop_reason: hasToolUse ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return eventStream(events);
}

function generateContentResponse(parts: readonly ControlObject[]): Response {
  return new Response(
    `data: ${JSON.stringify({
      candidates: [{ index: 0, content: { role: "model", parts }, finishReason: "STOP" }],
    })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function generateContentCommand(call: CommandToolCall): ControlObject {
  return {
    functionCall: {
      id: call.callId,
      name: "command",
      args: {
        executable: call.executable,
        argv: call.argv,
        cwd: call.cwd,
        why: call.why,
      },
    },
  };
}

function messageItem(id: string, text: string): ControlObject {
  return {
    id,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }],
  };
}

function responseToolNames(
  provider: "responses" | "messages" | "generate-content",
  body: Record<string, unknown>,
): readonly string[] {
  const tools = body["tools"];
  if (!Array.isArray(tools)) return [];
  if (provider === "generate-content") {
    const group = tools[0];
    if (group === null || typeof group !== "object" || Array.isArray(group)) return [];
    const declarations = Reflect.get(group, "functionDeclarations");
    return Array.isArray(declarations)
      ? declarations.flatMap((tool) =>
          tool !== null &&
          typeof tool === "object" &&
          !Array.isArray(tool) &&
          typeof Reflect.get(tool, "name") === "string"
            ? [Reflect.get(tool, "name") as string]
            : [],
        )
      : [];
  }
  return tools.flatMap((tool) =>
    tool !== null &&
    typeof tool === "object" &&
    !Array.isArray(tool) &&
    typeof Reflect.get(tool, "name") === "string"
      ? [Reflect.get(tool, "name") as string]
      : [],
  );
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  const body = init?.body;
  if (typeof body !== "string") throw new Error("synthetic provider request omitted its body");
  const parsed: unknown = JSON.parse(body);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("synthetic provider request body was not an object");
  return parsed as Record<string, unknown>;
}

function argsFor(input: {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd?: string;
  readonly why: string;
}): CommandToolCall {
  return Object.freeze({
    kind: "command",
    callId: "unused-call-id",
    executable: input.executable,
    argv: Object.freeze([...input.argv]),
    cwd: input.cwd ?? ".",
    why: input.why,
  });
}

function commandOwner(input: {
  readonly workspace: string;
  readonly originals: string;
  readonly approval?: RuntimeCommandPolicy["approval"];
  readonly reviewBackends?: RuntimeCommandPolicy["reviewBackends"];
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
}): RuntimeCommandExecutionOwner {
  return new RuntimeCommandExecutionOwner({
    workspaceRoot: input.workspace,
    originalsDirectory: input.originals,
    policy: {
      grants: [{ id: "node-command", executable: node, directory: "." }],
      ...(input.approval === undefined ? {} : { approval: input.approval }),
      ...(input.reviewBackends === undefined ? {} : { reviewBackends: input.reviewBackends }),
      ...(input.maxStdoutBytes === undefined && input.maxStderrBytes === undefined
        ? {}
        : {
            limits: {
              ...(input.maxStdoutBytes === undefined
                ? {}
                : { maxStdoutBytes: input.maxStdoutBytes }),
              ...(input.maxStderrBytes === undefined
                ? {}
                : { maxStderrBytes: input.maxStderrBytes }),
            },
          }),
    },
  });
}

function privateToolOwner(): ManagedFileOwnerPort {
  return {
    requestEdit: async () => undefined,
    isRevoked: () => false,
    isRevokedNow: () => false,
  };
}

function fileRuntime(input: {
  readonly workspace: string;
  readonly profiles: ProfileDraftCatalog;
  readonly journal: OpenJournal;
}): RuntimeFileExecutionOwner {
  return new RuntimeFileExecutionOwner({
    workspaceRoot: input.workspace,
    policy: { grants: [] },
    owner: privateToolOwner(),
    profiles: input.profiles,
    journal: input.journal,
  });
}

function commandSettings(mode: "always-ask" | "auto-approve" | "approve-all") {
  return {
    mode,
    ...(mode === "auto-approve"
      ? {
          reviewer: {
            backend: "chat-judge" as const,
            providerReference: "openai-responses" as const,
            credentialReference: "separate-command-reviewer-reference",
            modelReference: "separate-command-reviewer-model",
          },
          criteria: { maximumRisk: "moderate" as const },
        }
      : {}),
  };
}

function submitted(
  response: Awaited<ReturnType<ReturnType<typeof createClientSubmitHandler>>>,
): NonNullable<typeof response.admitted> {
  if (!response.admitted) throw new Error("command test submission was not admitted");
  return response.admitted;
}

async function sendRpc(
  client: PrivateLocalConnection,
  method: string,
  params: ControlObject,
  id: string,
) {
  const response = parseRpcEnvelope(await client.sendFrame(encodeRpcRequest(method, id, params)));
  if (response.kind !== "response" || response.id !== id)
    throw new Error("private command RPC returned an unexpected frame");
  return response;
}

it("revoking an active command grant preserves partial receipts and prevents replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-revocation-"));
  const workspace = join(temporary, "workspace");
  const originals = join(temporary, "originals");
  let journal: OpenJournal | undefined;
  try {
    mkdirSync(workspace);
    const opened = await openJournal(join(temporary, "journal.sqlite"));
    journal = opened;
    const files = fileRuntime({ workspace, profiles: catalog(), journal: opened });
    const admission = async (sequenceId: string) => {
      const execution = {
        profileId,
        runId: `run-${sequenceId}`,
        generation: `generation-${sequenceId}`,
        configRevision: `revision-${sequenceId}`,
      };
      const submit = createClientSubmitHandler({
        runtime: files,
        trusted: {
          identity: { ...identity, sessionId: `session-${sequenceId}` },
          clientId: "command-test-client",
          execution,
        },
      });
      return startAdmitted(
        opened,
        submitted(
          await submit(
            encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
              sequenceId,
              payload: { text: "Run the requested command and report its output." },
              selectionRevision: issueClientSelectionToken({
                identity: { ...identity, sessionId: `session-${sequenceId}` },
                clientId: "command-test-client",
                execution,
              }),
            }),
          ),
        ),
      );
    };
    const owner = commandOwner({ workspace, originals });
    const controlAdmitted = await admission("revocation-permitted-control");
    const controlExecutor = owner.createTurnExecutor({
      admitted: controlAdmitted,
      journal: opened,
      approval: owner.approvalOptions({ mode: "approve-all" }),
      requestUserApproval: () => {
        throw new Error("Approve all must not request per-command approval");
      },
    });
    let controlRequests = 0;
    const controlCall = {
      ...argsFor({
        executable: node,
        argv: [commandFixture, "normal"],
        why: "Verify the command grant permits an ordinary command before revocation.",
      }),
      callId: "revocation-control-call",
    };
    const controlTurn = await runAdmittedResponsesFileLoop({
      admitted: controlAdmitted,
      selection: { accountId: "control-account", apiKey: "control-key", model: "control-model" },
      journal: opened,
      maxModelRequests: 2,
      commandExecutor: controlExecutor,
      fetcher: async () =>
        ++controlRequests === 1
          ? responsesResponse("revocation-control-tools", [responsesCommand(controlCall)])
          : responsesResponse("revocation-control-done", [messageItem("control-done", "done")]),
    });
    assert.equal(controlTurn.status, "completed");
    assert.equal(controlRequests, 2);
    const controlResult = controlTurn.toolResults[0]?.result;
    assert.equal(controlResult?.status, "completed");
    if (
      !controlResult ||
      controlResult.status !== "completed" ||
      controlResult.operation !== "command"
    )
      throw new Error("permitted control command did not complete");
    assert.equal(controlResult.exitCode, 0);
    assert.match(controlResult.stdout, /normal:/u);
    assert.equal(controlResult.stderr, "normal stderr\\u000a");
    assert.equal(controlResult.stderrTransformed, true);
    const controlReceipt = await opened.readSubmission(controlAdmitted.admission.scope);
    assert.equal(
      controlReceipt?.effects.find((effect) => effect.effectId === controlCall.callId)?.outcome,
      "completed",
    );

    const admitted = await admission("active-grant-revocation");
    const executor = owner.createTurnExecutor({
      admitted,
      journal: opened,
      approval: owner.approvalOptions({ mode: "approve-all" }),
      requestUserApproval: () => {
        throw new Error("Approve all must not request per-command approval");
      },
    });
    const marker = join(workspace, "active-command-started.txt");
    const pendingMarker = join(workspace, "active-command-started.pending");
    const call = {
      ...argsFor({
        executable: node,
        argv: [
          "-e",
          `process.stdout.write("partial stdout\\n", () => process.stderr.write("partial stderr\\n", () => { const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(pendingMarker)}, "started\\n", { flag: "wx" }); fs.renameSync(${JSON.stringify(pendingMarker)}, ${JSON.stringify(marker)}); })); setTimeout(() => process.exit(71), 15000);`,
        ],
        why: "Retain partial output when the trusted user revokes the active command grant.",
      }),
      callId: "active-revoked-call",
    };
    const controller = new AbortController();
    const watcher = watch(workspace, { persistent: false });
    const { promise: started, resolve: resolveStarted, reject: rejectStarted } = deferred<void>();
    watcher.on("change", (_event, filename) => {
      if ((filename === null || filename.toString() === basename(marker)) && existsSync(marker))
        resolveStarted();
    });
    watcher.on("error", rejectStarted);
    // fs.watch can drop events under heavy host load; the marker file is the authority.
    const markerPoll = setInterval(() => {
      if (existsSync(marker)) resolveStarted();
    }, 25);
    const turnPromise = runAdmittedResponsesFileLoop({
      admitted,
      selection: {
        accountId: "revocation-account",
        apiKey: "revocation-key",
        model: "revocation-model",
      },
      journal: opened,
      maxModelRequests: 2,
      commandExecutor: executor,
      signal: controller.signal,
      fetcher: async (_url, init) => {
        assert.ok(responseToolNames("responses", requestBody(init)).includes("command"));
        return responsesResponse("active-revocation-tools", [responsesCommand(call)]);
      },
    });
    // Real child-process readiness needs a platform-clock watchdog, not fake timers.
    const watchdog = deferred<never>();
    const timer = setTimeout(
      () => watchdog.reject(new Error("command did not reach revocation readiness")),
      10_000,
    );
    try {
      await Promise.race([
        started,
        turnPromise.then(() => {
          throw new Error("command finished before revocation readiness");
        }),
        watchdog.promise,
      ]);
      assert.equal(owner.revokeGrant("node-command"), true);
      const turn = await turnPromise;
      assert.equal(turn.status, "reconciliation-required");
      assert.equal(turn.toolResults.length, 1);
      const result = turn.toolResults[0]?.result;
      if (
        !result ||
        result.status !== "reconcile" ||
        !("operation" in result) ||
        result.operation !== "command" ||
        !result.partial
      )
        throw new Error("revoked command omitted its truthful partial outcome");
      assert.equal(result.reason, "outcome-unknown");
      assert.equal(result.partial.stdout, "partial stdout\\u000a");
      assert.equal(result.partial.stderr, "partial stderr\\u000a");
      assert.equal(result.partial.stdoutTransformed, true);
      assert.equal(result.partial.stderrTransformed, true);
      assert.equal(result.partial.stdoutTruncated, false);
      assert.equal(result.partial.stderrTruncated, false);
      assert.deepEqual(result.partial.cleanup, {
        status: "complete",
        scope: "posix-process-group-only",
        groupEmpty: true,
        stdioClosed: true,
        detachedDescendants: "not_certified",
        signalSent: "SIGTERM",
      });
      const receipt = await opened.readSubmission(admitted.admission.scope);
      assert.ok(receipt);
      const requestId = "__sypi_file_loop_provider_round_1__";
      assert.deepEqual(
        receipt.effects.map((effect) => effect.effectId),
        [requestId, call.callId],
      );
      const commandReceipt = receipt.effects.find((effect) => effect.effectId === call.callId);
      assert.ok(commandReceipt);
      assert.equal(commandReceipt.outcome, null);
      assert.equal(commandReceipt.recovery, "outcome-unknown");
      const cut = await opened.conversation.readRequestCut(
        {
          ...admitted.admission.scope,
          profileId: admitted.admission.profileId,
        },
        requestId,
      );
      assert.ok(cut);
      assert.equal(
        cut.records.some((record) => record.effectId === call.callId),
        false,
      );
      assert.deepEqual(await executor.execute({ call, requestId }), {
        status: "denied",
        reason: "revoked",
      });
      // A separately trusted synthetic grant still cannot replay the journal's unknown effect.
      const replayOwner = commandOwner({ workspace, originals });
      const replayExecutor = replayOwner.createTurnExecutor({
        admitted,
        journal: opened,
        approval: replayOwner.approvalOptions({ mode: "approve-all" }),
        requestUserApproval: () => {
          throw new Error("unknown effects must not be approved again");
        },
      });
      assert.deepEqual(await replayExecutor.execute({ call, requestId }), {
        status: "reconcile",
        operation: "command",
        reason: "outcome-unknown",
      });
      assert.deepEqual(
        await executor.execute({ call: { ...call, callId: "fresh-revoked-call" }, requestId }),
        {
          status: "denied",
          reason: "revoked",
        },
      );
      assert.equal(readFileSync(marker, "utf8"), "started\n");
      assert.deepEqual(
        (await opened.readSubmission(admitted.admission.scope))?.effects,
        receipt.effects,
      );
      assert.deepEqual(
        await opened.readSubmission(controlAdmitted.admission.scope),
        controlReceipt,
      );
    } finally {
      clearTimeout(timer);
      clearInterval(markerPoll);
      controller.abort();
      watcher.close();
      await Promise.allSettled([turnPromise]);
    }
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
}, 30_000);

it("admitted command modes bind decisions and execution", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-execution-"));
  const workspace = join(temporary, "workspace");
  const originalDirectory = join(temporary, "originals");
  const journalPath = join(temporary, "journal.sqlite");
  let journal: OpenJournal | undefined;
  let application: PrivateRuntimeApplication | undefined;
  const privateClients: PrivateLocalConnection[] = [];
  try {
    mkdirSync(workspace, { recursive: true });
    const serviceStateDirectory = join(temporary, "service-state");
    mkdirSync(serviceStateDirectory, { mode: 0o700 });
    const runningApplication = await startPrivateRuntimeApplication({
      stateDirectory: serviceStateDirectory,
      workspaceDirectory: workspace,
      commandPolicy: { grants: [{ id: "node-command", executable: node, directory: "." }] },
    });
    application = runningApplication;
    const connectPrincipal = async (credentialPath: string): Promise<PrivateLocalConnection> => {
      const connection = await connectPrivateLocalService({
        socketPath: runningApplication.socketPath,
        credentialPath,
      });
      privateClients.push(connection);
      return connection;
    };
    const userClient = await connectPrincipal(runningApplication.credentialPaths.user);
    const modelClient = await connectPrincipal(runningApplication.credentialPaths.model);
    const pluginClient = await connectPrincipal(runningApplication.credentialPaths.plugin);
    const trustedMode = await sendRpc(
      userClient,
      "client.command.approval.mode.set",
      { mode: "auto-approve" },
      "command-user-mode",
    );
    assert.equal(trustedMode.kind, "response");
    if (trustedMode.kind !== "response" || !("result" in trustedMode))
      throw new Error("trusted command mode selection was rejected");
    assert.deepEqual(JSON.parse(JSON.stringify(trustedMode.result)) as ControlObject, {
      settings: {
        mode: "auto-approve",
        grants: [
          {
            id: "node-command",
            executable: node,
            directory: ".",
            requireUserApproval: false,
            revoked: false,
          },
        ],
      },
    });
    for (const nonUser of [modelClient, pluginClient]) {
      for (const [method, params] of [
        ["client.command.approval.mode.set", { mode: "approve-all" }],
        ["client.command.grant.revoke", { grantId: "node-command" }],
        [
          "client.command.approval.decide",
          {
            target: {
              approvalId: "spoofed-approval",
              callId: "spoofed-call",
              execution: {
                profileId,
                runId: "spoofed-run",
                generation: "spoofed-generation",
                configRevision: "spoofed-revision",
              },
              binding: "spoofed-binding",
            },
            decision: "approve",
          },
        ],
      ] as const) {
        const rejected = await sendRpc(nonUser, method, params, `unauthorized-${method}`);
        assert.equal(rejected.kind, "response");
        if (rejected.kind !== "response" || !("error" in rejected))
          throw new Error("untrusted command RPC unexpectedly succeeded");
        assert.deepEqual(rejected.error, { code: -32001, message: "user principal required" });
      }
    }
    const opened = await openJournal(journalPath);
    journal = opened;
    const profiles = catalog();
    const files = fileRuntime({ workspace, profiles, journal: opened });
    const prompts: RuntimeCommandApprovalPrompt[] = [];
    const admission = async (sequenceId: string) => {
      const execution = {
        profileId,
        runId: `run-${sequenceId}`,
        generation: `generation-${sequenceId}`,
        configRevision: `revision-${sequenceId}`,
      };
      const submissionIdentity = { ...identity, sessionId: `session-${sequenceId}` };
      const submit = createClientSubmitHandler({
        runtime: files,
        trusted: { identity: submissionIdentity, clientId: "command-test-client", execution },
      });
      const response = await submit(
        encodeRpcRequest("client.session.submit", `rpc-${sequenceId}`, {
          sequenceId,
          payload: { text: "Run the requested command and report its output." },
          selectionRevision: issueClientSelectionToken({
            identity: submissionIdentity,
            clientId: "command-test-client",
            execution,
          }),
        }),
      );
      return startAdmitted(opened, submitted(response));
    };
    const executorFor = (
      admitted: NonNullable<Awaited<ReturnType<typeof admission>>>,
      owner: RuntimeCommandExecutionOwner,
      options: {
        readonly mode?: "always-ask" | "auto-approve" | "approve-all";
        readonly onApproval?: (prompt: RuntimeCommandApprovalPrompt) => unknown;
      },
    ) =>
      owner.createTurnExecutor({
        admitted,
        journal: opened,
        approval: owner.approvalOptions(
          options.mode === undefined ? undefined : { mode: options.mode },
        ),
        requestUserApproval: (prompt) => {
          prompts.push(prompt);
          return options.onApproval
            ? options.onApproval(prompt)
            : { status: "approved", binding: prompt.bindings.decision };
        },
      });
    const baseDirectory = {
      workspace,
      originals: originalDirectory,
    };
    const marker = join(workspace, "command-effect.txt");
    const defaultDeniedAdmission = await admission("command-no-grant");
    const defaultDeniedOwner = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: originalDirectory,
    });
    let defaultDeniedPrompts = 0;
    const defaultDeniedExecutor = defaultDeniedOwner.createTurnExecutor({
      admitted: defaultDeniedAdmission,
      journal: opened,
      approval: defaultDeniedOwner.approvalOptions({ mode: "approve-all" }),
      requestUserApproval: () => {
        defaultDeniedPrompts++;
        return { status: "approved", binding: "spoofed" };
      },
    });
    assert.deepEqual(
      await defaultDeniedExecutor.execute({
        call: {
          ...argsFor({
            executable: node,
            argv: ["-e", "require('node:fs').appendFileSync('command-effect.txt', 'default\\n')"],
            why: "No explicit command grant exists.",
          }),
          callId: "command-without-grant",
        },
        requestId: "command-no-grant-request",
      }),
      { status: "denied", reason: "policy" },
    );
    assert.equal(defaultDeniedPrompts, 0);
    assert.equal(existsSync(marker), false);
    assert.equal(
      (await opened.readSubmission(defaultDeniedAdmission.admission.scope))?.effects.length,
      0,
    );
    const responseScript = `require("node:fs").appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify("one\n")}); process.stdout.write(${JSON.stringify(`stdout-responses api-key=${syntheticSecret}\n`)}); process.stderr.write("stderr-responses\\n");`;
    const producerDirectory = join(workspace, "producer");
    mkdirSync(producerDirectory);
    const responseCalls = [
      argsFor({
        executable: node,
        argv: ["-e", responseScript],
        cwd: "producer",
        why: `Record one command result; api-key=${syntheticSecret}`,
      }),
      argsFor({
        executable: node,
        argv: [commandFixture, "normal"],
        cwd: "../outside",
        why: "This directory is outside the granted workspace.",
      }),
    ];
    const firstResponseCall = responseCalls[0];
    if (!firstResponseCall) throw new Error("Responses command call is unavailable");
    const responseOwner = commandOwner(baseDirectory);
    const responseAdmitted = await admission("responses-command");
    const responseExecutor = executorFor(responseAdmitted, responseOwner, {});
    let responseRequests = 0;
    const responseFetcher: typeof fetch = async (_url, init) => {
      responseRequests++;
      const body = requestBody(init);
      if (responseRequests === 1) {
        assert.ok(responseToolNames("responses", body).includes("command"));
        return responsesResponse(
          "responses-command-tools",
          responseCalls.map((call, index) =>
            responsesCommand({ ...call, callId: `responses-command-call-${index}` }),
          ),
        );
      }
      const input = body["input"];
      if (!Array.isArray(input)) throw new Error("Responses continuation omitted tool input");
      const toolOutput = input.find(
        (item) =>
          item !== null &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          Reflect.get(item, "type") === "function_call_output",
      );
      if (
        toolOutput === undefined ||
        toolOutput === null ||
        typeof toolOutput !== "object" ||
        Array.isArray(toolOutput) ||
        typeof Reflect.get(toolOutput, "output") !== "string"
      ) {
        throw new Error("Responses continuation omitted its command result");
      }
      const output = JSON.parse(Reflect.get(toolOutput, "output") as string) as Record<
        string,
        unknown
      >;
      assert.equal(output["operation"], "command");
      assert.equal(output["stdoutRedacted"], true);
      assert.equal(output["stdout"], `stdout-responses api-key=[redacted]\\u000a`);
      assert.equal(JSON.stringify(output).includes(syntheticSecret), false);
      return responsesResponse("responses-command-final", [messageItem("responses-final", "done")]);
    };
    const responseTurn = await runAdmittedResponsesFileLoop({
      admitted: responseAdmitted,
      selection: {
        accountId: "responses-coding-account",
        apiKey: "responses-coding-key",
        model: "responses-coding-model",
      },
      journal: opened,
      maxModelRequests: 2,
      fetcher: responseFetcher,
      commandExecutor: responseExecutor,
    });
    assert.equal(responseRequests, 2);
    assert.equal(responseTurn.status, "completed");
    assert.deepEqual(
      responseTurn.toolResults.map(({ result }) => result.status),
      ["completed", "denied"],
    );
    assert.equal(JSON.stringify(responseTurn.toolResults[0]).includes(syntheticSecret), false);
    const responseCommandResult = responseTurn.toolResults[0]?.result;
    if (
      !responseCommandResult ||
      responseCommandResult.status !== "completed" ||
      responseCommandResult.operation !== "command"
    )
      throw new Error("Responses command result did not complete");
    assert.match(responseCommandResult.stdout, /stdout-responses/u);
    assert.match(responseCommandResult.stderr, /stderr-responses/u);
    assert.equal(responseCommandResult.decision.mode, "always-ask");
    assert.match(responseCommandResult.stdout, /api-key=\[redacted\]/u);
    assert.equal(responseCommandResult.stdoutRedacted, true);
    assert.equal(responseCommandResult.stdoutTransformed, true);
    assert.equal(responseTurn.toolResults[1]?.result.status, "denied");
    assert.equal(readFileSync(marker, "utf8"), "one\n");
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0]?.mode, "always-ask");
    assert.equal(prompts[0]?.reason, "always-ask");
    assert.equal(JSON.stringify(prompts[0]).includes(syntheticSecret), false);
    const responseEffect = "responses-command-call-0";
    const responseProjection = projectRuntimeCommandResult({
      identity: responseAdmitted.admission.scope.identity,
      submissionId: "responses-command",
      call: { ...firstResponseCall, callId: responseEffect },
      execution: responseAdmitted.execution,
      result: responseCommandResult,
      workspaceRoot: workspace,
    });
    assert.equal(responseProjection.status, "completed");
    assert.equal(responseProjection.stdout?.redacted, true);
    assert.match(responseProjection.stdout?.text ?? "", /api-key=\[redacted\]/u);
    assert.equal(JSON.stringify(responseProjection).includes(syntheticSecret), false);
    const responseReceipt = await opened.readSubmission(responseAdmitted.admission.scope);
    assert.equal(
      responseReceipt?.effects.find((effect) => effect.effectId === responseEffect)?.outcome,
      "completed",
    );

    const completedEffect = responseReceipt?.effects.find(
      (effect) => effect.effectId === responseEffect,
    );
    assert.ok(completedEffect);
    const storedOriginal = await createOriginalStore({
      directory: originalDirectory,
      scope: responseAdmitted.admission.scope,
      journal: opened,
    }).read(completedEffect);
    rmSync(producerDirectory, { recursive: true });
    const retainedInput = { value: storedOriginal, effect: completedEffect, profileId };
    const retained = responseOwner.retainedOriginal(retainedInput);
    assert.ok(retained);
    assert.equal(retained.operation["kind"], "direct-command");
    assert.equal(retained.operation["callId"], responseEffect);
    assert.deepEqual(retained.operation["execution"], responseAdmitted.execution);
    assert.equal(retained.isCurrent(), true);
    assert.equal(
      responseOwner.retainedOriginal({ ...retainedInput, profileId: "foreign-profile" }),
      undefined,
    );
    assert.equal(defaultDeniedOwner.retainedOriginal(retainedInput), undefined);
    assert.equal(
      responseOwner.retainedOriginal({
        ...retainedInput,
        effect: { ...completedEffect, operationDigest: "mismatched" },
      }),
      undefined,
    );
    assert.equal(
      responseOwner.retainedOriginal({
        ...retainedInput,
        effect: { ...completedEffect, effectId: "foreign-effect" },
      }),
      undefined,
    );
    assert.equal(
      responseOwner.retainedOriginal({
        ...retainedInput,
        effect: { ...completedEffect, outcome: "cancelled" },
      }),
      undefined,
    );
    assert.ok(
      storedOriginal !== null &&
        typeof storedOriginal === "object" &&
        !Array.isArray(storedOriginal),
    );
    const retainedRecord = Object.fromEntries(Object.entries(storedOriginal));
    assert.equal(
      responseOwner.retainedOriginal({
        ...retainedInput,
        value: { ...retainedRecord, result: { status: "completed", operation: "command" } },
      }),
      undefined,
    );
    const revokedOriginalOwner = commandOwner(baseDirectory);
    const beforeRevocation = revokedOriginalOwner.retainedOriginal(retainedInput);
    assert.ok(beforeRevocation);
    assert.equal(revokedOriginalOwner.revokeGrant("node-command"), true);
    assert.equal(beforeRevocation.isCurrent(), false);
    assert.equal(revokedOriginalOwner.retainedOriginal(retainedInput), undefined);
    assert.equal(readFileSync(marker, "utf8"), "one\n");
    assert.equal(prompts.length, 1);

    const reviewerCalls: string[] = [];
    const reviewBackends: NonNullable<RuntimeCommandPolicy["reviewBackends"]> = {
      chat: async (_selection, request) => {
        reviewerCalls.push(request.state);
        assert.equal(request.state.includes(syntheticSecret), false);
        if (request.state.includes("auto-error")) throw new Error("fixture transport failure");
        if (request.state.includes("auto-malformed")) return "not JSON";
        const decision = request.state.includes("auto-deny") ? "deny" : "allow";
        return JSON.stringify({
          bindings: request.bindings,
          risk: "low",
          authorization: "within-scope",
          decision,
          rationale:
            decision === "allow"
              ? "Synthetic reviewer permits this exact command."
              : "Synthetic reviewer denies this command.",
        });
      },
    };
    const autoOwner = commandOwner({
      ...baseDirectory,
      approval: commandSettings("auto-approve"),
      reviewBackends,
    });
    const autoAdmitted = await admission("messages-command");
    const autoPrompts: RuntimeCommandApprovalPrompt[] = [];
    const autoExecutor = autoOwner.createTurnExecutor({
      admitted: autoAdmitted,
      journal: opened,
      approval: autoOwner.approvalOptions(commandSettings("auto-approve")),
      requestUserApproval: (prompt) => {
        autoPrompts.push(prompt);
        return {
          status: prompt.reason === "review-unavailable" ? "denied" : "approved",
          binding: prompt.bindings.decision,
        };
      },
    });
    const messagesCalls = [
      argsFor({
        executable: node,
        argv: [commandFixture, "normal"],
        why: `auto-allow api-key=${syntheticSecret}`,
      }),
      argsFor({ executable: node, argv: [commandFixture, "normal"], why: "auto-deny" }),
      argsFor({ executable: node, argv: [commandFixture, "normal"], why: "auto-malformed" }),
      argsFor({ executable: node, argv: [commandFixture, "normal"], why: "auto-error" }),
    ];
    let messagesRequests = 0;
    const messagesFetcher: typeof fetch = async (_url, init) => {
      messagesRequests++;
      const body = requestBody(init);
      if (messagesRequests === 1) {
        assert.ok(responseToolNames("messages", body).includes("command"));
        return messagesResponse(
          "messages-command-tools",
          messagesCalls.map((call) =>
            messageToolUse({ ...call, callId: `messages-command-${call.why}` }),
          ),
        );
      }
      return messagesResponse("messages-command-final", [{ type: "text", text: "done" }]);
    };
    const messagesTurn = await runAdmittedMessagesFileLoop({
      admitted: autoAdmitted,
      selection: {
        accountId: "messages-coding-account",
        apiKey: "messages-coding-key",
        model: "messages-coding-model",
      },
      journal: opened,
      maxModelRequests: 2,
      maxOutputTokens: 64,
      fetcher: messagesFetcher,
      commandExecutor: autoExecutor,
    });
    assert.equal(messagesRequests, 2);
    assert.equal(messagesTurn.status, "completed");
    assert.deepEqual(
      messagesTurn.toolResults.map(({ result }) => result.status),
      ["completed", "denied", "completed", "denied"],
    );
    const reviewedResult = messagesTurn.toolResults[0]?.result;
    if (
      !reviewedResult ||
      reviewedResult.status !== "completed" ||
      reviewedResult.operation !== "command"
    )
      throw new Error("Messages reviewed command result did not complete");
    assert.equal(reviewedResult.decision.mode, "auto-approve");
    assert.equal(reviewedResult.decision.reviewer?.model, "separate-command-reviewer-model");
    assert.equal(autoPrompts.length, 2);
    assert.deepEqual(
      autoPrompts.map(({ reason }) => reason),
      ["review-malformed", "review-unavailable"],
    );
    assert.equal(reviewerCalls.length, 4);
    assert.equal(
      reviewerCalls.every((state) => !state.includes(syntheticSecret)),
      true,
    );
    assert.equal(JSON.stringify(autoPrompts).includes(syntheticSecret), false);

    const dangerOwner = commandOwner({
      ...baseDirectory,
      approval: commandSettings("approve-all"),
      maxStdoutBytes: 8,
      maxStderrBytes: 9,
    });
    const dangerAdmitted = await admission("generate-command");
    let dangerApprovals = 0;
    const dangerExecutor = dangerOwner.createTurnExecutor({
      admitted: dangerAdmitted,
      journal: opened,
      approval: dangerOwner.approvalOptions(commandSettings("approve-all")),
      requestUserApproval: () => {
        dangerApprovals++;
        return { status: "denied", binding: "spoofed" };
      },
    });
    const generateCalls = [
      argsFor({
        executable: node,
        argv: [commandFixture, "flood"],
        why: "Bound separate output streams.",
      }),
      argsFor({
        executable: node,
        argv: [commandFixture, "normal"],
        cwd: "../outside",
        why: "Outside the granted workspace.",
      }),
    ];
    let generateRequests = 0;
    const generateFetcher: typeof fetch = async (_url, init) => {
      generateRequests++;
      const body = requestBody(init);
      if (generateRequests === 1) {
        assert.ok(responseToolNames("generate-content", body).includes("command"));
        return generateContentResponse(
          generateCalls.map((call) =>
            generateContentCommand({ ...call, callId: `generate-command-${call.why}` }),
          ),
        );
      }
      return generateContentResponse([{ text: "done" }]);
    };
    const generateTurn = await runAdmittedGenerateContentFileLoop({
      admitted: dangerAdmitted,
      selection: {
        accountId: "google-coding-account",
        apiKey: "google-coding-key",
        model: "google-coding-model",
      },
      journal: opened,
      maxModelRequests: 2,
      maxOutputTokens: 64,
      fetcher: generateFetcher,
      commandExecutor: dangerExecutor,
    });
    assert.equal(generateRequests, 2);
    assert.equal(generateTurn.status, "completed");
    assert.deepEqual(
      generateTurn.toolResults.map(({ result }) => result.status),
      ["completed", "denied"],
    );
    const floodResult = generateTurn.toolResults[0]?.result;
    assert.equal(floodResult?.status, "completed");
    if (!floodResult || floodResult.status !== "completed" || floodResult.operation !== "command")
      throw new Error("Approve all command did not complete");
    assert.match(floodResult.stdout, /^OOOO.*\[output truncated: \d+ bytes omitted\].*OOOO$/su);
    assert.match(floodResult.stderr, /^EEEEE.*\[output truncated: \d+ bytes omitted\].*EEEE$/su);
    assert.equal(floodResult.stdoutTruncated, true);
    assert.equal(floodResult.stderrTruncated, true);
    assert.deepEqual(floodResult.cleanup, {
      status: "complete",
      scope: "posix-process-group-only",
      groupEmpty: true,
      stdioClosed: true,
      detachedDescendants: "not_certified",
      signalSent: null,
    });
    assert.equal(floodResult.decision.mode, "approve-all");
    assert.equal(floodResult.decision.source, "mode");
    for (const binding of [
      floodResult.decision.binding,
      floodResult.decision.actionBinding,
      floodResult.decision.contextBinding,
      floodResult.decision.policyBinding,
    ]) {
      assert.equal(binding.length, 64);
    }
    assert.equal(dangerApprovals, 0);
    assert.equal(prompts[0]?.bindings.decision.length, 64);

    const activeStopAdmitted = await admission("live-command-stop");
    const activeStopOwner = commandOwner(baseDirectory);
    const activeStopExecutor = activeStopOwner.createTurnExecutor({
      admitted: activeStopAdmitted,
      journal: opened,
      approval: activeStopOwner.approvalOptions({ mode: "approve-all" }),
      requestUserApproval: () => {
        throw new Error("Approve all must not request per-command approval");
      },
    });
    const activeStopController = new AbortController();
    const activeStopMarker = join(workspace, "live-command-started.txt");
    const activeStopCall = argsFor({
      executable: node,
      argv: [
        "-e",
        `process.stdout.write("partial stdout\\n", () => process.stderr.write("partial stderr\\n", () => { require("node:fs").appendFileSync(${JSON.stringify(activeStopMarker)}, "started\\n"); })); setTimeout(() => process.exit(71), 15000); setInterval(() => {}, 1000);`,
      ],
      why: "Emit partial output before the user stops this command.",
    });
    const activeStopCallWithId = { ...activeStopCall, callId: "live-command-call" };
    const activeStopResponse: typeof fetch = async (_url, init) => {
      assert.ok(responseToolNames("responses", requestBody(init)).includes("command"));
      return responsesResponse("live-command-tools", [responsesCommand(activeStopCallWithId)]);
    };
    // The marker exists from the open, before its write; only the content proves the child got there.
    const activeStopMarkerWritten = () =>
      existsSync(activeStopMarker) && readFileSync(activeStopMarker, "utf8") === "started\n";
    const activeStopWatcher = watch(workspace, { persistent: false });
    let resolveActiveCommandStarted!: () => void;
    let rejectActiveCommandStart!: (error: Error) => void;
    const activeCommandStarted = new Promise<void>((resolve, reject) => {
      resolveActiveCommandStarted = resolve;
      rejectActiveCommandStart = reject;
    });
    activeStopWatcher.on("change", (_event, filename) => {
      if (
        (filename === null || filename.toString() === basename(activeStopMarker)) &&
        activeStopMarkerWritten()
      ) {
        resolveActiveCommandStarted();
      }
    });
    activeStopWatcher.on("error", rejectActiveCommandStart);
    const activeStopPoll = setInterval(() => {
      if (activeStopMarkerWritten()) resolveActiveCommandStarted();
    }, 25);
    const activeStopTurnPromise = runAdmittedResponsesFileLoop({
      admitted: activeStopAdmitted,
      selection: {
        accountId: "responses-stop-account",
        apiKey: "responses-stop-key",
        model: "responses-stop-model",
      },
      journal: opened,
      maxModelRequests: 2,
      fetcher: activeStopResponse,
      commandExecutor: activeStopExecutor,
      signal: activeStopController.signal,
    });
    let activeStopTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        activeCommandStarted,
        activeStopTurnPromise.then(() => {
          throw new Error("live command finished before its Stop target became ready");
        }),
        new Promise<never>((_resolve, reject) => {
          activeStopTimer = setTimeout(
            () => reject(new Error("live command did not reach its readiness receipt")),
            10_000,
          );
        }),
      ]);
      activeStopController.abort();
      const activeStopTurn = await activeStopTurnPromise;
      assert.equal(activeStopTurn.status, "reconciliation-required");
      const partial = activeStopTurn.toolResults[0]?.result;
      assert.equal(partial?.status, "reconcile");
      if (
        !partial ||
        partial.status !== "reconcile" ||
        !("operation" in partial) ||
        partial.operation !== "command" ||
        !partial.partial
      )
        throw new Error("stopped command omitted its truthful partial outcome");
      assert.match(partial.partial.stdout, /partial stdout/u);
      assert.match(partial.partial.stderr, /partial stderr/u);
      assert.equal(partial.partial.stdoutTruncated, false);
      assert.equal(partial.partial.stderrTruncated, false);
      assert.deepEqual(partial.partial.cleanup, {
        status: "complete",
        scope: "posix-process-group-only",
        groupEmpty: true,
        stdioClosed: true,
        detachedDescendants: "not_certified",
        signalSent: "SIGTERM",
      });
      const activeStopReceipt = await opened.readSubmission(activeStopAdmitted.admission.scope);
      const unresolvedEffect = activeStopReceipt?.effects.find(
        (effect) => effect.effectId === activeStopCallWithId.callId,
      );
      assert.equal(unresolvedEffect?.outcome, null);
      assert.equal(unresolvedEffect?.recovery, "outcome-unknown");
      const activeStopCut = await opened.conversation.readRequestCut(
        {
          ...activeStopAdmitted.admission.scope,
          profileId: activeStopAdmitted.admission.profileId,
        },
        "__sypi_file_loop_provider_round_1__",
      );
      assert.equal(
        activeStopCut?.records.some((record) => record.effectId === activeStopCallWithId.callId),
        false,
      );
      assert.deepEqual(
        await activeStopExecutor.execute({
          call: activeStopCallWithId,
          requestId: "__sypi_file_loop_provider_round_1__",
        }),
        { status: "reconcile", operation: "command", reason: "outcome-unknown" },
      );
      assert.equal(readFileSync(activeStopMarker, "utf8"), "started\n");
    } finally {
      if (activeStopTimer) clearTimeout(activeStopTimer);
      clearInterval(activeStopPoll);
      activeStopController.abort();
      activeStopWatcher.close();
      await Promise.allSettled([activeStopTurnPromise]);
    }

    const abortAdmitted = await admission("caller-abort-command");
    const abortOwner = commandOwner(baseDirectory);
    let signalApprovalStart!: () => void;
    let resolveApproval!: (value: unknown) => void;
    const approvalStarted = new Promise<void>((resolve) => {
      signalApprovalStart = resolve;
    });
    const approvalWait = new Promise<unknown>((resolve) => {
      resolveApproval = resolve;
    });
    const abortExecutor = abortOwner.createTurnExecutor({
      admitted: abortAdmitted,
      journal: opened,
      approval: abortOwner.approvalOptions(undefined),
      requestUserApproval: () => {
        signalApprovalStart();
        return approvalWait;
      },
    });
    const abortController = new AbortController();
    const abortCall = argsFor({
      executable: node,
      argv: [commandFixture, "normal"],
      why: "Abort before effect.",
    });
    const abortResult = abortExecutor.execute({
      call: { ...abortCall, callId: "caller-abort" },
      requestId: "caller-abort-request",
      signal: abortController.signal,
    });
    await approvalStarted;
    abortController.abort();
    resolveApproval({ status: "approved", binding: "late-user-approval" });
    // A stop at the approval boundary means the command never started: denied as stopped, no effect journaled.
    assert.deepEqual(await abortResult, { status: "denied", reason: "stopped" });
    const abortReceipt = await opened.readSubmission(abortAdmitted.admission.scope);
    assert.equal(abortReceipt?.effects.length, 0);

    const revokeAdmitted = await admission("explicit-revocation-command");
    const revokeOwner = commandOwner(baseDirectory);
    const revokeExecutor = revokeOwner.createTurnExecutor({
      admitted: revokeAdmitted,
      journal: opened,
      approval: revokeOwner.approvalOptions(undefined),
      requestUserApproval: (prompt) => {
        assert.equal(revokeOwner.revokeGrant(prompt.grantId), true);
        return { status: "approved", binding: prompt.bindings.decision };
      },
    });
    const revokeResult = await revokeExecutor.execute({
      call: { ...abortCall, callId: "revoked-before-effect" },
      requestId: "revoke-request",
    });
    assert.deepEqual(revokeResult, { status: "denied", reason: "policy" });
    const revokeReceipt = await opened.readSubmission(revokeAdmitted.admission.scope);
    assert.equal(revokeReceipt?.effects.length, 0);

    // The separate executor replay control still validates an executable action.
    mkdirSync(producerDirectory);
    await opened.close();
    journal = await openJournal(journalPath);
    const replayOwner = commandOwner(baseDirectory);
    const replayExecutor = replayOwner.createTurnExecutor({
      admitted: responseAdmitted,
      journal,
      approval: replayOwner.approvalOptions({ mode: "approve-all" }),
      requestUserApproval: () => {
        throw new Error("a completed command must not be reviewed or executed again");
      },
    });
    const replayResult = await replayExecutor.execute({
      call: { ...firstResponseCall, callId: responseEffect },
      requestId: "__sypi_file_loop_provider_round_1__",
    });
    assert.equal(replayResult.status, "completed");
    assert.equal(readFileSync(marker, "utf8"), "one\n");
    const replayReceipt = await journal.readSubmission(responseAdmitted.admission.scope);
    assert.equal(
      replayReceipt?.effects.filter((effect) => effect.effectId === responseEffect).length,
      1,
    );

    assert.ok(responseTurn.responses);
    assert.ok(messagesTurn.messages);
    assert.ok(generateTurn.responses);
  } finally {
    try {
      await journal?.close();
    } finally {
      await Promise.allSettled(privateClients.map((client) => client.close()));
      try {
        await application?.close();
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
  }
}, 30_000);

it("revocation fences queued command and changed argv beside an allowed exact command", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-consent-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const execution = { profileId, runId: "seed", generation: "g", configRevision: "config" };
  const argv = ["-e", "require('node:fs').appendFileSync('effect.txt','allowed\\n')"];
  const selector = commandConsentSelectors(
    { executable: node, argv, cwd: workspace, environment: {} },
    workspace,
  )[0];
  try {
    assert.ok(selector, "exact selector missing");
    await grantConsent(service, execution, { binding: "seed" }, selector);
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      profiles: catalog(),
      journal,
      grants: service.enforcement,
      policy: { grants: [] },
      owner: privateToolOwner(),
    });
    const admit = async (id: string) => {
      const result = await runtime.submit({
        scope: { identity, clientId: "client", submissionId: id },
        profileId,
        message: { text: "run exact command" },
      });
      if (result.status !== "admitted") throw new Error("command admission failed");
      return startAdmitted(journal, result);
    };
    const allowed = await admit("allowed");
    const queued = await admit("queued");
    const owner = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: join(temporary, "originals"),
    });
    let prompts = 0;
    const executor = owner.createTurnExecutor({
      admitted: allowed,
      journal,
      approval: { mode: "always-ask" },
      grants: service.enforcement,
      requestUserApproval: (request) => {
        prompts++;
        return { status: "denied", binding: request.bindings.decision };
      },
    });
    assert.equal(
      (
        await executor.execute({
          call: {
            ...argsFor({ executable: node, argv, why: "Exact permitted command" }),
            callId: "allowed",
          },
          requestId: "r1",
        })
      ).status,
      "completed",
    );
    assert.equal(prompts, 0);
    assert.equal(
      (
        await executor.execute({
          call: {
            ...argsFor({ executable: node, argv: [...argv, "changed"], why: "Changed argv" }),
            callId: "changed",
          },
          requestId: "r2",
        })
      ).status,
      "denied",
    );
    assert.equal(prompts, 1);
    const queuedExecutor = owner.createTurnExecutor({
      admitted: queued,
      journal,
      approval: { mode: "approve-all" },
      grants: service.enforcement,
      requestUserApproval: () => {
        throw new Error("revoked queued work cannot ask");
      },
    });
    const authority = await service.read(profileId);
    const grant = authority.grants[0];
    assert.ok(grant, "persistent command grant missing");
    const revoking = service.revoke({
      profileId,
      incarnation: authority.incarnation,
      expectedEpoch: authority.epoch,
      grantId: grant.id,
      expectedRevision: grant.revision,
      revokedAt: "2026-10-22",
    });
    assert.equal(
      (
        await queuedExecutor.execute({
          call: {
            ...argsFor({ executable: node, argv, why: "Queued exact command" }),
            callId: "queued",
          },
          requestId: "r3",
        })
      ).status,
      "denied",
    );
    await revoking;
    assert.equal(readFileSync(join(workspace, "effect.txt"), "utf8"), "allowed\n");
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("legacy configured grant requires explicit profile migration and stays revoked after restart", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-legacy-grant-"));
  const workspace = join(temporary, "workspace");
  const stateDirectory = join(temporary, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const options = {
    stateDirectory,
    workspaceDirectory: workspace,
    commandPolicy: { grants: [{ id: "legacy-node", executable: node, directory: "." }] },
  };
  let application: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication(options);
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    let peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    const profile = await peer.createProfile("Migration owner");
    assert.equal(profile.status, "created");
    if (profile.status !== "created") throw new Error("profile creation failed");
    const destination = profile.profile.id;
    const before = await peer.listProfileGrants(destination);
    assert.equal(before.grants.length, 0);
    assert.equal(before.legacySources[0]?.status, "configured");
    const selector = {
      family: "command" as const,
      executable: node,
      cwd: { kind: "exact" as const, path: "." },
      environmentDigest: createHash("sha256").update(JSON.stringify([])).digest("hex"),
      mode: "exact" as const,
      argv: ["--version"],
    };
    const migrated = await peer.migrateLegacyCommandGrant(
      before,
      "legacy-node",
      selector,
      { kind: "workspace", workspaceId: realpathSync(workspace) },
      false,
    );
    assert.equal(migrated.grants.length, 1);
    assert.equal(migrated.legacySources[0]?.status, "migrated");
    await peer.selectProfile(destination);
    await peer.setCommandApprovalMode("auto-approve");
    const active = migrated.grants[0];
    assert.ok(active, "migrated grant missing");
    const revoked = await peer.revokeProfileGrant(migrated, active);
    assert.equal(revoked.grants[0]?.status, "revoked");
    await connection.close();
    connection = undefined;
    await application.close();
    application = await startPrivateRuntimeApplication(options);
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    const reopened = await peer.listProfileGrants(destination);
    assert.equal(reopened.grants[0]?.status, "revoked");
    assert.equal(reopened.legacySources[0]?.status, "migrated");
    await peer.selectProfile(destination);
    assert.equal((await peer.getCommandState()).settings.mode, "auto-approve");
    assert.equal((await peer.getCommandState()).settings.grants[0]?.revoked, true);
  } finally {
    await connection?.close();
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
