import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const CASE_NAME = "unselected provider failures leave startup and selected work available";
const REPLY = "The selected provider completed its fixture request.";
const ROOT = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const DIST = join(ROOT, "dist");
const PROVIDER_DIRECTORY = join(DIST, "packages/runtime/src/providers");
const noop = () => {};

function compiled(relativePath) {
  return pathToFileURL(join(DIST, relativePath)).href;
}

// Chat Completions option capture and request encoding are shared with request-context, which
// loads before any transport is selected.
const SHARED_OPTION_MODULES = new Set([
  "chat-completions-request.js",
  "chat-completions-options.js",
  "chat-completions-models.js",
  "chat-completions-body.js",
]);

function transportFamily(url) {
  if (!url.startsWith("file:")) return undefined;
  const path = fileURLToPath(url);
  const relativePath = relative(PROVIDER_DIRECTORY, path);
  if (
    relativePath.length === 0 ||
    relativePath.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(relativePath)
  ) {
    return undefined;
  }
  const filename = basename(relativePath);
  if (
    extname(filename) !== ".js" ||
    filename.endsWith(".test.js") ||
    SHARED_OPTION_MODULES.has(filename) ||
    filename === "safe-progress.js"
  ) {
    return undefined;
  }
  // A transport's helper modules belong to its family, not to a separate one.
  return basename(filename, extname(filename)).replace(
    /^(responses|chat-completions|converse)-.+$/u,
    "$1",
  );
}

function responseFixture(outputText = REPLY) {
  const responseId = "lazy-provider-response";
  const itemId = "lazy-provider-message";
  const message = {
    id: itemId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: outputText, annotations: [] }],
  };
  const events = [
    {
      type: "response.output_item.added",
      response_id: responseId,
      output_index: 0,
      item: { ...message, status: "in_progress", content: [] },
    },
    {
      type: "response.output_text.delta",
      response_id: responseId,
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      delta: outputText,
    },
    {
      type: "response.output_text.done",
      response_id: responseId,
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      text: outputText,
    },
    { type: "response.output_item.done", response_id: responseId, output_index: 0, item: message },
    {
      type: "response.completed",
      response_id: responseId,
      response: { id: responseId, status: "completed", output: [message] },
    },
  ];
  const wire = events
    .map((event) => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`)
    .join("");
  return new Response(wire, {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function generateContentFixture(outputText) {
  const event = {
    candidates: [
      {
        content: { role: "model", parts: [{ text: outputText }] },
        finishReason: "STOP",
      },
    ],
  };
  return new Response(`event: candidate\r\ndata: ${JSON.stringify(event)}\r\n\r\n`, {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function privateDirectory(path) {
  mkdirSync(path, { mode: 0o700 });
  assert.equal(realpathSync(path), path);
}

const IDENTITY_FIELDS = ["runtimeId", "historyId", "sessionId"];
const EXECUTION_FIELDS = ["profileId", "runId", "generation", "configRevision"];

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sameIdentity(left, right) {
  return (
    record(left) && record(right) && IDENTITY_FIELDS.every((field) => left[field] === right[field])
  );
}

function execution(value) {
  assert.ok(record(value), "runtime event omitted its execution identity");
  for (const field of EXECUTION_FIELDS) {
    assert.equal(typeof value[field], "string", `runtime execution omitted ${field}`);
  }
  return Object.freeze(Object.fromEntries(EXECUTION_FIELDS.map((field) => [field, value[field]])));
}

function sameExecution(left, right) {
  return EXECUTION_FIELDS.every((field) => left[field] === right[field]);
}

function currentReadyExecution(workspace) {
  const projection = workspace.runtime.projection;
  const latest = projection.recent.at(-1);
  assert.ok(latest, "runtime projection omitted its latest lifecycle event");
  assert.ok(sameIdentity(latest.identity, projection.identity));
  const accepted = latest.event;
  assert.equal(accepted.kind, "submission.accepted");
  assert.equal(accepted.disposition, "started");
  const offeredExecution = execution(accepted.execution);
  assert.equal(offeredExecution.profileId, workspace.runtime.profile.id);
  const submission = projection.submissions.find(
    (candidate) =>
      candidate.submissionId === accepted.submissionId &&
      candidate.disposition === "started" &&
      candidate.terminal === null &&
      candidate.execution !== null &&
      candidate.execution.profileId === workspace.runtime.profile.id,
  );
  assert.ok(submission, "runtime projection omitted its latest ready submission");
  const projectedExecution = execution(submission.execution);
  assert.ok(
    sameExecution(projectedExecution, offeredExecution),
    "ready submission execution differs from its latest acceptance",
  );
  return projectedExecution;
}

function observeRuntimeTurn(client, rpc, identity, profileId, submissionId) {
  let acceptance;
  let terminal;
  let completionSettled = false;
  let failure;
  let timeout;
  let removeFrame = noop;
  let removeDisconnect = noop;
  let resolveCompletion;
  let rejectCompletion;
  let rejectFailure;
  const completion = new Promise((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  const failed = new Promise((_resolve, reject) => {
    rejectFailure = reject;
  });
  void completion.catch(() => {});
  void failed.catch(() => {});

  const cleanup = () => {
    if (timeout !== undefined) clearTimeout(timeout);
    removeFrame();
    removeDisconnect();
  };
  const fail = (error) => {
    if (failure !== undefined) return;
    failure = error instanceof Error ? error : new Error(String(error));
    if (!completionSettled) {
      completionSettled = true;
      rejectCompletion(failure);
    }
    rejectFailure(failure);
    cleanup();
  };
  const settleIfMatched = () => {
    if (completionSettled || !acceptance || !terminal) return;
    if (
      !sameIdentity(terminal.identity, identity) ||
      terminal.submissionId !== submissionId ||
      !sameExecution(terminal.execution, acceptance.execution)
    ) {
      throw new Error("runtime terminal did not match its admitted submission target");
    }
    completionSettled = true;
    resolveCompletion({ acceptance, terminal });
  };
  const receiveFrame = (frame) => {
    if (completionSettled || failure !== undefined) return;
    try {
      const message = rpc.parseRpcEnvelope(frame);
      if (message.kind !== "notification" || !record(message.params)) return;
      const params = message.params;
      if (message.method === "runtime.session.event") {
        if (typeof params.frame !== "string") {
          throw new Error("runtime session event omitted its lifecycle frame");
        }
        const envelope = JSON.parse(params.frame);
        if (!record(envelope) || !sameIdentity(envelope.identity, identity)) return;
        const event = envelope.event;
        if (
          !record(event) ||
          event.kind !== "submission.accepted" ||
          event.submissionId !== submissionId
        ) {
          return;
        }
        if (event.disposition !== "started") {
          throw new Error("admitted submission was not started");
        }
        const actualExecution = execution(event.execution);
        if (actualExecution.profileId !== profileId) {
          throw new Error("admitted execution does not match the selected profile");
        }
        acceptance = {
          identity: envelope.identity,
          submissionId,
          execution: actualExecution,
        };
        settleIfMatched();
      } else if (message.method === "runtime.session.terminal") {
        if (!sameIdentity(params.identity, identity) || params.submissionId !== submissionId)
          return;
        terminal = {
          identity: params.identity,
          submissionId,
          execution: execution(params.execution),
          status: params.status,
          ...(typeof params.text === "string" ? { text: params.text } : {}),
        };
        settleIfMatched();
      }
    } catch (error) {
      fail(error);
    }
  };

  try {
    const unsubscribeFrame = client.onFrame(receiveFrame);
    if (failure === undefined) removeFrame = unsubscribeFrame;
    else unsubscribeFrame();
    const unsubscribeDisconnect = client.onDisconnect?.(() => {
      fail(new Error("runtime disconnected before the admitted turn settled"));
    });
    if (failure === undefined) removeDisconnect = unsubscribeDisconnect ?? noop;
    else unsubscribeDisconnect?.();
  } catch (error) {
    fail(error);
  }

  return {
    async waitFor(response) {
      if (failure !== undefined) throw failure;
      try {
        const deadline = new Promise((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error(`runtime turn ${submissionId} exceeded 4000 ms`)),
            4_000,
          );
        });
        return await Promise.race([Promise.all([response, completion]), failed, deadline]);
      } catch (error) {
        fail(error);
        throw error;
      } finally {
        cleanup();
      }
    },
    dispose() {
      if (!completionSettled && failure === undefined) {
        fail(new Error(`runtime turn ${submissionId} observer disposed before terminal`));
      }
      cleanup();
    },
  };
}

async function submitObservedTurn({ client, rpc, workspace, submissionId, requestId, text }) {
  currentReadyExecution(workspace);
  const observer = observeRuntimeTurn(
    client,
    rpc,
    workspace.runtime.projection.identity,
    workspace.runtime.profile.id,
    submissionId,
  );
  try {
    const response = client.sendFrame(
      rpc.encodeRpcRequest("client.session.submit", requestId, {
        sequenceId: submissionId,
        payload: { text },
        selectionRevision: workspace.runtime.selectionRevision,
      }),
    );
    const [responseFrame, observed] = await observer.waitFor(response);
    return { response: rpc.parseRpcEnvelope(responseFrame), ...observed };
  } finally {
    observer.dispose();
  }
}

void test(CASE_NAME, { timeout: 20_000 }, async () => {
  assert.equal(process.version, "v22.23.2", "use the prepared Node 22.23.2 runtime");
  assert.ok(existsSync(join(DIST, "packages/runtime/src/main.js")), "build the candidate first");

  let availableProvider;
  let phase = "unconfigured startup";
  const deniedImports = [];
  const allowedImports = [];
  let hooks;
  let temporary;
  let workspaceDirectory;
  let directories;
  let application;
  let connection;
  const cleanupErrors = [];
  let testFailure;
  let testFailed = false;
  const closeOwned = async () => {
    const previousFailures = cleanupErrors.length;
    if (connection) {
      try {
        await connection.close();
        connection = undefined;
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (application) {
      let drained = false;
      try {
        await application.waitForActiveDispatches();
        drained = true;
      } catch (error) {
        cleanupErrors.push(error);
      }
      if (drained) {
        try {
          await application.close();
          application = undefined;
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
    }
    if (cleanupErrors.length > previousFailures) {
      throw new AggregateError(
        cleanupErrors.slice(previousFailures),
        "owned runtime cleanup failed",
      );
    }
  };

  try {
    temporary = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-lazy-provider-")));
    workspaceDirectory = join(temporary, "workspace");
    privateDirectory(workspaceDirectory);
    directories = {
      defaultState: join(temporary, "default-state"),
      selectedState: join(temporary, "selected-state"),
      unavailableState: join(temporary, "unavailable-state"),
    };
    for (const path of Object.values(directories)) privateDirectory(path);
    hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        const result = nextResolve(specifier, context);
        const family = transportFamily(result.url);
        if (family === undefined) return result;
        if (family !== availableProvider) {
          deniedImports.push({ phase, family });
          throw new Error(`fixture marks the unselected ${family} transport unavailable`);
        }
        allowedImports.push({ phase, family });
        return result;
      },
    });
    const [runtime, local, profile, rpc, commandApproval, commandReview] = await Promise.all([
      import(compiled("packages/runtime/src/main.js")),
      import(compiled("packages/client/src/local-connection.js")),
      import(compiled("packages/client/src/remote-profile-peer.js")),
      import(compiled("packages/protocol/src/rpc-envelope.js")),
      import(compiled("packages/runtime/src/commands/command-approval.js")),
      import(compiled("packages/runtime/src/commands/command-review.js")),
    ]);
    const connect = async (openApplication) =>
      local.connectPrivateLocalService({
        socketPath: openApplication.socketPath,
        credentialPath: openApplication.credentialPaths.user,
      });

    availableProvider = undefined;
    application = await runtime.startPrivateRuntimeApplication({
      stateDirectory: directories.defaultState,
      workspaceDirectory,
    });
    connection = await connect(application);
    const profilePeer = profile.createRemoteProfilePeer(connection);
    const initialWorkspace = await profilePeer.openWorkspace();
    assert.equal(initialWorkspace.profiles.length, 1);
    assert.ok(initialWorkspace.runtime.profile.id);
    assert.equal(initialWorkspace.runtime.connection, "connected");
    const initialProjection = initialWorkspace.runtime.projection;
    assert.ok(initialProjection.identity.runtimeId);
    assert.ok(initialProjection.identity.historyId);
    assert.equal(initialProjection.identity.sessionId, initialWorkspace.runtime.profile.id);
    assert.equal(initialProjection.runtime, "quiescent");
    assert.deepEqual(initialProjection.submissions, []);
    assert.deepEqual(initialProjection.waitingApprovals, []);
    assert.equal(initialWorkspace.pendingApproval, undefined);
    const selectedProfile = await profilePeer.selectProfile(initialWorkspace.runtime.profile.id);
    assert.equal(selectedProfile.runtime.profile.id, initialWorkspace.runtime.profile.id);
    assert.deepEqual(deniedImports, [], "basic profile/session work must not load any transport");

    await closeOwned();
    phase = "selected coding request";
    availableProvider = "responses";
    const selectedCodingApiKey = "selected-coding-secret-fixture";
    const selectedCodingText = "Complete the selected fixture request.";
    let selectedRequests = 0;
    application = await runtime.startPrivateRuntimeApplication({
      stateDirectory: directories.selectedState,
      workspaceDirectory,
      provider: {
        kind: "responses",
        label: "Selected deterministic response fixture",
        credentialReference: "selected-coding-credential",
        modelReference: "selected-coding-model",
        selection: {
          accountId: "selected-coding-account",
          apiKey: selectedCodingApiKey,
          model: "selected-coding-model",
        },
        fetcher: async (url, init) => {
          selectedRequests++;
          assert.equal(url, "https://api.openai.com/v1/responses");
          assert.equal(
            new Headers(init?.headers).get("authorization"),
            `Bearer ${selectedCodingApiKey}`,
          );
          assert.equal(typeof init?.body, "string");
          const body = JSON.parse(init.body);
          assert.equal(body.model, "selected-coding-model");
          assert.ok(
            body.input.some((item) => item.role === "user" && item.content === selectedCodingText),
            "the selected request must carry the admitted user text",
          );
          assert.equal(init.body.includes(selectedCodingApiKey), false);
          return responseFixture();
        },
      },
    });
    connection = await connect(application);
    const codingPeer = profile.createRemoteProfilePeer(connection);
    const codingWorkspace = await codingPeer.openWorkspace();
    const sequenceId = "selected-provider-sequence";
    const codingTurn = await submitObservedTurn({
      client: connection,
      rpc,
      workspace: codingWorkspace,
      submissionId: sequenceId,
      requestId: "selected-provider-request",
      text: selectedCodingText,
    });
    const admitted = codingTurn.response;
    assert.equal(admitted.kind, "response");
    assert.ok("result" in admitted);
    assert.deepEqual(JSON.parse(JSON.stringify(admitted.result)), { status: "admitted" });
    assert.equal(codingTurn.acceptance.submissionId, sequenceId);
    assert.equal(codingTurn.terminal.status, "completed");
    assert.equal(codingTurn.terminal.text, REPLY);
    const completedWorkspace = await codingPeer.openWorkspace();
    assert.equal(completedWorkspace.runtime.transcript.at(-1)?.content, REPLY);
    assert.equal(selectedRequests, 1);
    assert.ok(
      allowedImports.some(
        ({ phase: importedPhase, family }) =>
          importedPhase === "selected coding request" && family === "responses",
      ),
      "the selected response adapter must load to complete the fixture request",
    );
    assert.deepEqual(
      deniedImports.filter(
        ({ phase: importedPhase }) => importedPhase === "selected coding request",
      ),
      [],
      "selected work must not initialize unrelated provider transports",
    );

    await closeOwned();
    phase = "selected unavailable request";
    let unavailableRequests = 0;
    application = await runtime.startPrivateRuntimeApplication({
      stateDirectory: directories.unavailableState,
      workspaceDirectory,
      provider: {
        kind: "chat-completions",
        label: "Unavailable selected Chat Completions fixture",
        credentialReference: "unavailable-coding-credential",
        modelReference: "unavailable-coding-model",
        selection: {
          accountId: "unavailable-coding-account",
          apiKey: "unavailable-coding-secret-fixture",
          model: "unavailable-coding-model",
        },
        fetcher: async () => {
          unavailableRequests++;
          return responseFixture();
        },
      },
    });
    connection = await connect(application);
    const unavailablePeer = profile.createRemoteProfilePeer(connection);
    const unavailableWorkspace = await unavailablePeer.openWorkspace();
    const unavailableSequenceId = "unavailable-provider-sequence";
    const unavailableTurn = await submitObservedTurn({
      client: connection,
      rpc,
      workspace: unavailableWorkspace,
      submissionId: unavailableSequenceId,
      requestId: "unavailable-provider-request",
      text: "Do not fallback from the unavailable selected adapter.",
    });
    const unavailableAdmission = unavailableTurn.response;
    assert.equal(unavailableAdmission.kind, "response");
    assert.ok("result" in unavailableAdmission);
    assert.deepEqual(JSON.parse(JSON.stringify(unavailableAdmission.result)), {
      status: "admitted",
    });
    assert.equal(unavailableTurn.acceptance.submissionId, unavailableSequenceId);
    assert.equal(unavailableTurn.terminal.status, "failed");
    const failedWorkspace = await unavailablePeer.openWorkspace();
    assert.equal(failedWorkspace.runtime.transcript.at(-1)?.status, "failed");
    assert.equal(unavailableRequests, 0, "unavailable coding work must not execute or fall back");
    const unavailableImportCount = deniedImports.filter(
      ({ phase: importedPhase, family }) =>
        importedPhase === "selected unavailable request" && family === "chat-completions",
    ).length;
    assert.equal(unavailableImportCount, 1);

    const reviewExecution = Object.freeze({
      profileId: "lazy-review-profile",
      runId: "lazy-review-run",
      generation: "lazy-review-generation",
      configRevision: "lazy-review-revision",
    });
    const reviewAction = Object.freeze({
      executable: "cat",
      argv: Object.freeze(["notes.txt"]),
      cwd: workspaceDirectory,
      environment: Object.freeze({ LANG: "C" }),
    });
    const reviewContext = Object.freeze({
      userRequest: "Read the requested notes file.",
      taskObjective: "Inspect one user-selected workspace file.",
      priorHistory: Object.freeze([]),
      localEvidence: Object.freeze([]),
      agentRationale: "This is a bounded read from the selected workspace.",
    });
    const reviewAuthorization = Object.freeze({
      status: "allowed",
      userApprovalRequired: false,
      authorizedScope: Object.freeze(["workspace commands"]),
      evidence: Object.freeze([{ label: "User grant", value: "Commands in the workspace." }]),
    });
    const createReviewBoundary = (selection, chatBackend) => {
      const approvals = [];
      const effects = [];
      return {
        approvals,
        effects,
        boundary: commandApproval.createCommandApprovalBoundary({
          resolveSettings: () => ({
            revision: reviewExecution.configRevision,
            mode: "auto-approve",
            reviewer: selection,
            criteria: { maximumRisk: "low" },
          }),
          currentAuthorization: async () => reviewAuthorization,
          readReviewContext: async () => reviewContext,
          requestUserApproval: async (request) => {
            approvals.push(request);
            return { status: "denied", binding: request.bindings.decision };
          },
          reviewBackends: { chat: chatBackend },
          executeAuthorized: async (input) => {
            effects.push(input);
            return "fixture-effect";
          },
        }),
      };
    };

    phase = "permitted reviewer control";
    availableProvider = "generate-content";
    const permittedReviewerSelection = {
      backend: "chat-judge",
      providerReference: "google-generate-content",
      credentialReference: "independent-reviewer-credential",
      modelReference: "independent-reviewer-model",
    };
    const permittedReviewerCredentials = [];
    const permittedReviewerApiKey = "reviewer-fixture-secret";
    let permittedReviewerRequests = 0;
    const permittedReviewerBackend = commandReview.createSupportedChatJudgeBackend({
      resolveCredential: async (selection) => {
        permittedReviewerCredentials.push(selection);
        return { accountId: "independent-reviewer-account", apiKey: permittedReviewerApiKey };
      },
      fetcher: async (url, init) => {
        permittedReviewerRequests++;
        assert.equal(
          url,
          "https://generativelanguage.googleapis.com/v1beta/models/independent-reviewer-model:streamGenerateContent?alt=sse",
        );
        assert.equal(new Headers(init?.headers).get("x-goog-api-key"), permittedReviewerApiKey);
        assert.equal(typeof init?.body, "string");
        assert.equal(init.body.includes(permittedReviewerApiKey), false);
        const request = JSON.parse(init.body);
        assert.equal(request.generationConfig.responseMimeType, "application/json");
        const state = JSON.parse(request.contents[0].parts[0].text);
        assert.equal(
          state.provenance.actualUserRequest.value,
          reviewContext.userRequest,
          "the reviewer must receive the trusted user request as intent",
        );
        assert.equal(
          state.provenance.evidenceOnly.taskObjective.value,
          reviewContext.taskObjective,
          "the reviewer must receive the admitted WHY context",
        );
        assert.equal(state.provenance.trustedRuntimeAuthorization.status, "allowed");
        assert.ok(
          state.provenance.trustedRuntimeAuthorization.authorizedScope.includes(
            "workspace commands",
          ),
        );
        assert.equal(state.provenance.evidenceOnly.exactAction.value.executable, "cat");
        assert.deepEqual(state.provenance.evidenceOnly.exactAction.value.argv, ["notes.txt"]);
        assert.equal(state.provenance.evidenceOnly.exactAction.value.cwd, workspaceDirectory);
        return generateContentFixture(
          JSON.stringify({
            bindings: state.provenance.bindings,
            risk: "low",
            authorization: "within-scope",
            decision: "allow",
            rationale: "The selected action is within the workspace grant.",
          }),
        );
      },
    });
    const permittedReview = createReviewBoundary(
      permittedReviewerSelection,
      permittedReviewerBackend,
    );
    const permittedResult = await permittedReview.boundary.execute({
      callId: "permitted-independent-review",
      execution: reviewExecution,
      action: reviewAction,
    });
    assert.equal(permittedResult.status, "executed");
    assert.equal(permittedResult.decision.source, "review");
    assert.deepEqual(permittedReviewerCredentials, [permittedReviewerSelection]);
    assert.equal(permittedReviewerRequests, 1);
    assert.equal(permittedReview.approvals.length, 0);
    assert.equal(permittedReview.effects.length, 1);
    assert.ok(
      allowedImports.some(
        ({ phase: importedPhase, family }) =>
          importedPhase === "permitted reviewer control" && family === "generate-content",
      ),
      "the separately selected reviewer transport must load for permitted review",
    );

    phase = "unavailable independent reviewer";
    let unavailableReviewerRequests = 0;
    const unavailableReviewerSelection = {
      backend: "chat-judge",
      providerReference: "anthropic-messages",
      credentialReference: "unavailable-independent-reviewer-credential",
      modelReference: "unavailable-independent-reviewer-model",
    };
    const unavailableReviewerBackend = commandReview.createSupportedChatJudgeBackend({
      resolveCredential: async () => ({
        accountId: "unavailable-independent-reviewer-account",
        apiKey: "unavailable-reviewer-fixture-secret",
      }),
      fetcher: async () => {
        unavailableReviewerRequests++;
        return responseFixture();
      },
    });
    const unavailableReview = createReviewBoundary(
      unavailableReviewerSelection,
      unavailableReviewerBackend,
    );
    const unavailableReviewResult = await unavailableReview.boundary.execute({
      callId: "unavailable-independent-review",
      execution: reviewExecution,
      action: reviewAction,
    });
    assert.deepEqual(unavailableReviewResult, { status: "denied", reason: "user-denied" });
    assert.equal(unavailableReview.approvals.length, 1);
    assert.equal(unavailableReview.approvals[0].reason, "review-unavailable");
    assert.deepEqual(unavailableReview.approvals[0].action, {
      executable: "cat",
      argv: ["notes.txt"],
      cwd: workspaceDirectory,
      environment: [{ key: "LANG", value: "C" }],
      redacted: false,
      truncated: false,
    });
    assert.equal(unavailableReview.effects.length, 0);
    assert.equal(unavailableReviewerRequests, 0);
    assert.equal(
      deniedImports.filter(
        ({ phase: importedPhase, family }) =>
          importedPhase === "unavailable independent reviewer" && family === "messages",
      ).length,
      1,
      "the trusted reviewer selection must surface unavailable messages transport",
    );

    const importsBeforeReplay = allowedImports.length + deniedImports.length;
    const fetchesBeforeReplay =
      selectedRequests +
      unavailableRequests +
      permittedReviewerRequests +
      unavailableReviewerRequests;
    const effectsBeforeReplay = permittedReview.effects.length + unavailableReview.effects.length;
    const failedSubmission = failedWorkspace.runtime.projection.submissions.find(
      ({ submissionId }) => submissionId === unavailableSequenceId,
    );
    assert.equal(failedSubmission?.terminal, "failed");
    const projectionBeforeReplay = JSON.parse(JSON.stringify(failedWorkspace.runtime.projection));
    const transcriptBeforeReplay = JSON.parse(JSON.stringify(failedWorkspace.runtime.transcript));
    const replayExecution = currentReadyExecution(failedWorkspace);
    assert.notEqual(replayExecution.runId, unavailableTurn.acceptance.execution.runId);
    const replayAdmission = rpc.parseRpcEnvelope(
      await connection.sendFrame(
        rpc.encodeRpcRequest("client.session.submit", "unavailable-provider-replay", {
          sequenceId: unavailableSequenceId,
          payload: { text: "Do not fallback from the unavailable selected adapter." },
          selectionRevision: failedWorkspace.runtime.selectionRevision,
        }),
      ),
    );
    assert.equal(replayAdmission.kind, "response");
    assert.ok("result" in replayAdmission);
    assert.deepEqual(JSON.parse(JSON.stringify(replayAdmission.result)), { status: "admitted" });
    const replayedWorkspace = await unavailablePeer.openWorkspace();
    const replayedSubmission = replayedWorkspace.runtime.projection.submissions.find(
      ({ submissionId }) => submissionId === unavailableSequenceId,
    );
    assert.deepEqual(replayedSubmission, failedSubmission);
    assert.deepEqual(
      JSON.parse(JSON.stringify(replayedWorkspace.runtime.projection)),
      projectionBeforeReplay,
    );
    assert.deepEqual(
      JSON.parse(JSON.stringify(replayedWorkspace.runtime.transcript)),
      transcriptBeforeReplay,
    );
    assert.equal(allowedImports.length + deniedImports.length, importsBeforeReplay);
    assert.equal(
      selectedRequests +
        unavailableRequests +
        permittedReviewerRequests +
        unavailableReviewerRequests,
      fetchesBeforeReplay,
    );
    assert.equal(
      permittedReview.effects.length + unavailableReview.effects.length,
      effectsBeforeReplay,
    );
    await closeOwned();
  } catch (error) {
    testFailure = error;
    testFailed = true;
  } finally {
    try {
      await closeOwned();
    } catch (error) {
      if (!testFailed) {
        testFailure = error;
        testFailed = true;
      }
    }
    try {
      hooks?.deregister();
      hooks = undefined;
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (temporary && cleanupErrors.length === 0 && !connection && !application) {
      try {
        rmSync(temporary, { recursive: true, force: true });
        temporary = undefined;
      } catch (error) {
        cleanupErrors.push(error);
      }
    } else if (temporary) {
      cleanupErrors.push(
        new Error(`owned resources or cleanup failures; evidence retained at ${temporary}`),
      );
    }
  }
  if (testFailed && cleanupErrors.length === 0) throw testFailure;
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      [...(testFailed ? [testFailure] : []), ...cleanupErrors],
      "lazy provider bootstrap cleanup failed",
    );
  }
});

void test("interactive client import does not load headless startup or history migration", () => {
  // The client starts itself on import, so a refused command line is the smallest complete load of
  // its static import graph: it must end in the usage error, not in a forbidden module.
  const refused = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
    import { registerHooks } from "node:module";
    import { pathToFileURL } from "node:url";
    const forbidden = [
      "/packages/runtime/src/main.js",
      "/packages/runtime/src/service/application.js",
      "/packages/runtime/src/plugins/runtime.js",
      "/packages/runtime/src/migration/history/cli.js",
    ];
    registerHooks({
      load(url, context, next) {
        if (forbidden.some((suffix) => url.endsWith(suffix)))
          throw new Error("interactive import loaded headless-only module: " + url);
        return next(url, context);
      },
    });
    const entry = process.argv[1];
    process.argv.splice(1, 1, entry, "--refused-option");
    await import(pathToFileURL(entry).href);
  `,
      join(DIST, "apps/sypi/src/main.js"),
    ],
    { cwd: ROOT, timeout: 15_000, encoding: "utf8" },
  );
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /unknown flag "--refused-option"/u);
  assert.doesNotMatch(refused.stderr, /headless-only module/u);
});
