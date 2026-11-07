import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const runtimeRoot = new URL("../../dist/packages/runtime/src/", import.meta.url);
const protocolRoot = new URL("../../dist/packages/protocol/src/", import.meta.url);
const selection = Object.freeze({
  accountId: "dummy-account",
  apiKey: "dummy-secret",
  model: "dummy-model",
});
const requestId = "__sypi_file_loop_provider_round_1__";

async function compiled(root, path) {
  const url = new URL(path, root);
  assert.ok(
    existsSync(url),
    `Missing compiled SyPi module ${url.pathname}; prepare the canonical build with node scripts/build.mjs before running this consumer. No automatic build is attempted.`,
  );
  return import(url.href);
}

async function fixture(t, afterResult = async () => {}) {
  t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected network request"));
  const [
    { openJournal },
    { ProfileDraftCatalog },
    { RuntimeFileExecutionOwner },
    { createClientSubmitHandler, issueClientSelectionToken },
    { runAdmittedResponsesFileLoop },
    { encodeRpcRequest, parseRpcEnvelope },
  ] = await Promise.all([
    compiled(runtimeRoot, "storage/journal.js"),
    compiled(runtimeRoot, "profiles/drafts.js"),
    compiled(runtimeRoot, "sessions/file-execution.js"),
    compiled(runtimeRoot, "sessions/client-submit.js"),
    compiled(runtimeRoot, "agent/file-turn.js"),
    compiled(protocolRoot, "rpc-envelope.js"),
  ]);
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-stopped-context-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  let journal;
  const controllers = new Set();
  const pending = new Set();
  t.after(async () => {
    try {
      for (const controller of controllers) controller.abort();
      await bounded(Promise.allSettled(pending), "Owned turns did not settle; cleanup incomplete");
    } finally {
      await journal?.close();
    }
    rmSync(temporary, { recursive: true });
  });
  journal = await openJournal(join(temporary, "journal.sqlite"));
  const observedJournal = {
    build: journal.build,
    conversation: journal.conversation,
    children: journal.children,
    admit: (input) => journal.admit(input),
    recordIntent: (scope, effectId, operation) => journal.recordIntent(scope, effectId, operation),
    recordResult: async (scope, effectId, outcome) => {
      const receipt = await journal.recordResult(scope, effectId, outcome);
      await afterResult({ scope, effectId, outcome, receipt, journal });
      return receipt;
    },
    readSubmission: (scope) => journal.readSubmission(scope),
    discoverSubmissions: (identity, clientId) => journal.discoverSubmissions(identity, clientId),
    lastSequence: () => journal.lastSequence(),
    close: () => journal.close(),
  };
  const profiles = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "profile-a",
        {
          status: "available",
          definition: {
            id: "profile-a",
            displayName: "Stopped context",
            revision: "saved:1",
            sections: { appearance: { local: { theme: "day" } } },
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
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
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: workspace,
    policy: { grants: [] },
    profiles,
    journal: observedJournal,
    owner: {
      requestEdit: async () => assert.fail("No file approval belongs to this text consumer"),
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
  });
  let sequence = 0;
  return {
    journal,
    databasePath: join(temporary, "journal.sqlite"),
    controller() {
      const controller = new AbortController();
      controllers.add(controller);
      return controller;
    },
    async admit(sessionId, text, clientId = "client-a", historyId = "history-a") {
      const id = `submission-${++sequence}`;
      const execution = {
        profileId: "profile-a",
        runId: `run-${sequence}`,
        generation: `generation-${sequence}`,
        configRevision: "revision-a",
      };
      const submit = createClientSubmitHandler({
        runtime,
        trusted: {
          identity: { runtimeId: "runtime-a", historyId, sessionId },
          clientId,
          execution,
        },
      });
      const admitted = await submit(
        encodeRpcRequest("client.session.submit", `rpc-${id}`, {
          sequenceId: id,
          payload: { text },
          selectionRevision: issueClientSelectionToken({
            identity: { runtimeId: "runtime-a", historyId, sessionId },
            clientId,
            execution,
          }),
        }),
      );
      const envelope = parseRpcEnvelope(admitted.response);
      assert.equal(envelope.kind, "response");
      assert.ok(!("error" in envelope));
      assert.equal(envelope.result.status, "admitted");
      assert.ok(admitted.admitted);
      const queued = await journal.readQueue(admitted.admitted.admission.scope);
      assert.ok(queued);
      await journal.transitionQueue({
        scope: queued.scope,
        expectedVersion: queued.version,
        state: "running",
      });
      return admitted.admitted;
    },
    run(input) {
      const promise = runAdmittedResponsesFileLoop({
        selection,
        journal: observedJournal,
        maxModelRequests: 2,
        ...input,
      });
      pending.add(promise);
      void promise.then(
        () => pending.delete(promise),
        () => pending.delete(promise),
      );
      return promise;
    },
  };
}

function event(type, fields) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function completed(text, nativeCall = false) {
  const output = [
    {
      id: "message-a",
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text }],
    },
  ];
  if (nativeCall)
    output.push({
      id: "native-item",
      type: "function_call",
      call_id: "native-read",
      name: "read",
      arguments: '{"path":"not-granted.txt"}',
    });
  let body = "";
  for (const [output_index, item] of output.entries()) {
    body += event("response.output_item.added", { response_id: "response-a", output_index, item });
    if (item.type === "function_call")
      body += event("response.function_call_arguments.done", {
        response_id: "response-a",
        output_index,
        item_id: item.id,
        arguments: item.arguments,
      });
    body += event("response.output_item.done", { response_id: "response-a", output_index, item });
  }
  body += event("response.completed", {
    response_id: "response-a",
    response: {
      id: "response-a",
      status: "completed",
      output,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function bodyOf(url, init) {
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${selection.apiKey}`);
  const body = JSON.parse(init.body);
  assert.equal(body.model, selection.model);
  return body;
}

function barrier() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function bounded(promise, failure = "Provider synchronization") {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`${failure} exceeded 3000ms`)), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

void test(
  "known stopped Responses text permits explicit continuation without replay",
  { timeout: 80000 },
  async (t) => {
    let stopAfterReceipt;
    const f = await fixture(t, async ({ scope, effectId, outcome, receipt, journal }) => {
      if (!stopAfterReceipt) return;
      assert.equal(outcome, "completed");
      assert.equal(effectId, requestId);
      assert.equal(receipt.created, true);
      const stored = await journal.readSubmission(scope);
      assert.equal(stored.effects.length, 1);
      assert.equal(stored.effects[0].outcome, "completed");
      stopAfterReceipt.abort();
    });
    for (const [index, text, nativeCall] of [
      [0, "retained before Stop", false],
      [1, "", false],
      [2, "not a settled native continuation", true],
    ]) {
      const controller = f.controller();
      const admitted = await f.admit(`known-${index}`, "original user request");
      let requests = 0;
      const input = {
        admitted,
        signal: controller.signal,
        fetcher: async (url, init) => {
          requests++;
          assert.deepEqual(bodyOf(url, init).input, [
            { role: "user", content: "original user request" },
          ]);
          return completed(text, nativeCall);
        },
      };
      stopAfterReceipt = controller;
      const oldPromise = f.run(input);
      const stopped = await oldPromise;
      stopAfterReceipt = undefined;
      assert.equal(controller.signal.aborted, true);
      assert.equal(stopped.status, "stopped");
      assert.equal(stopped.toolResults.length, 0);
      assert.equal(f.run(input), oldPromise);
      const previous = await f.journal.readSubmission(admitted.admission.scope);
      const next = await f.admit(`known-${index}`, "continue explicitly");
      assert.notEqual(next.admission.scope.submissionId, admitted.admission.scope.submissionId);
      let nextRequests = 0;
      const continued = await f.run({
        admitted: next,
        fetcher: async (url, init) => {
          nextRequests++;
          assert.deepEqual(bodyOf(url, init).input, [
            { role: "user", content: "original user request" },
            ...(text.length > 0 ? [{ role: "assistant", content: text }] : []),
            { role: "user", content: "continue explicitly" },
          ]);
          return completed("continued safely");
        },
      });
      assert.equal(continued.status, "completed");
      assert.equal(continued.text, "continued safely");
      assert.equal(nextRequests, 1);
      assert.equal(requests, 1);
      assert.deepEqual(await f.journal.readSubmission(admitted.admission.scope), previous);
      const other = await f.admit(`known-${index}`, "different binding", "client-other");
      let otherRequests = 0;
      const crossBinding = await f.run({
        admitted: other,
        selection: { ...selection, accountId: "other-account" },
        fetcher: async () => {
          otherRequests++;
          return completed("other binding reply");
        },
      });
      // Retained text stays bound to the account that received it; nothing retained, nothing bound.
      if (text.length > 0) {
        assert.equal(crossBinding.status, "context-unavailable");
        assert.equal(otherRequests, 0);
      } else {
        assert.equal(crossBinding.status, "completed");
        assert.equal(otherRequests, 1);
      }
    }
  },
);

void test(
  "unknown stopped Responses keeps its receipt and continues without replay",
  { timeout: 80000 },
  async (t) => {
    const f = await fixture(t);
    const controller = f.controller();
    const progressed = barrier();
    const admitted = await f.admit("unknown", "original unknown user request");
    let requests = 0;
    const input = {
      admitted,
      signal: controller.signal,
      onProgress: (text) => {
        if (text === "partial unknown reply") progressed.resolve();
      },
      fetcher: async (url, init) => {
        requests++;
        bodyOf(url, init);
        const stream = new ReadableStream({
          start(streamController) {
            streamController.enqueue(
              new TextEncoder().encode(
                event("response.output_item.added", {
                  response_id: "unknown-response",
                  output_index: 0,
                  item: { id: "unknown-message", type: "message", role: "assistant", content: [] },
                }) +
                  event("response.output_text.delta", {
                    response_id: "unknown-response",
                    output_index: 0,
                    content_index: 0,
                    item_id: "unknown-message",
                    delta: "partial unknown reply",
                  }),
              ),
            );
            init.signal.addEventListener(
              "abort",
              () => streamController.error(new Error("Interrupted held provider stream")),
              { once: true },
            );
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      },
    };
    const oldPromise = f.run(input);
    await bounded(progressed.promise);
    controller.abort();
    const stopped = await bounded(oldPromise);
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.responses[0].status, "unknown");
    assert.equal(stopped.responses[0].text, "partial unknown reply");
    const previous = await f.journal.readSubmission(admitted.admission.scope);
    assert.equal(previous.recovery, "outcome-unknown");
    assert.equal(previous.effects.length, 1);
    assert.equal(previous.effects[0].outcome, null);
    assert.equal(f.run(input), oldPromise);
    const next = await f.admit("unknown", "do not replay");
    let nextRequests = 0;
    const continued = await f.run({
      admitted: next,
      fetcher: async (url, init) => {
        nextRequests++;
        assert.deepEqual(bodyOf(url, init).input, [
          { role: "user", content: "original unknown user request" },
          { role: "assistant", content: "partial unknown reply" },
          { role: "user", content: "do not replay" },
        ]);
        return completed("continued after Stop");
      },
    });
    assert.equal(continued.status, "completed");
    assert.equal(nextRequests, 1);
    assert.deepEqual(await f.journal.readSubmission(admitted.admission.scope), previous);
    assert.equal(requests, 1);
    for (const [sessionId, historyId] of [
      ["independent", "history-a"],
      ["unknown", "history-other"],
    ]) {
      const independent = await f.admit(
        sessionId,
        "independent user request",
        "independent-client",
        historyId,
      );
      const control = await f.run({
        admitted: independent,
        fetcher: async (url, init) => {
          assert.deepEqual(bodyOf(url, init).input, [
            { role: "user", content: "independent user request" },
          ]);
          return completed("independent reply");
        },
      });
      assert.equal(control.status, "completed");
      assert.equal(control.text, "independent reply");
    }
  },
);

void test(
  "stopped display projection reads only original owned records",
  { timeout: 80000 },
  async (t) => {
    let controller;
    const f = await fixture(t, async ({ outcome }) => {
      assert.equal(outcome, "completed");
      controller.abort();
    });
    controller = f.controller();
    const admitted = await f.admit("display", "original display request");
    const stopped = await f.run({
      admitted,
      signal: controller.signal,
      fetcher: async (url, init) => {
        bodyOf(url, init);
        return completed("original stopped display text");
      },
    });
    assert.equal(stopped.status, "stopped");
    const scope = { ...admitted.admission.scope, profileId: admitted.admission.profileId };
    const before = await f.journal.readSubmission(admitted.admission.scope);
    const sequence = await f.journal.lastSequence();
    assert.equal(
      await f.journal.conversation.readLatestAssistantText(scope),
      "original stopped display text",
    );
    assert.equal(
      await f.journal.conversation.readLatestAssistantText({ ...scope, clientId: "other-client" }),
      undefined,
    );
    assert.equal(
      await f.journal.conversation.readLatestAssistantText({
        ...scope,
        submissionId: "other-submission",
      }),
      undefined,
    );
    await assert.rejects(
      f.journal.conversation.readLatestAssistantText({ ...scope, profileId: "other-profile" }),
    );
    assert.equal(await f.journal.lastSequence(), sequence);
    assert.deepEqual(await f.journal.readSubmission(admitted.admission.scope), before);
    await f.journal.close();
    const { openJournal } = await compiled(runtimeRoot, "storage/journal.js");
    const reopened = await openJournal(f.databasePath);
    try {
      assert.equal(
        await reopened.conversation.readLatestAssistantText(scope),
        "original stopped display text",
      );
      assert.equal(await reopened.lastSequence(), sequence);
      assert.deepEqual(await reopened.readSubmission(admitted.admission.scope), before);
    } finally {
      await reopened.close();
    }
  },
);
