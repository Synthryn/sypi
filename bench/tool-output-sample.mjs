import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import fs, { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

const CASE = "packed tool-output workflow retrieves bounded original ranges without replay";
const GRANT_ID = "e06-tool-output-read-grant";
const SUBMISSION_ID = "e06-tool-output-read";
const CALL_ID = "e06-tool-output-read-once";
const OUTPUT_BYTES = 32_768;
const line = "E06 tool output seed 376: é retained; range marker amber.\n";
const lineBytes = Buffer.byteLength(line, "utf8");
const note =
  line.repeat(Math.floor(OUTPUT_BYTES / lineBytes)) + "x".repeat(OUTPUT_BYTES % lineBytes);
const fixture = Object.freeze({
  version: "e06-tool-output-v1",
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

function providerResponse(round) {
  const responseId = `e06-tool-output-response-${round}`;
  const item =
    round === 1
      ? {
          id: `${responseId}-call`,
          type: "function_call",
          call_id: CALL_ID,
          name: "read",
          arguments: JSON.stringify({ path: fixture.path }),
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
    item:
      round === 1
        ? { ...item, arguments: "" }
        : { id: item.id, type: "message", role: "assistant", content: [] },
  });
  if (round === 1) {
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
    response: { id: responseId, status: "completed", output: [item] },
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
      billing: { status: "unknown", reason: "synthetic provider emits no usage or price evidence" },
    },
  };
  let application, connection, journal, unsubscribe;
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
          const enteredAt = now();
          assert.equal(typeof init?.body, "string");
          assert.ok(submittedAt !== undefined, "provider called before workload submission");
          const round = report.providerCalls.length + 1;
          assert.ok(round <= 2, "unexpected provider replay");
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
          } else {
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
            assert.equal(readResult.text, note);
            report.events.push("large-read-result-observed");
          }
          report.providerCalls.push({
            round,
            requestBytes: Buffer.byteLength(raw, "utf8"),
            requestSha256: hash(Buffer.from(raw, "utf8")),
            submitToEntryNs: duration(submittedAt, enteredAt),
          });
          if (round === 1)
            report.timingsNs.submitToFirstProviderEntry = duration(submittedAt, enteredAt);
          const builtAt = now();
          const result = providerResponse(round);
          report.timingsNs.providerFixtureConstruction.push(duration(builtAt));
          return result;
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
    unsubscribe = connection.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== "runtime.session.terminal")
        return;
      if (envelope.params.submissionId === SUBMISSION_ID) {
        report.events.push("terminal");
        terminalResolve(envelope.params);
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
    assert.equal(completed.status, "completed");
    assert.deepEqual(completed.identity, identity);
    assert.equal(completed.text, fixture.answer);
    assert.equal(report.providerCalls.length, 2);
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
    assert.equal(previewBefore.origin.grantId, GRANT_ID);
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
