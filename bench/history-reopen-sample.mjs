import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import * as fs from "node:fs";
import { join, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const SUBMISSIONS = 16;
const SEED = 377;
const SOURCE_BYTES = 2048;
const USER_BYTES = 1024;
const sourceText = (label, size) => {
  const line = `${label} seed ${SEED}: é🦊 amber cedar river stone.\n`;
  return line.repeat(Math.ceil(size / Buffer.byteLength(line, "utf8")));
};
const note = sourceText("history reopen source", SOURCE_BYTES);
const userText = (index) =>
  `${sourceText(`submission ${index + 1}`, USER_BYTES)}\nRead allowed/history.txt once.`;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const errorText = (error) => (error instanceof Error ? error.message : String(error));
const event = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

function providerResponse(index, round, answer = "History read complete.") {
  const responseId = `history-reopen-response-${index + 1}-${round}`;
  const callId = `history-reopen-read-${index + 1}`;
  const itemId = `${responseId}-item`;
  const item =
    round === 1
      ? {
          id: itemId,
          type: "function_call",
          call_id: callId,
          name: "read",
          arguments: JSON.stringify({ path: "allowed/history.txt" }),
        }
      : {
          id: itemId,
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: answer }],
        };
  let body = event("response.output_item.added", {
    response_id: responseId,
    output_index: 0,
    item:
      round === 1
        ? { ...item, arguments: "" }
        : { id: item.id, type: "message", role: "assistant", content: [] },
  });
  if (round === 1) {
    body += event("response.function_call_arguments.delta", {
      response_id: responseId,
      output_index: 0,
      item_id: itemId,
      delta: item.arguments,
    });
    body += event("response.function_call_arguments.done", {
      response_id: responseId,
      output_index: 0,
      item_id: itemId,
      arguments: item.arguments,
    });
  } else {
    body += event("response.output_text.done", {
      response_id: responseId,
      output_index: 0,
      content_index: 0,
      item_id: itemId,
      text: answer,
    });
  }
  body += event("response.output_item.done", { response_id: responseId, output_index: 0, item });
  body += event("response.completed", {
    response_id: responseId,
    response: { id: responseId, status: "completed", output: [item] },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function exactScope(identity, clientId, submissionId) {
  return {
    identity: {
      runtimeId: identity.runtimeId,
      historyId: identity.historyId,
      sessionId: identity.sessionId,
    },
    clientId,
    submissionId,
  };
}

async function capture(journal, createOriginalStore, stateDirectory, scopes) {
  const records = [];
  for (const scope of scopes) {
    const submission = await journal.readSubmission(scope);
    assert.ok(submission, `missing completed submission ${scope.submissionId}`);
    assert.deepEqual(submission.scope, scope);
    assert.equal(submission.recovery, "completed");
    assert.equal(
      submission.effects.length,
      3,
      "two provider receipts and one tool receipt required",
    );
    for (const receipt of submission.effects) {
      assert.equal(receipt.outcome, "completed");
      assert.notEqual(receipt.resultSequence, null);
    }
    const originals = createOriginalStore({
      directory: join(stateDirectory, "originals"),
      scope,
      journal,
    });
    const retained = [];
    for (const effect of submission.effects) {
      const original = await originals.read(effect);
      if (original !== undefined) retained.push({ effect, original });
    }
    assert.equal(retained.length, 1, `expected one tool original ${scope.submissionId}`);
    const [{ effect, original }] = retained;
    assert.equal(original.operation.kind, "managed-file-read");
    assert.equal(original.operation.path, "allowed/history.txt");
    assert.match(original.operation.grantId, /^consent:sha256:[a-f0-9]{64}$/u);
    assert.equal(original.operation.journalRuntimeId, scope.identity.runtimeId);
    assert.equal(original.operation.journalHistoryId, scope.identity.historyId);
    assert.equal(original.operation.journalSessionId, scope.identity.sessionId);
    assert.equal(original.operation.journalClientId, scope.clientId);
    assert.equal(original.operation.journalSubmissionId, scope.submissionId);
    assert.equal(original.result.status, "completed");
    assert.equal(original.result.operation, "read");
    assert.equal(original.result.text, note);
    records.push({
      scope,
      submission,
      effect,
      original,
      canonicalSubmission: JSON.stringify(submission),
      canonicalOriginal: JSON.stringify(original),
    });
  }
  return records;
}

export async function runSample({ root, directory }) {
  assert.ok(isAbsolute(root), "packed root must be an explicit absolute path");
  assert.ok(isAbsolute(directory), "sample directory must be an explicit absolute path");
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  const sourcePath = join(workspaceDirectory, "allowed", "history.txt");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateDirectory, { mode: 0o700 });
  fs.mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(sourcePath, note);

  const report = {
    seed: SEED,
    submissions: SUBMISSIONS,
    corpusBytes: {
      sourceTarget: SOURCE_BYTES,
      source: Buffer.byteLength(note, "utf8"),
      userMessageTarget: USER_BYTES,
      userMessages: Array.from({ length: SUBMISSIONS }, (_, index) =>
        Buffer.byteLength(userText(index), "utf8"),
      ),
    },
    failures: [],
    providerRequests: [],
    producerOpens: 0,
    cleanup: { connectionClosed: false, dispatchesDrained: false, applicationClosed: false },
    timingsNs: {},
    boundaries: {
      generation:
        "first submit through sixteenth completed terminal; includes app admission, journal/file effects and synthetic fetcher work; provider time is reported separately and is not subtracted",
      provider: "wall time inside the controlled offline fetcher; no network or inference",
      close: "client connection close, active-dispatch drain, and normal application close",
      reopen: "packed openJournal after normal application close",
      read: "sixteen packed readSubmission and createOriginalStore.read pairs after reopen",
    },
  };
  const originalOpen = fs.promises.open;
  let producerOpens = 0;
  let providerElapsedNs = 0n;
  let providerRequests = 0;
  let activeIndex = -1;
  let activeRound = 0;
  let application;
  let connection;
  let detach;
  let baselineJournal;
  let reopenedJournal;
  let result;
  let failure;
  const cleanupErrors = [];
  fs.promises.open = async function (...args) {
    if (args[0] === sourcePath) producerOpens++;
    return Reflect.apply(originalOpen, this, args);
  };
  syncBuiltinESMExports();

  try {
    const load = (path) => import(pathToFileURL(join(root, "dist/packages", path)).href);
    const [
      { startPrivateRuntimeApplication },
      { connectPrivateLocalService },
      { createRemoteProfilePeer },
      { encodeRpcRequest, parseRpcEnvelope },
      { parseControlFrame },
      { openJournal },
      { createOriginalStore },
    ] = await Promise.all([
      load("runtime/src/service/application.js"),
      load("client/src/local-connection.js"),
      load("client/src/remote-profile-peer.js"),
      load("protocol/src/rpc-envelope.js"),
      load("protocol/src/session-contract.js"),
      load("runtime/src/storage/journal.js"),
      load("runtime/src/artifacts/originals.js"),
    ]);

    const applicationStarted = process.hrtime.bigint();
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      grants: [{ id: "history-reopen-read", directory: "allowed", operations: ["read"] }],
      provider: {
        kind: "responses",
        label: "Synthetic history reopen transport",
        credentialReference: "history-reopen-credential",
        modelReference: "history-reopen-model-reference",
        selection: {
          accountId: "history-reopen-account",
          apiKey: "synthetic-history-reopen-key",
          model: "history-reopen-model",
        },
        toolDescriptions: { read: "Read the permitted synthetic history file once." },
        fetcher: async (_url, init) => {
          /** @type {bigint} */
          const started = process.hrtime.bigint();
          try {
            assert.equal(typeof init?.body, "string");
            assert.ok(
              activeIndex >= 0 && activeIndex < SUBMISSIONS,
              "provider outside a submission",
            );
            const raw = init.body;
            const body = JSON.parse(raw);
            const round = activeRound++;
            assert.ok(round < 2, "unexpected provider replay");
            const inputs = body.input;
            assert.ok(Array.isArray(inputs));
            // The runtime closes each request with one context message (date, cwd); it is not user history.
            const users = inputs.filter(
              (item) =>
                item.role === "user" &&
                !(
                  typeof item.content === "string" &&
                  item.content.startsWith("[Context for this request")
                ),
            );
            assert.equal(users.length, activeIndex + 1, "provider lost accumulated user history");
            for (const [index, item] of users.entries()) {
              const content =
                typeof item.content === "string"
                  ? item.content
                  : item.content.map((part) => part.text).join("");
              assert.equal(content, userText(index), "provider changed ordered user history");
            }
            const outputs = inputs.filter((item) => item.type === "function_call_output");
            assert.equal(
              outputs.length,
              activeIndex + round,
              "provider lost completed tool history",
            );
            for (const [index, output] of outputs.entries()) {
              assert.equal(output.call_id, `history-reopen-read-${index + 1}`);
              const readResult = JSON.parse(output.output);
              assert.equal(readResult.status, "completed");
              assert.equal(readResult.operation, "read");
              // Only the newest read of a file is sent in full; older ones carry a short notice.
              if (index === outputs.length - 1) assert.equal(readResult.text, note);
              else assert.equal(readResult.projection.transform, "context-superseded-v1");
            }
            providerRequests++;
            report.providerRequests.push({
              submissionId: `history-reopen-${activeIndex + 1}`,
              round: round + 1,
              utf8Bytes: Buffer.byteLength(raw, "utf8"),
              sha256: hash(Buffer.from(raw, "utf8")),
            });
            return providerResponse(activeIndex, round + 1);
          } finally {
            providerElapsedNs += process.hrtime.bigint() - started;
          }
        },
      },
    });
    report.timingsNs.applicationStart = (process.hrtime.bigint() - applicationStarted).toString();

    const connectStarted = process.hrtime.bigint();
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    report.timingsNs.clientConnect = (process.hrtime.bigint() - connectStarted).toString();

    let rpcRequest = 0;
    const rpc = async (method, params) => {
      const frame = await connection.sendFrame(
        encodeRpcRequest(method, `history-reopen-${++rpcRequest}`, params),
      );
      const envelope = parseRpcEnvelope(frame);
      assert.equal(envelope.kind, "response");
      assert.equal("error" in envelope, false, JSON.stringify(envelope));
      return envelope.result;
    };
    const projection = async () => {
      const opened = await rpc("client.runtime.open", {});
      return parseControlFrame(Buffer.from(opened.frame)).value;
    };
    const initial = await projection();
    const identity = initial.identity;
    assert.ok(identity?.runtimeId && identity?.historyId && identity?.sessionId);
    const waiters = new Map();
    const peer = createRemoteProfilePeer(connection);
    detach = connection.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      // A read asks the person unless the profile holds a grant; answer as the sample's user.
      if (envelope.kind === "notification" && envelope.method === "runtime.approval.pending") {
        assert.equal(envelope.params.operation, "read");
        void peer.decideApproval(envelope.params, "allow-once");
      }
      if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal")
        return;
      const terminal = envelope.params;
      const resolveTerminal = waiters.get(terminal.submissionId);
      if (resolveTerminal) {
        waiters.delete(terminal.submissionId);
        resolveTerminal(terminal);
      }
    });

    const generationStarted = process.hrtime.bigint();
    for (let index = 0; index < SUBMISSIONS; index++) {
      const submissionId = `history-reopen-${index + 1}`;
      const current = await projection();
      const execution = current.state.submissions.at(-1)?.execution;
      assert.ok(execution, `missing current execution for ${submissionId}`);
      const terminal = new Promise((resolve) => waiters.set(submissionId, resolve));
      activeIndex = index;
      activeRound = 0;
      const admitted = await rpc("client.session.submit", {
        sequenceId: submissionId,
        payload: { text: userText(index) },
        selectionRevision: (await rpc("client.runtime.open", {})).selectionRevision,
      });
      assert.equal(admitted.status, "admitted");
      const completed = await terminal;
      assert.equal(completed.submissionId, submissionId);
      assert.equal(completed.status, "completed");
      assert.equal(completed.text, "History read complete.");
      assert.equal(activeRound, 2, "submission did not use exactly two provider requests");
    }
    report.timingsNs.generation = (process.hrtime.bigint() - generationStarted).toString();
    report.producerOpensAfterGeneration = producerOpens;
    report.providerRequestsAfterGeneration = providerRequests;
    assert.equal(providerRequests, SUBMISSIONS * 2);
    assert.equal(producerOpens, SUBMISSIONS);
    detach?.();
    detach = undefined;

    // A connection that decides approvals has its own client id, so take it from the journal view.
    const clientId = (await projection()).state.submissions.find(
      (entry) => entry.submissionId === "history-reopen-1",
    )?.clientId;
    assert.ok(clientId, "client id of the first submission is unavailable");
    const scopes = Array.from({ length: SUBMISSIONS }, (_, index) =>
      exactScope(identity, clientId, `history-reopen-${index + 1}`),
    );
    let openedAt = process.hrtime.bigint();
    baselineJournal = await openJournal(join(stateDirectory, "journal.sqlite"));
    report.timingsNs.baselineOpen = (process.hrtime.bigint() - openedAt).toString();
    const baselineReadStarted = process.hrtime.bigint();
    const baseline = await capture(baselineJournal, createOriginalStore, stateDirectory, scopes);
    report.timingsNs.baselineRead = (process.hrtime.bigint() - baselineReadStarted).toString();
    await baselineJournal.close();
    baselineJournal = undefined;

    const closeStarted = process.hrtime.bigint();
    await connection.close();
    connection = undefined;
    report.cleanup.connectionClosed = true;
    await application.waitForActiveDispatches();
    report.cleanup.dispatchesDrained = true;
    await application.close();
    application = undefined;
    report.cleanup.applicationClosed = true;
    report.timingsNs.normalClose = (process.hrtime.bigint() - closeStarted).toString();

    fs.writeFileSync(sourcePath, "changed after all submissions completed\n");
    fs.unlinkSync(sourcePath);
    assert.equal(fs.existsSync(sourcePath), false);
    report.sourceRemovedBeforeReopen = true;

    openedAt = process.hrtime.bigint();
    reopenedJournal = await openJournal(join(stateDirectory, "journal.sqlite"));
    report.timingsNs.reopen = (process.hrtime.bigint() - openedAt).toString();
    const reopenedReadStarted = process.hrtime.bigint();
    const reopened = await capture(reopenedJournal, createOriginalStore, stateDirectory, scopes);
    report.timingsNs.reopenedRead = (process.hrtime.bigint() - reopenedReadStarted).toString();

    const wrongStore = createOriginalStore({
      directory: join(stateDirectory, "originals"),
      scope: scopes[1],
      journal: reopenedJournal,
    });
    const correctOriginal = await createOriginalStore({
      directory: join(stateDirectory, "originals"),
      scope: scopes[0],
      journal: reopenedJournal,
    }).read(reopened[0].effect);
    const wrongScopeOriginal = await wrongStore.read(reopened[0].effect);
    assert.ok(correctOriginal, "correct original scope control unavailable");
    assert.equal(
      wrongScopeOriginal,
      undefined,
      "mismatched scope read another submission original",
    );
    report.scopeIsolation = { correctScopeAvailable: true, mismatchedScopeUnavailable: true };
    report.providerRequestsAfterReopen = providerRequests;
    report.producerOpensAfterReopen = producerOpens;
    assert.equal(providerRequests, report.providerRequestsAfterGeneration);
    assert.equal(producerOpens, report.producerOpensAfterGeneration);
    report.records = { beforeClose: baseline, afterReopen: reopened };
    result = report;
  } catch (error) {
    failure = error;
  } finally {
    for (const { resource, close } of [
      { resource: "baseline journal", close: () => baselineJournal?.close() },
      { resource: "reopened journal", close: () => reopenedJournal?.close() },
      { resource: "connection", close: () => connection?.close() },
      { resource: "application dispatches", close: () => application?.waitForActiveDispatches() },
      { resource: "application", close: () => application?.close() },
    ]) {
      try {
        await close();
      } catch (error) {
        cleanupErrors.push(`${resource}: ${errorText(error)}`);
      }
    }
    fs.promises.open = originalOpen;
    syncBuiltinESMExports();
    report.producerOpens = producerOpens;
    report.provider = {
      requestCount: providerRequests,
      handlerElapsedNs: providerElapsedNs.toString(),
      boundary: report.boundaries.provider,
    };
    if (cleanupErrors.length) report.failures.push(...cleanupErrors);
    if (failure) report.failures.push(errorText(failure));
  }
  if (failure || cleanupErrors.length) {
    const error = new AggregateError(
      [...(failure ? [failure] : []), ...cleanupErrors.map((message) => new Error(message))],
      "packed history reopen sample failed",
    );
    error.sample = report;
    throw error;
  }
  return result;
}
