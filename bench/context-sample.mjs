import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

const shortFixture = Object.freeze({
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
export { shortFixture as fixture };
const corpusText = (label, bytes) => {
  const line = `${label} seed 343: amber cedar river stone.\n`;
  return line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes);
};
const corpus = {
  ...shortFixture,
  version: "context-multi-turn-v1",
  seed: 343,
  prior: Object.freeze([1, 2, 3].map((index) => corpusText(`Prior turn ${index}`, 4096))),
  priorAnswers: Object.freeze([1, 2, 3].map((index) => `Recorded prior turn ${index}.`)),
  paste: corpusText("Pasted project notes", 1536),
  diff:
    "--- a/example.txt\n+++ b/example.txt\n@@ -0,0 +1,32 @@\n" +
    Array.from(
      { length: 32 },
      (_, index) => `+ corpus seed 343 line ${index + 1}: amber cedar river stone.\n`,
    ).join(""),
  note: corpusText("Managed note", 8192),
  callId: "context-multi-turn-v1-call",
};
corpus.user = `${shortFixture.user}\n\nPasted text:\n${corpus.paste}\n\nDiff:\n${corpus.diff}`;
export const corpusFixture = Object.freeze(corpus);
export const expectedEvents = (fixture) => [
  ...(fixture.prior
    ? [1, 2, 3].flatMap((index) => ["submit-start", `request-${index}`, "terminal"])
    : []),
  "submit-start",
  `request-${fixture.prior ? 4 : 1}`,
  `request-${fixture.prior ? 5 : 2}`,
  "managed-read-observed",
  "terminal",
];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const event = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

const messageText = (item) =>
  typeof item.content === "string" ? item.content : item.content.map((part) => part.text).join("");

/** The runtime closes each request with one context message (date, cwd); it is not conversation. */
export const isRequestContext = (item) =>
  item.role === "user" && messageText(item).startsWith("[Context for this request");

function response(round, fixture, answer = fixture.answer) {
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
          content: [{ type: "output_text", text: answer }],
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
      text: answer,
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
  const fixture =
    process.env["SYPI_CONTEXT_CORPUS"] === corpusFixture.version ? corpusFixture : shortFixture;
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
    let priorIndex = -1;
    let finalRound = 0;
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      grants: [{ id: "context-read-grant", directory: "allowed", operations: ["read"] }],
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
          assert.ok(round <= (fixture.prior ? 5 : 2), "unexpected provider replay");
          report.events.push(`request-${round}`);
          report.requests.push({
            raw,
            utf8Bytes: Buffer.byteLength(raw, "utf8"),
            sha256: hash(raw),
            submitToEntryNs: (enteredAt - submittedAt).toString(),
          });
          assert.ok(raw.includes(fixture.instruction));
          assert.ok(raw.includes(fixture.skill));
          if (!fixture.prior) assert.ok(raw.includes(fixture.user));
          const body = JSON.parse(raw);
          assert.equal(body.model, "context-model");
          assert.ok(body.tools.some((tool) => tool.name === "read"));
          if (fixture.prior) {
            const messages = body.input.filter((item) => "role" in item && !isRequestContext(item));
            const expected = fixture.prior
              .slice(0, priorIndex < 0 ? 3 : priorIndex)
              .flatMap((user, index) => [
                { role: "user", content: user },
                { role: "assistant", content: fixture.priorAnswers[index] },
              ]);
            expected.push({
              role: "user",
              content: priorIndex < 0 ? fixture.user : fixture.prior[priorIndex],
            });
            assert.deepEqual(
              messages.map((item) => ({ role: item.role, content: messageText(item) })),
              expected,
            );
            if (priorIndex >= 0) return response(2, fixture, fixture.priorAnswers[priorIndex]);
          }
          finalRound++;
          const outputs = body.input.filter((item) => item.type === "function_call_output");
          assert.equal(outputs.length, finalRound === 1 ? 0 : 1);
          if (finalRound === 2) {
            const output = outputs[0];
            assert.equal(output.call_id, fixture.callId);
            const result = JSON.parse(output.output);
            assert.equal(result.status, "completed");
            assert.equal(result.operation, "read");
            assert.equal(result.text, fixture.note);
            report.readResult = result;
            report.events.push("managed-read-observed");
          }
          return response(finalRound, fixture);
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
    // A selected Skill is readable only through a profile grant, so take the starter read consent.
    const peer = createRemoteProfilePeer(connection);
    const created = await peer.createProfile("Context sample", "Review");
    assert.equal(created.status, "created");
    await peer.selectProfile(created.profile.id);
    await peer.selectProviderBinding(
      created.profile.id,
      "context-credential",
      "context-model-reference",
    );
    await peer.confirmStarter(await peer.getStarterOffer(created.profile.id));
    await peer.openDraft(created.profile.id);
    await peer.setSkillsSelection(created.profile.id, ["reader"]);
    assert.equal((await peer.saveDraft(created.profile.id)).status, "saved");
    const opened = await rpc("client.runtime.open", {});
    const profileId = opened.profile.id;
    assert.equal(profileId, created.profile.id);
    const projection = parseControlFrame(new TextEncoder().encode(opened.frame)).value;
    const initialExecution = projection.state.submissions.at(-1).execution;
    await rpc("client.profile.instructions.set", { profileId, text: fixture.instruction });
    assert.equal((await rpc("client.profile.save", { profileId })).result.status, "saved");
    let terminalResolve;
    unsubscribe = connection.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.session.terminal") {
        report.events.push("terminal");
        terminalResolve?.(notice.params);
      }
    });
    const submit = async (submissionId, text) => {
      const terminalPromise = new Promise((resolve, reject) => {
        terminalResolve = resolve;
        terminalReject = reject;
      });
      void terminalPromise.catch(() => undefined);
      report.events.push("submit-start");
      submittedAt = process.hrtime.bigint();
      const admitted = await rpc("client.session.submit", {
        sequenceId: submissionId,
        payload: { text },
        selectionRevision: (await rpc("client.runtime.open", {})).selectionRevision,
      });
      assert.equal(admitted.status, "admitted");
      const terminal = await terminalPromise;
      assert.equal(terminal.status, "completed");
      return terminal;
    };
    const currentExecution = async () => {
      const current = await rpc("client.runtime.open", {});
      assert.equal(current.profile.id, profileId);
      return parseControlFrame(new TextEncoder().encode(current.frame)).value.state.submissions.at(
        -1,
      ).execution;
    };
    report.priorTurns = [];
    report.corpusBytes = {
      prior: fixture.prior?.map((text) => Buffer.byteLength(text, "utf8")) ?? [],
      paste: Buffer.byteLength(fixture.paste ?? "", "utf8"),
      diff: Buffer.byteLength(fixture.diff ?? "", "utf8"),
      note: Buffer.byteLength(fixture.note, "utf8"),
      user: Buffer.byteLength(fixture.user, "utf8"),
    };
    if (fixture.prior) {
      for (const [index, text] of fixture.prior.entries()) {
        priorIndex = index;
        const execution = await currentExecution();
        const terminal = await submit(`context-prior-${index + 1}`, text);
        assert.equal(terminal.text, fixture.priorAnswers[index]);
        report.priorTurns.push({ execution, terminal });
      }
      priorIndex = -1;
    }
    const submissionId = `${fixture.version}-submission`;
    const finalExecution = fixture.prior ? await currentExecution() : initialExecution;
    report.terminal = await submit(submissionId, fixture.user);
    assert.equal(report.terminal.text, fixture.answer);
    assert.equal(report.requests.length, fixture.prior ? 5 : 2);
    report.contributors = await peer.getSessionContributors(
      report.terminal.identity.sessionId,
      submissionId,
    );
    assert.equal(report.contributors.status, "available");
    assert.equal(report.contributors.requests.length, 2);
    for (const request of report.contributors.requests) {
      assert.equal(request.status, "available");
      for (const kind of ["profile-instructions", "selected-skill", "user-message"])
        assert.equal(
          request.contributors.filter((entry) => entry.redacted.kind === kind).length,
          kind === "user-message" ? (fixture.prior?.length ?? 0) + 1 : 1,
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
    assert.deepEqual(report.events, expectedEvents(fixture));
    report.execution = finalExecution;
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
  assert.ok(typeof process.send === "function", "sample must be started by the workload parent");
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
