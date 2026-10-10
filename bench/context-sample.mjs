import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

export const fixture = Object.freeze({
  version: "context-read-v1",
  seed: 342,
  instruction: "Use the selected reader Skill and read the permitted note once.",
  skill: "Read allowed/note.txt without changing it.",
  user: "Read the permitted note and report its fixed contents.",
  note: "Synthetic context corpus v1. Seed 342. The marker is amber.\n",
  answer: "The marker is amber.",
  path: "allowed/note.txt",
  callId: "context-read-v1-call",
});
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const event = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

function response(round) {
  const item =
    round === 1
      ? {
          id: "context-read-item",
          type: "function_call",
          call_id: fixture.callId,
          name: "read",
          arguments: JSON.stringify({ path: fixture.path }),
        }
      : {
          id: "context-answer",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: fixture.answer }],
        };
  let body = event("response.output_item.added", {
    response_id: "context-response",
    output_index: 0,
    item:
      round === 1
        ? { ...item, arguments: "" }
        : { id: item.id, type: "message", role: "assistant", content: [] },
  });
  if (round === 1) {
    body += event("response.function_call_arguments.delta", {
      response_id: "context-response",
      output_index: 0,
      item_id: item.id,
      delta: item.arguments,
    });
    body += event("response.function_call_arguments.done", {
      response_id: "context-response",
      output_index: 0,
      item_id: item.id,
      arguments: item.arguments,
    });
  } else {
    body += event("response.output_text.done", {
      response_id: "context-response",
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      text: fixture.answer,
    });
  }
  body += event("response.output_item.done", {
    response_id: "context-response",
    output_index: 0,
    item,
  });
  body += event("response.completed", {
    response_id: "context-response",
    response: { id: "context-response", status: "completed", output: [item] },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

async function run() {
  const root = process.env["SYPI_PACKED_ROOT"];
  const directory = process.env["SYPI_CONTEXT_DIRECTORY"];
  assert.ok(root && isAbsolute(root));
  assert.ok(directory && isAbsolute(directory));
  const load = (path) => import(pathToFileURL(join(root, "dist/packages", path)).href);
  const report = {
    fixture,
    pid: process.pid,
    failures: [],
    requests: [],
    events: [],
    cleanup: { connectionClosed: false, applicationClosed: false },
  };
  let application, connection, unsubscribe;
  let cancelled = false,
    terminalReject;
  const cancel = () => {
    cancelled = true;
    terminalReject?.(new Error("sample cancelled"));
    if (connection) void close();
  };
  process.on("SIGTERM", cancel);
  process.on("message", (message) => {
    if (message?.kind === "cancel") cancel();
  });
  let closing;
  const close = () =>
    (closing ??= (async () => {
      unsubscribe?.();
      if (connection) {
        try {
          await connection.close();
          report.cleanup.connectionClosed = true;
        } catch (error) {
          report.failures.push(`connection close: ${error.message}`);
        }
      }
      if (application) {
        try {
          await application.close();
          report.cleanup.applicationClosed = true;
        } catch (error) {
          report.failures.push(`application close: ${error.message}`);
        }
      }
    })());
  const deadline = setTimeout(cancel, 7000);
  try {
    const [
      { startPrivateRuntimeApplication },
      { connectPrivateLocalService },
      { createRemoteProfilePeer },
      { encodeRpcRequest, parseRpcEnvelope },
      { parseControlFrame },
    ] = await Promise.all([
      load("runtime/src/service/application.js"),
      load("client/src/local-connection.js"),
      load("client/src/remote-profile-peer.js"),
      load("protocol/src/rpc-envelope.js"),
      load("protocol/src/session-contract.js"),
    ]);
    assert.equal(cancelled, false, "sample cancelled before bootstrap");
    const stateDirectory = join(directory, "state");
    const workspaceDirectory = join(directory, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(join(workspaceDirectory, "allowed/reader"), { recursive: true, mode: 0o700 });
    writeFileSync(join(workspaceDirectory, fixture.path), fixture.note);
    writeFileSync(
      join(workspaceDirectory, "allowed/reader/SKILL.md"),
      `---\nname: reader\ndescription: Fixed synthetic context reader\n---\n${fixture.skill}\n`,
    );
    let submittedAt;
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      grants: [{ id: "context-read-grant", directory: "allowed", operations: ["read"] }],
      selectedSkillIds: ["reader"],
      provider: {
        kind: "responses",
        label: "Synthetic context transport",
        credentialReference: "context-credential",
        modelReference: "context-model-reference",
        selection: {
          accountId: "context-account",
          apiKey: "synthetic-context-key",
          model: "context-model",
        },
        fetcher: async (_url, init) => {
          const enteredAt = process.hrtime.bigint();
          assert.equal(typeof init?.body, "string");
          assert.ok(submittedAt !== undefined);
          const raw = init.body;
          const round = report.requests.length + 1;
          assert.ok(round <= 2, "unexpected provider replay");
          report.events.push(`request-${round}`);
          report.requests.push({
            raw,
            utf8Bytes: Buffer.byteLength(raw, "utf8"),
            sha256: hash(raw),
            submitToEntryNs: (enteredAt - submittedAt).toString(),
          });
          assert.ok(raw.includes(fixture.instruction));
          assert.ok(raw.includes(fixture.skill));
          assert.ok(raw.includes(fixture.user));
          const body = JSON.parse(raw);
          assert.equal(body.model, "context-model");
          assert.ok(body.tools.some((tool) => tool.name === "read"));
          const outputs = body.input.filter((item) => item.type === "function_call_output");
          assert.equal(outputs.length, round === 1 ? 0 : 1);
          if (round === 2) {
            const output = outputs[0];
            assert.equal(output.call_id, fixture.callId);
            const result = JSON.parse(output.output);
            assert.equal(result.status, "completed");
            assert.equal(result.operation, "read");
            assert.equal(result.text, fixture.note);
            report.readResult = result;
            report.events.push("managed-read-observed");
          }
          return response(round);
        },
      },
    });
    assert.equal(cancelled, false, "sample cancelled during bootstrap");
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    assert.equal(cancelled, false, "sample cancelled during connection");
    let id = 0;
    const rpc = async (method, params) => {
      const value = parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, `context-${++id}`, params)),
      );
      assert.equal(value.kind, "response");
      assert.equal("error" in value, false, JSON.stringify(value));
      return value.result;
    };
    const opened = await rpc("client.runtime.open", {});
    const profileId = opened.profile.id;
    const projection = parseControlFrame(new TextEncoder().encode(opened.frame)).value;
    const execution = projection.state.submissions.at(-1).execution;
    await rpc("client.profile.instructions.set", { profileId, text: fixture.instruction });
    assert.equal((await rpc("client.profile.save", { profileId })).result.status, "saved");
    let terminalResolve;
    const terminalPromise = new Promise((resolve, reject) => {
      terminalResolve = resolve;
      terminalReject = reject;
    });
    void terminalPromise.catch(() => undefined);
    unsubscribe = connection.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.session.terminal") {
        report.events.push("terminal");
        terminalResolve(notice.params);
      }
    });
    const submissionId = "context-read-v1-submission";
    report.events.push("submit-start");
    submittedAt = process.hrtime.bigint();
    const admitted = await rpc("client.session.submit", {
      sequenceId: submissionId,
      payload: { text: fixture.user },
      execution,
    });
    assert.equal(admitted.status, "admitted");
    report.terminal = await terminalPromise;
    assert.equal(report.terminal.status, "completed");
    assert.equal(report.terminal.text, fixture.answer);
    assert.equal(report.requests.length, 2);
    report.contributors = await createRemoteProfilePeer(connection).getSessionContributors(
      profileId,
      submissionId,
    );
    assert.equal(report.contributors.status, "available");
    assert.equal(report.contributors.requests.length, 2);
    for (const request of report.contributors.requests) {
      assert.equal(request.status, "available");
      for (const kind of ["profile-instructions", "selected-skill", "user-message"])
        assert.equal(
          request.contributors.filter((entry) => entry.redacted.kind === kind).length,
          1,
        );
    }
    assert.equal(
      report.contributors.requests[1].contributors.filter(
        (entry) => entry.redacted.kind === "tool-result",
      ).length,
      1,
    );
    report.noteAfter = readFileSync(join(workspaceDirectory, fixture.path), "utf8");
    assert.equal(report.noteAfter, fixture.note);
    assert.deepEqual(report.events, [
      "submit-start",
      "request-1",
      "request-2",
      "managed-read-observed",
      "terminal",
    ]);
    report.execution = execution;
  } catch (error) {
    report.failures.push(error instanceof Error ? error.message : String(error));
  } finally {
    await close();
    clearTimeout(deadline);
    if (cancelled) report.failures.push("sample deadline or cancellation reached");
    report.resources = {
      rssBytes: process.memoryUsage().rss,
      peakRssKiB: process.resourceUsage().maxRSS,
      scope:
        "RSS bytes at post-close observation; peak RSS KiB (1024 bytes), child lifetime through observation including bootstrap and worker threads; excludes descendants",
    };
    process.exitCode = report.failures.length ? 1 : 0;
    await new Promise((resolve, reject) =>
      process.send({ kind: "result", report }, (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      }),
    );
    process.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.versions.node, "22.23.2");
  assert.ok(process.send, "sample must be started by the workload parent");
  process.send({ kind: "ready", pid: process.pid });
  process.once("message", (message) => {
    if (message?.kind !== "run") throw new Error("missing parent admission");
    void run().catch((error) => {
      process.stderr.write(String(error.message).slice(0, 4096) + "\n");
      process.exitCode = 1;
      if (process.connected) process.disconnect();
    });
  });
}
