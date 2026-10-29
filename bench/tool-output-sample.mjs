import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import fs, { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTaskCostFixture, summarizeTaskRequests } from "./task-request-measurement.mjs";

const CASE = "packed tool-output workflow retrieves bounded original ranges without replay";
const GRANT_ID = "e06-tool-output-read-grant";
const SUBMISSION_ID = "e06-tool-output-read";
const CALL_ID = "e06-tool-output-read-once";
const OUTPUT_BYTES = 32_768;
const retrieve = process.env["SYPI_REDUCER_RETRIEVE"] === "1";
const ORIGINAL_CALL_ID = "e06-model-original-read";
const matchedCost = process.env["SYPI_MATCHED_TASK_COST"] === "1";
const line = "E06 tool output seed 376: é retained; range marker amber.\n";
const lineBytes = Buffer.byteLength(line, "utf8");
const diagnostic = "source.ts(81,5): error TS2322: task-critical-boundary-sentinel\n";
const diagnosticOffset = 80 * lineBytes;
const remainingBytes = OUTPUT_BYTES - diagnosticOffset - Buffer.byteLength(diagnostic);
const note =
  line.repeat(80) +
  diagnostic +
  line.repeat(Math.floor(remainingBytes / lineBytes)) +
  "x".repeat(remainingBytes % lineBytes);
const fixture = Object.freeze({
  version: "e06-tool-output-v2",
  diagnostic: diagnostic.trimEnd(),
  diagnosticOffset,
  seed: 376,
  utf8Bytes: Buffer.byteLength(note, "utf8"),
  path: "allowed/tool-output.log",
  callId: CALL_ID,
  answer: "Read complete.",
});
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const now = () => process.hrtime.bigint();
const duration = (start, end = now()) => (end - start).toString();
const errorText = (error) => (error instanceof Error ? error.message : String(error));
const event = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

function providerResponse(round, originalTool, usage) {
  const responseId = `e06-tool-output-response-${round}`;
  const calling = round === 1 || (retrieve && round === 2);
  const item = calling
    ? {
        id: `${responseId}-call`,
        type: "function_call",
        call_id: round === 1 ? CALL_ID : ORIGINAL_CALL_ID,
        name: round === 1 ? "read" : originalTool,
        arguments: JSON.stringify(
          round === 1
            ? { path: fixture.path }
            : {
                submissionId: SUBMISSION_ID,
                effectId: CALL_ID,
                offset: 0,
                length: 8192,
              },
        ),
      }
    : {
        id: `${responseId}-message`,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: fixture.answer }],
      };
  let body = event("response.output_item.added", {
    response_id: responseId,
    output_index: 0,
    item: calling
      ? { ...item, arguments: "" }
      : { id: item.id, type: "message", role: "assistant", content: [] },
  });
  if (calling) {
    body += event("response.function_call_arguments.delta", {
      response_id: responseId,
      output_index: 0,
      item_id: item.id,
      delta: item.arguments,
    });
    body += event("response.function_call_arguments.done", {
      response_id: responseId,
      output_index: 0,
      item_id: item.id,
      arguments: item.arguments,
    });
  } else {
    body += event("response.output_text.done", {
      response_id: responseId,
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      text: fixture.answer,
    });
  }
  body += event("response.output_item.done", {
    response_id: responseId,
    output_index: 0,
    item,
  });
  body += event("response.completed", {
    response_id: responseId,
    response: { id: responseId, status: "completed", output: [item], ...(usage ? { usage } : {}) },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

async function run(cancelAt) {
  assert.equal(process.versions.node, "22.23.2");
  assert.ok(
    cancelAt === undefined || cancelAt === "application",
    "unknown acquisition cancellation target",
  );
  const rootValue = process.env["SYPI_PACKED_ROOT"];
  const directoryValue = process.env["SYPI_TOOL_OUTPUT_DIRECTORY"];
  const reportValue = process.env["SYPI_TOOL_OUTPUT_REPORT"];
  assert.ok(rootValue && isAbsolute(rootValue), "explicit packed artifact root required");
  assert.ok(directoryValue && isAbsolute(directoryValue), "explicit workload directory required");
  assert.ok(reportValue && isAbsolute(reportValue), "explicit external report path required");
  const root = fs.realpathSync(rootValue);
  const directory = fs.realpathSync(directoryValue);
  const reportPath = join(fs.realpathSync(dirname(reportValue)), basename(reportValue));
  const workspaceDirectory = join(directory, "workspace");
  const stateDirectory = join(directory, "state");
  const producerPath = join(workspaceDirectory, fixture.path);
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  writeFileSync(producerPath, note, { flag: "wx", mode: 0o600 });

  const report = {
    version: fixture.version,
    case: CASE,
    status: "running",
    pid: process.pid,
    fixture: { ...fixture, sha256: hash(Buffer.from(note, "utf8")) },
    reducer: { enabled: Boolean(process.env["SYPI_REDUCER_PACKAGE"]), projection: null },
    taskOutcome: { diagnosticReachedProvider: false },
    failures: [],
    events: [],
    providerCalls: [],
    counts: { providerRequests: 0, producerOpens: 0 },
    timingsNs: {
      submitToFirstProviderEntry: null,
      submitToTerminal: null,
      preview: null,
      ranges: null,
      revokedReads: null,
      providerFixtureConstruction: [],
    },
    original: null,
    authorization: null,
    cleanup: {
      connection: { acquired: false, status: "not-acquired" },
      journal: { acquired: false, status: "not-acquired" },
      application: { acquired: false, status: "not-acquired" },
    },
    resources: null,
    unknown: {
      providerWait: {
        status: "unknown",
        reason: "synthetic fetcher returns immediately; provider/network latency is not measured",
      },
      processTree: {
        status: "unknown",
        reason: "no descendant census",
        includesDescendants: false,
      },
      processGroup: { status: "unknown", reason: "no process-group census" },
      plugins: { status: "unknown", reason: "no plugin workload or plugin-process accounting" },
      cache: { status: "unknown", reason: "no provider or runtime cache observation" },
      billing: {
        status: "unknown",
        reason: "synthetic provider supplies no monetary price evidence",
      },
    },
  };
  let application, connection, journal, unsubscribe;
  const costFixture = matchedCost ? createTaskCostFixture() : null;
  let cancelled = false;
  let terminalReject;
  const fail = (error) => report.failures.push(errorText(error).slice(0, 4096));
  const closing = new Map();
  const closeResource = (name, resource) => {
    if (!resource) return Promise.resolve();
    const state = report.cleanup[name];
    if (state.status === "closed" || state.status === "failed") return Promise.resolve();
    const existing = closing.get(name);
    if (existing) return existing;
    state.acquired = true;
    state.status = "closing";
    const operation = (async () => {
      try {
        await resource.close();
        state.status = "closed";
      } catch (error) {
        state.status = "failed";
        fail(new Error(`${name} close: ${errorText(error)}`));
      }
    })();
    closing.set(name, operation);
    return operation.finally(() => closing.delete(name));
  };
  const close = async () => {
    const detach = unsubscribe;
    unsubscribe = undefined;
    try {
      detach?.();
    } catch (error) {
      fail(new Error(`listener detach: ${errorText(error)}`));
    }
    await closeResource("journal", journal);
    await closeResource("connection", connection);
    await closeResource("application", application);
  };
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    terminalReject?.(new Error("sample cancelled or exceeded its 12-second workflow deadline"));
    void close();
  };
  process.on("SIGTERM", cancel);
  process.on("message", (message) => {
    if (message?.kind === "cancel") cancel();
  });
  const deadline = setTimeout(cancel, 12_000);
  const waitForAcquisitionCancellation = async (resource) => {
    process.send({ kind: "acquisition-started", resource });
    const message = await new Promise((resolve) => process.once("message", resolve));
    assert.equal(message?.kind, "cancel", "acquisition regression requires driver cancellation");
    cancel();
  };
  const originalOpen = fs.promises.open;
  let openPatched = false;
  let producerOpenCount = 0;
  try {
    fs.promises.open = async function (...args) {
      if (args[0] === producerPath) producerOpenCount++;
      return Reflect.apply(originalOpen, this, args);
    };
    syncBuiltinESMExports();
    openPatched = true;
    const originalModules = await Promise.all([
      import(pathToFileURL(join(root, "dist/packages/runtime/src/service/application.js")).href),
      import(pathToFileURL(join(root, "dist/packages/client/src/local-connection.js")).href),
      import(pathToFileURL(join(root, "dist/packages/client/src/remote-profile-peer.js")).href),
      import(pathToFileURL(join(root, "dist/packages/protocol/src/rpc-envelope.js")).href),
      import(pathToFileURL(join(root, "dist/packages/protocol/src/session-contract.js")).href),
      import(pathToFileURL(join(root, "dist/packages/runtime/src/storage/journal.js")).href),
      import(pathToFileURL(join(root, "dist/packages/runtime/src/artifacts/originals.js")).href),
    ]);
    const [
      { startPrivateRuntimeApplication },
      { connectPrivateLocalService },
      { createRemoteProfilePeer },
      { encodeRpcRequest, parseRpcEnvelope },
      { parseControlFrame },
      { openJournal },
      { createOriginalStore },
    ] = originalModules;
    assert.equal(cancelled, false, "sample cancelled before runtime bootstrap");
    if (retrieve) {
      assert.ok(report.reducer.enabled, "model retrieval requires the reducer");
      const { openPrivateProfileStore } = await import(
        pathToFileURL(join(root, "dist/packages/runtime/src/profiles/private-store.js")).href
      );
      const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
      assert.deepEqual(
        store.create(
          {
            id: "reducer-model-fixture",
            displayName: "Reducer model fixture",
            revision: "fixture-v1",
            sections: {
              authReferences: {
                local: {
                  credentialReference: "e06-synthetic-credential",
                  modelReference: "e06-synthetic-model-reference",
                },
              },
              pluginConfiguration: {
                local: {
                  hostSelections: {
                    loop: { kind: "core" },
                    tools: [
                      {
                        origin: "local:sypi-reducer",
                        packageId: "reducer",
                        contributionId: "original-read",
                      },
                    ],
                  },
                },
              },
            },
          },
          [],
        ),
        [],
      );
    }
    let modelRange;

    let submittedAt;
    const applicationStart = startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      grants: [{ id: GRANT_ID, directory: "allowed", operations: ["read"] }],
      provider: {
        kind: "responses",
        label: "Synthetic E06 transport",
        credentialReference: "e06-synthetic-credential",
        modelReference: "e06-synthetic-model-reference",
        selection: {
          accountId: "e06-synthetic-account",
          apiKey: "synthetic-e06-key",
          model: "e06-synthetic-model",
        },
        toolDescriptions: { read: "Read the permitted synthetic output once." },
        fetcher: async (_url, init) => {
          try {
            const enteredAt = now();
            assert.equal(typeof init?.body, "string");
            assert.ok(submittedAt !== undefined, "provider called before workload submission");
            const round = report.providerCalls.length + 1;
            assert.ok(round <= (retrieve ? 3 : 2), "unexpected provider replay");
            const raw = init.body;
            const body = JSON.parse(raw);
            assert.equal(body.model, "e06-synthetic-model");
            assert.ok(body.tools.some((tool) => tool.name === "read"));
            const calls = body.input.filter((item) => item.type === "function_call");
            if (round === 1) {
              assert.equal(calls.length, 0);
              assert.equal(
                body.input.filter((item) => item.type === "function_call_output").length,
                0,
              );
            } else if (round === 2) {
              assert.equal(calls.length, 1);
              assert.equal(calls[0].call_id, CALL_ID);
              assert.equal(calls[0].name, "read");
              assert.deepEqual(JSON.parse(calls[0].arguments), { path: fixture.path });
              const outputs = body.input.filter((item) => item.type === "function_call_output");
              assert.equal(outputs.length, 1);
              assert.equal(outputs[0].call_id, CALL_ID);
              const readResult = JSON.parse(outputs[0].output);
              assert.equal(readResult.status, "completed");
              assert.equal(readResult.operation, "read");
              if (report.reducer.enabled) {
                assert.equal(readResult.projection.fallback, false);
                assert.equal(readResult.projection.transform, "reducer/selectors-v2");
                assert.equal(readResult.projection.omittedErrors, true);
                assert.ok(readResult.projection.omittedBytes > 0);
                assert.deepEqual(readResult.projection.reference, {
                  submissionId: SUBMISSION_ID,
                  effectId: CALL_ID,
                });
                assert.ok(Buffer.byteLength(readResult.projection.text) <= 4096);
                report.reducer.projection = readResult.projection;
              } else assert.equal(readResult.text, note);
              const observedText = report.reducer.enabled
                ? readResult.projection.text
                : readResult.text;
              assert.ok(
                observedText.includes(fixture.diagnostic),
                "task-critical diagnostic was hidden",
              );
              report.taskOutcome.diagnosticReachedProvider = true;
              report.events.push("large-read-result-observed");
            }
            if (round === 3) {
              assert.equal(calls.length, 2);
              assert.equal(calls[1].call_id, ORIGINAL_CALL_ID);
              const outputs = body.input.filter((item) => item.type === "function_call_output");
              assert.equal(outputs.length, 2);
              const output = JSON.parse(outputs[1].output);
              assert.equal(output.status, "completed");
              assert.equal(output.operation, "plugin-tool");
              assert.equal(output.value.status, "available");
              modelRange = JSON.parse(output.value.storedJsonRangeChunks.join(""));
              assert.equal(modelRange.status, "available");
              assert.equal(modelRange.offset, 0);
              assert.equal(modelRange.byteLength, 8192);
              assert.equal(modelRange.partial, true);
              assert.equal(modelRange.final, false);
              assert.deepEqual(modelRange.reference, {
                submissionId: SUBMISSION_ID,
                effectId: CALL_ID,
              });
              assert.equal(existsSync(producerPath), false);
              report.events.push("model-retrieved-stored-original-after-source-deletion");
            }
            const originalTool = body.tools.find(
              (tool) =>
                tool.name !== "read" &&
                tool.parameters?.required?.length === 4 &&
                ["submissionId", "effectId", "offset", "length"].every((key) =>
                  tool.parameters.required.includes(key),
                ),
            );
            if (retrieve) assert.ok(originalTool, "explicitly selected original tool missing");
            else
              assert.equal(originalTool, undefined, "installation alone must not offer retrieval");
            if (retrieve && round === 2) unlinkSync(producerPath);
            report.providerCalls.push({
              round,
              requestBytes: Buffer.byteLength(raw, "utf8"),
              requestSha256: hash(Buffer.from(raw, "utf8")),
              submitToEntryNs: duration(submittedAt, enteredAt),
            });
            if (round === 1)
              report.timingsNs.submitToFirstProviderEntry = duration(submittedAt, enteredAt);
            const builtAt = now();
            const result = costFixture
              ? await costFixture.respond(round, (usage) =>
                  providerResponse(round, originalTool?.name, usage),
                )
              : providerResponse(round, originalTool?.name);
            report.timingsNs.providerFixtureConstruction.push(duration(builtAt));
            return result;
          } catch (error) {
            fail(error);
            throw error;
          }
        },
      },
    });
    if (cancelAt === "application") await waitForAcquisitionCancellation("application");
    application = await applicationStart;
    report.cleanup.application.acquired = true;
    report.cleanup.application.status = "acquired";
    assert.equal(cancelled, false, "sample cancelled during runtime bootstrap");
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "private-user",
    });
    report.cleanup.connection.acquired = true;
    report.cleanup.connection.status = "acquired";
    assert.equal(cancelled, false, "sample cancelled during client connection");
    const peer = createRemoteProfilePeer(connection);
    assert.equal(typeof peer.getSessionOriginal, "function");
    assert.equal(typeof peer.getSessionOriginalRange, "function");
    let rpcId = 0;
    const rpc = async (method, params) => {
      const envelope = parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, `e06-${++rpcId}`, params)),
      );
      assert.equal(envelope.kind, "response");
      assert.equal("error" in envelope, false, JSON.stringify(envelope));
      return envelope.result;
    };
    const reducerPackage = process.env["SYPI_REDUCER_PACKAGE"];
    if (reducerPackage) {
      assert.ok(isAbsolute(reducerPackage));
      const sha256 = `sha256:${hash(fs.readFileSync(reducerPackage))}`;
      const reviewed = await rpc("client.plugins.review", { artifactPath: reducerPackage, sha256 });
      assert.ok(reviewed.reviewId);
      const installed = await rpc("client.plugins.approve", { reviewId: reviewed.reviewId });
      assert.ok(
        installed.packages.some(
          (pkg) =>
            pkg.binding.manifest.identity.id === "reducer" && pkg.state === "active" && pkg.enabled,
        ),
      );
      report.events.push("reducer-explicitly-reviewed-and-installed");
    }
    const opened = await rpc("client.runtime.open", {});
    const projection = parseControlFrame(Buffer.from(opened.frame)).value;
    const identity = projection.identity;
    const recent = projection.recent;
    assert.ok(
      Array.isArray(recent) && recent.length > 0,
      "runtime should expose a ready execution",
    );
    assert.ok(recent.at(-1).event.execution);
    let terminalResolve;
    const terminal = new Promise((resolve, reject) => {
      terminalResolve = resolve;
      terminalReject = reject;
    });
    void terminal.catch(() => undefined);
    const approvals = [];
    unsubscribe = connection.onFrame((frame) => {
      try {
        const envelope = parseRpcEnvelope(frame);
        if (envelope.kind !== "notification") return;
        if (envelope.method === "runtime.plugin.approval.pending") {
          assert.equal(retrieve, true, "no plugin effects during projection-only comparison");
          const approval = envelope.params;
          assert.equal(approval.selector.packageId, "reducer");
          assert.ok(["tool.invoke", "original.read"].includes(approval.selector.capability));
          report.events.push(`human-approved-${approval.selector.capability}`);
          void peer.decidePluginApproval(approval, "allow-once").catch(terminalReject);
          return;
        }
        if (envelope.method === "runtime.approval.pending") {
          const approval = envelope.params;
          assert.equal(approval.operation, "read");
          assert.equal(approval.path, fixture.path);
          assert.equal(approval.resourcePath, producerPath);
          assert.equal(
            approval.grantId,
            `consent:sha256:${hash(Buffer.from(JSON.stringify(["read", CALL_ID, producerPath])))}`,
          );
          approvals.push(approval);
          assert.equal(approvals.length, 1, "one exact human approval, never automatic permission");
          void peer.decideApproval(approval, "allow-once").catch(terminalReject);
          return;
        }
        if (envelope.method !== "runtime.session.terminal") return;
        if (envelope.params.submissionId === SUBMISSION_ID) {
          report.events.push("terminal");
          terminalResolve(envelope.params);
        }
      } catch (error) {
        terminalReject(error);
      }
    });
    report.events.push("submit-start");
    submittedAt = now();
    const admitted = await rpc("client.session.submit", {
      sequenceId: SUBMISSION_ID,
      payload: { text: "Read the permitted large output once." },
      selectionRevision: (await rpc("client.runtime.open", {})).selectionRevision,
    });
    assert.equal(admitted.status, "admitted");
    const completed = await terminal;
    report.timingsNs.submitToTerminal = duration(submittedAt);
    assert.equal(completed.submissionId, SUBMISSION_ID);
    assert.equal(completed.status, "completed", JSON.stringify(completed));
    assert.deepEqual(completed.identity, identity);
    assert.equal(completed.text, fixture.answer);
    assert.equal(report.providerCalls.length, retrieve ? 3 : 2);
    assert.equal(approvals.length, 1);
    assert.equal(
      producerOpenCount > 0,
      true,
      "permitted file-read producer did not open its source",
    );
    report.counts.providerRequests = report.providerCalls.length;
    report.counts.producerOpens = producerOpenCount;

    const scope = {
      identity: {
        runtimeId: identity.runtimeId,
        historyId: identity.historyId,
        sessionId: identity.sessionId,
      },
      clientId: "private-user",
      submissionId: SUBMISSION_ID,
    };
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    report.cleanup.journal.acquired = true;
    report.cleanup.journal.status = "acquired";
    assert.equal(cancelled, false, "sample cancelled while opening the journal");
    const baseline = await journal.readSubmission(scope);
    assert.ok(baseline, "completed file read should have a journal submission");
    const receipt = baseline.effects.find((effect) => effect.effectId === CALL_ID);
    assert.ok(receipt && receipt.outcome === "completed" && receipt.resultSequence !== null);
    const originalStore = createOriginalStore({
      directory: join(stateDirectory, "originals"),
      scope,
      journal,
    });
    const stored = await originalStore.read(receipt);
    assert.ok(stored, "completed read should have a retained original");
    const storedBytes = Buffer.from(JSON.stringify(stored), "utf8");
    assert.ok(storedBytes.length > 8192, "fixture should exercise bounded multi-range retrieval");
    if (retrieve) {
      assert.ok(modelRange, "model never received its original range");
      assert.deepEqual(Buffer.from(modelRange.base64, "base64"), storedBytes.subarray(0, 8192));
      report.reducer.modelRetrieval = {
        status: "available",
        exactBytes: 8192,
        afterSourceDeletion: true,
        producerReplayed: false,
      };
    }

    const sequence = await journal.lastSequence();
    const providerCount = report.providerCalls.length;
    const producerCount = producerOpenCount;
    let started = now();
    const previewBefore = await peer.getSessionOriginal(SUBMISSION_ID, CALL_ID);
    report.timingsNs.preview = duration(started);
    assert.equal(previewBefore.status, "available");
    assert.equal(previewBefore.truncated, true);
    assert.equal(previewBefore.totalBytes, storedBytes.length);
    assert.equal(previewBefore.reference.submissionId, SUBMISSION_ID);
    assert.equal(previewBefore.reference.effectId, CALL_ID);
    const consentGrantId = `consent:sha256:${hash(Buffer.from(JSON.stringify(["read", CALL_ID, producerPath])))}`;
    assert.equal(previewBefore.origin.grantId, consentGrantId);
    assert.equal(approvals[0].grantId, consentGrantId);
    assert.ok(
      previewBefore.text.includes(
        '"text":"E06 tool output seed 376: é retained; range marker amber.',
      ),
    );

    writeFileSync(producerPath, "changed after the completed read", { flag: "w" });
    unlinkSync(producerPath);
    assert.equal(existsSync(producerPath), false);
    const previewAfter = await peer.getSessionOriginal(SUBMISSION_ID, CALL_ID);
    assert.deepEqual(previewAfter, previewBefore, "stored preview changed after source removal");

    started = now();
    const ranges = [];
    for (let offset = 0; offset < storedBytes.length; offset += 8192) {
      const length = Math.min(8192, storedBytes.length - offset);
      const range = await peer.getSessionOriginalRange(SUBMISSION_ID, CALL_ID, offset, length);
      assert.equal(range.status, "available");
      assert.equal(range.format, "stored-json");
      assert.equal(range.offset, offset);
      assert.equal(range.byteLength, length);
      assert.ok(range.byteLength <= 8192);
      assert.equal(range.totalBytes, storedBytes.length);
      assert.equal(range.partial, offset !== 0 || offset + length < storedBytes.length);
      assert.equal(range.final, offset + length === storedBytes.length);
      assert.deepEqual(range.reference, previewBefore.reference);
      assert.deepEqual(range.origin, previewBefore.origin);
      const bytes = Buffer.from(range.base64, "base64");
      assert.equal(bytes.length, length);
      assert.equal(bytes.toString("base64"), range.base64);
      ranges.push(bytes);
    }
    report.timingsNs.ranges = duration(started);
    const reconstructed = Buffer.concat(ranges);
    assert.deepEqual(
      reconstructed,
      storedBytes,
      "ranges did not reconstruct the exact stored original",
    );
    const reconstructedValue = JSON.parse(reconstructed.toString("utf8"));
    assert.equal(reconstructedValue.result.operation, "read");
    assert.equal(reconstructedValue.result.text, note);
    assert.equal(report.providerCalls.length, providerCount);
    assert.equal(producerOpenCount, producerCount);
    assert.deepEqual(await journal.readSubmission(scope), baseline);
    assert.equal(await journal.lastSequence(), sequence);

    started = now();
    const revocation = await rpc("client.file.grant.revoke", { grantId: GRANT_ID });
    assert.equal(revocation.revoked, true);
    const revokedPreview = await peer.getSessionOriginal(SUBMISSION_ID, CALL_ID);
    const revokedRange = await peer.getSessionOriginalRange(SUBMISSION_ID, CALL_ID, 0, 16);
    report.timingsNs.revokedReads = duration(started);
    assert.deepEqual({ ...revokedPreview }, { status: "unavailable" });
    assert.deepEqual({ ...revokedRange }, { status: "unavailable" });
    assert.equal(report.providerCalls.length, providerCount);
    assert.equal(producerOpenCount, producerCount);
    assert.deepEqual(await journal.readSubmission(scope), baseline);
    assert.equal(await journal.lastSequence(), sequence);
    report.original = {
      status: previewBefore.status,
      storedBytes: storedBytes.length,
      storedSha256: hash(storedBytes),
      reconstructedBytes: reconstructed.length,
      reconstructedSha256: hash(reconstructed),
      rangeCount: ranges.length,
      maxRangeBytes: Math.max(...ranges.map((range) => range.length)),
      previewTruncated: previewBefore.truncated,
      provenanceConsistent: true,
      exactReconstruction: true,
    };
    report.authorization = {
      permittedPreview: previewBefore.status,
      permittedRange: "available",
      revokedPreview: revokedPreview.status,
      revokedRange: revokedRange.status,
      producerOpensBeforeRetrieval: producerCount,
      producerOpensAfterRetrievalAndRevocation: producerOpenCount,
      providerCallsBeforeRetrieval: providerCount,
      providerCallsAfterRetrievalAndRevocation: report.providerCalls.length,
    };
    report.events.push(
      "preview",
      "source-mutated-and-removed",
      "ranges-reconstructed",
      "grant-revoked",
    );
    report.status = "complete";
  } catch (error) {
    if (cancelled && cancelAt === "application") {
      report.status = "cancelled";
      report.cancellation = { resource: cancelAt, reason: errorText(error).slice(0, 4096) };
    } else {
      report.status = "failed";
      fail(error);
    }
  } finally {
    await close();
    clearTimeout(deadline);
    process.removeListener("SIGTERM", cancel);
    if (openPatched) {
      fs.promises.open = originalOpen;
      syncBuiltinESMExports();
    }
    report.cancelled = cancelled;
    if (cancelled && cancelAt === undefined)
      fail(new Error("sample deadline or cancellation reached"));
    report.counts.providerRequests = report.providerCalls.length;
    report.counts.producerOpens = producerOpenCount;
    if (costFixture) {
      report.taskRequests = costFixture.requests;
      report.taskCost = summarizeTaskRequests(
        costFixture.requests,
        report.status === "complete" && report.taskOutcome.diagnosticReachedProvider
          ? "success"
          : "failure",
      );
      report.counts.providerRequests = report.taskCost.requests;
    }
    report.resources = {
      processRssBytes: process.memoryUsage().rss,
      processPeakRssKiB: process.resourceUsage().maxRSS,
      scope: {
        kind: "sample-node-process",
        includesInProcessRuntimeAndWorkerThreads: true,
        includesDescendants: false,
        wholeProcessTree: false,
      },
    };
    process.exitCode = report.failures.length ? 1 : 0;
    try {
      writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", {
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      fail(new Error(`external report write: ${errorText(error)}`));
      process.exitCode = 1;
    }
    if (process.send) {
      await new Promise((resolve, reject) => {
        process.send({ kind: "result", report }, (error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      }).catch(fail);
      process.disconnect();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.versions.node, "22.23.2");
  assert.deepEqual(process.execArgv, ["--max-old-space-size=128"], "unreviewed sample arguments");
  assert.equal(process.argv.length, 2, "unexpected sample workload arguments");
  assert.equal(process.env["NODE_OPTIONS"] ?? "", "", "unreviewed sample Node options");
  assert.ok(
    typeof process.send === "function",
    "sample must be started by the selected workload test",
  );
  assert.equal(process.connected, true, "sample IPC must be connected");
  process.send({ kind: "ready", pid: process.pid });
  process.once("message", (message) => {
    if (message?.kind !== "run") throw new Error("missing parent workload admission");
    void run(message.cancelAt).catch((error) => {
      process.stderr.write(`${errorText(error).slice(0, 4096)}\n`);
      process.exitCode = 1;
      if (process.connected) process.disconnect();
    });
  });
}
