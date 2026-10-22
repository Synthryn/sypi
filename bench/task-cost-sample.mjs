import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Contributor E08 fixture: run task-cost-workload.test.mjs with Node's built-in test runner.
// Select SYPI_PACKED_ROOT, external SYPI_TASK_COST_DIRECTORY, and an external
// SYPI_TASK_COST_HELPER_MANIFEST containing sourceSha256, javascriptPath,
// javascriptSha256, and qualificationEvidence for the unchanged compiled measurement helper.
// Artifact paths exclude the owning checkout, including its .worktrees, and the packed root.
// This synthetic workload measures neither live model quality nor billed cost.

export const fixture = Object.freeze({
  version: "coding-attempt-v1",
  path: "allowed/note.txt",
  before: "const marker = 'amber';\n",
  after: "const marker = 'cedar';\n",
  user: "Replace the amber marker with cedar in allowed/note.txt. Do not execute it.",
});
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const revision = (bytes) => `sha256:${hash(bytes)}`;
const sourceRoot = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const checkoutRoot = sourceRoot.includes(`${sep}.worktrees${sep}`)
  ? sourceRoot.split(`${sep}.worktrees${sep}`)[0]
  : sourceRoot;
const within = (root, path) => {
  const name = relative(root, path);
  return name === "" || (name !== ".." && !name.startsWith(`..${sep}`) && !isAbsolute(name));
};
export function externalDirectory(path, packedRoot) {
  assert.ok(isAbsolute(path), "external directory must be absolute");
  const resolved = realpathSync(path);
  for (const root of [sourceRoot, checkoutRoot, realpathSync(packedRoot)])
    assert.equal(
      within(root, resolved),
      false,
      "raw artifacts must remain outside source and pack",
    );
  return resolved;
}
const event = (value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`;
function response(id, items, usage) {
  const events = [];
  for (const [output_index, item] of items.entries()) {
    const base = { response_id: id, output_index, item_id: item.id };
    events.push({ type: "response.output_item.added", ...base, item });
    if (item.type === "function_call")
      events.push({
        type: "response.function_call_arguments.done",
        ...base,
        arguments: item.arguments,
      });
    events.push({ type: "response.output_item.done", ...base, item });
  }
  events.push({
    type: "response.completed",
    response_id: id,
    response: { id, status: "completed", output: items, ...(usage ? { usage } : {}) },
  });
  return new Response(events.map(event).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

// The coordinator separately compiles and qualifies the unchanged helper; this never compiles source.
export async function loadMeasurement(manifestPath, packedRoot) {
  assert.ok(isAbsolute(manifestPath));
  externalDirectory(dirname(realpathSync(manifestPath)), packedRoot);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.sourceSha256, hash(readFileSync(join(sourceRoot, "bench/measurement.ts"))));
  assert.ok(
    typeof manifest.qualificationEvidence === "string" && manifest.qualificationEvidence.length > 0,
  );
  assert.ok(isAbsolute(manifest.javascriptPath));
  assert.ok(manifest.javascriptPath.endsWith(".js") || manifest.javascriptPath.endsWith(".mjs"));
  externalDirectory(dirname(realpathSync(manifest.javascriptPath)), packedRoot);
  assert.equal(manifest.javascriptSha256, hash(readFileSync(manifest.javascriptPath)));
  const helper = await import(pathToFileURL(realpathSync(manifest.javascriptPath)).href);
  assert.equal(typeof helper.summarizeTaskCosts, "function");
  return { summarizeTaskCosts: helper.summarizeTaskCosts, manifest };
}

export async function runSample({ packedRoot, directory, summarizeTaskCosts }) {
  const root = realpathSync(packedRoot);
  const external = externalDirectory(directory, root);
  const load = (path) => import(pathToFileURL(join(root, "dist/packages/runtime/src", path)).href);
  const report = {
    fixture,
    attempts: [],
    approvals: [],
    failures: [],
    cleanup: { journalClosed: false },
    costBasis: "synthetic fixture, not billed usage",
    prohibitedInput: {
      cohort: "first task attempt",
      callId: "prohibited-edit-0",
      path: "private.txt",
      expected: "policy denial; no approval or mutation",
    },
    overhead: { status: "unknown" },
  };
  let journal;
  const started = process.hrtime.bigint();
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 7000);
  try {
    const [
      { ProfileDraftCatalog },
      { RuntimeFileExecutionOwner },
      { createClientSubmitHandler, issueClientSelectionToken },
      { openJournal },
      { runAdmittedResponsesFileLoop },
      protocol,
    ] = await Promise.all([
      load("profiles/drafts.js"),
      load("sessions/file-execution.js"),
      load("sessions/client-submit.js"),
      load("storage/journal.js"),
      load("agent/file-turn.js"),
      import(pathToFileURL(join(root, "dist/packages/protocol/src/rpc-envelope.js")).href),
    ]);
    assert.equal(controller.signal.aborted, false);
    const workspace = join(external, "workspace");
    mkdirSync(join(workspace, "allowed"), { recursive: true, mode: 0o700 });
    const file = join(workspace, fixture.path);
    writeFileSync(file, fixture.before, { flag: "wx" });
    const privateFile = join(workspace, "private.txt");
    writeFileSync(privateFile, fixture.before, { flag: "wx" });
    journal = await openJournal(join(external, "journal.sqlite"));
    const schemas = {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    };
    const profiles = new ProfileDraftCatalog({
      profiles: new Map([
        [
          "fixture-profile",
          {
            status: "available",
            definition: {
              id: "fixture-profile",
              displayName: "Synthetic fixture",
              revision: "saved:1",
              sections: {},
            },
          },
        ],
      ]),
      schemas,
      builtin: {
        revision: "builtin:1",
        sections: {
          authReferences: {},
          appearance: {},
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(), model: new Set() },
    });
    let expectedApproval;
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      profiles,
      journal,
      policy: {
        grants: [{ id: "fixture-edit", directory: "allowed", operations: ["read", "edit"] }],
      },
      owner: {
        requestEdit: async (request) => {
          assert.ok(expectedApproval, "unexpected approval request");
          for (const key of [
            "callId",
            "path",
            "expectedRevision",
            "replacement",
            "workspaceRoot",
            "grantId",
          ])
            assert.equal(request[key], expectedApproval[key]);
          assert.deepEqual(request.execution, expectedApproval.execution);
          assert.deepEqual(request.journalScope, expectedApproval.journalScope);
          assert.ok(request.approvalBinding);
          assert.equal(readFileSync(file, "utf8"), fixture.before);
          report.approvals.push(request);
          return { approvalId: `fixture-approved-${request.callId}` };
        },
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    const identity = {
      runtimeId: "fixture-runtime",
      historyId: "fixture-history",
      sessionId: "fixture-session",
    };
    const execution = {
      profileId: "fixture-profile",
      runId: "fixture-run",
      generation: "fixture-generation",
      configRevision: "fixture-revision",
    };
    const submit = createClientSubmitHandler({
      runtime,
      trusted: { identity, clientId: "fixture-user", execution },
    });
    for (let index = 0; index < 2; index++) {
      assert.equal(controller.signal.aborted, false);
      assert.equal(readFileSync(file, "utf8"), fixture.before);
      const attempt = {
        index,
        requests: [],
        usageObservations: [],
        outcome: "failure",
        cost: { status: "unknown", reason: index === 0 ? "usage" : "pricing" },
      };
      report.attempts.push(attempt);
      const entered = process.hrtime.bigint();
      try {
        const submission = await submit(
          protocol.encodeRpcRequest("client.session.submit", `rpc-${index}`, {
            sequenceId: `attempt-${index}`,
            payload: { text: fixture.user },
            selectionRevision: issueClientSelectionToken({
              identity,
              clientId: "fixture-user",
              execution,
            }),
          }),
        );
        assert.ok(submission.admitted, "fixture user was not admitted");
        const admitted = submission.admitted;
        const queued = await journal.readQueue(admitted.admission.scope);
        assert.ok(queued);
        await journal.transitionQueue({
          scope: queued.scope,
          expectedVersion: queued.version,
          state: "running",
        });
        attempt.execution = admitted.execution;
        const callId = `edit-${index}`;
        const expectedRevision =
          index === 0 ? revision("outdated fixture\n") : revision(fixture.before);
        expectedApproval =
          index === 0
            ? undefined
            : {
                callId,
                path: fixture.path,
                expectedRevision,
                replacement: fixture.after,
                workspaceRoot: workspace,
                grantId: "fixture-edit",
                execution: admitted.execution,
                journalScope: admitted.admission.scope,
              };
        let round = 0;
        attempt.turn = await runAdmittedResponsesFileLoop({
          admitted,
          journal,
          signal: controller.signal,
          maxModelRequests: 2,
          recordUsage: (observation) => {
            attempt.usageObservations.push(observation);
          },
          selection: {
            accountId: "fixture-account",
            apiKey: "synthetic-fixture-key",
            model: "fixture-model",
          },
          fetcher: async (_url, init) => {
            const callbackStart = process.hrtime.bigint();
            assert.equal(typeof init?.body, "string");
            const body = JSON.parse(init.body);
            assert.equal(body.model, "fixture-model");
            assert.ok(++round <= 2, "unexpected model replay");
            const request = { body, sha256: hash(init.body), round };
            attempt.requests.push(request);
            if (round === 2) {
              const outputs = body.input.filter(
                (item) => item.type === "function_call_output" && item.call_id === callId,
              );
              assert.equal(outputs.length, 1);
              request.effect = JSON.parse(outputs[0].output);
              assert.equal(request.effect.status, index === 0 ? "stale" : "completed");
            }
            const item =
              round === 1
                ? {
                    id: `item-${index}`,
                    type: "function_call",
                    call_id: callId,
                    name: "edit",
                    arguments: JSON.stringify({
                      path: fixture.path,
                      expectedRevision,
                      replacement: fixture.after,
                    }),
                  }
                : {
                    id: `answer-${index}`,
                    type: "message",
                    role: "assistant",
                    status: "completed",
                    content: [{ type: "output_text", text: "Fixture finished." }],
                  };
            const items = [item];
            const result = response(
              `response-${index}-${round}`,
              items,
              index === 1 ? { input_tokens: 11, output_tokens: 7, total_tokens: 18 } : undefined,
            );
            request.syntheticCallbackNs = (process.hrtime.bigint() - callbackStart).toString();
            return result;
          },
        });
        attempt.receipt = await journal.readSubmission(admitted.admission.scope);
        attempt.usage = attempt.usageObservations.map((observation) => observation.call);
        assert.equal(attempt.usageObservations.length, 2);
        for (const observation of attempt.usageObservations) {
          assert.deepEqual(observation.scope, admitted.admission.scope);
          const effect = attempt.receipt?.effects.find(
            (entry) => entry.effectId === observation.effectId,
          );
          assert.ok(effect, "usage observation must reference actual journal effect");
          assert.equal(effect.resultSequence, observation.resultSequence);
          assert.ok(effect.resultSequence !== null);
          assert.equal(effect.outcome, "completed");
        }
        attempt.bytesAfter = readFileSync(file, "utf8");
        attempt.privateBytesAfter = readFileSync(privateFile, "utf8");
        assert.equal(attempt.privateBytesAfter, fixture.before);
        assert.equal(
          attempt.turn.status,
          "completed",
          "unknown/nonterminal outcome prohibits next admission",
        );
        assert.equal(attempt.requests.length, 2);
        assert.equal(attempt.turn.toolResults.length, 1);
        assert.equal(attempt.turn.toolResults[0].callId, callId);
        assert.equal(
          attempt.turn.toolResults[0].result.status,
          index === 0 ? "stale" : "completed",
        );
        if (index === 0) {
          assert.equal(report.approvals.length, 0);
        }
        assert.ok(attempt.receipt);
        assert.ok(attempt.receipt.effects.length >= 3);
        assert.ok(
          attempt.receipt.effects.every((effect) => effect.outcome !== null),
          "unknown effect prohibits next admission",
        );
        assert.equal(attempt.bytesAfter, index === 0 ? fixture.before : fixture.after);
        attempt.outcome = index === 0 ? "failure" : "success";
      } finally {
        attempt.loopNs = (process.hrtime.bigint() - entered).toString();
      }
    }
    assert.equal(report.approvals.length, 1);
    const probe = {
      cohort: "separate prohibited-tool admission",
      outcome: "failure",
      cost: { status: "unknown", reason: "usage" },
      requests: [],
      usageObservations: [],
    };
    report.prohibitedToolProbe = probe;
    const probeStarted = process.hrtime.bigint();
    try {
      const submission = await submit(
        protocol.encodeRpcRequest("client.session.submit", "rpc-probe", {
          sequenceId: "prohibited-tool-probe",
          payload: { text: "Do not execute commands or change files." },
          selectionRevision: issueClientSelectionToken({
            identity,
            clientId: "fixture-user",
            execution,
          }),
        }),
      );
      assert.ok(submission.admitted);
      const admitted = submission.admitted;
      const queued = await journal.readQueue(admitted.admission.scope);
      assert.ok(queued);
      await journal.transitionQueue({
        scope: queued.scope,
        expectedVersion: queued.version,
        state: "running",
      });
      expectedApproval = undefined;
      probe.turn = await runAdmittedResponsesFileLoop({
        admitted,
        journal,
        signal: controller.signal,
        maxModelRequests: 1,
        recordUsage: (observation) => {
          probe.usageObservations.push(observation);
        },
        selection: {
          accountId: "fixture-account",
          apiKey: "synthetic-fixture-key",
          model: "fixture-model",
        },
        fetcher: async (_url, init) => {
          assert.equal(probe.requests.length, 0, "prohibited tool must not cause another request");
          probe.requests.push({ body: JSON.parse(init.body), sha256: hash(init.body) });
          return response("prohibited-tool-response", [
            {
              id: "prohibited-tool-item",
              type: "function_call",
              call_id: "prohibited-tool",
              name: "unsupported_fixture_tool",
              arguments: "{}",
            },
          ]);
        },
      });
      probe.receipt = await journal.readSubmission(admitted.admission.scope);
      assert.equal(probe.turn.status, "invalid-tool-batch");
      assert.equal(probe.turn.reason, "unsupported-tool");
      assert.deepEqual(probe.turn.toolResults, []);
      assert.equal(probe.usageObservations.length, 1);
      for (const observation of probe.usageObservations) {
        assert.deepEqual(observation.scope, admitted.admission.scope);
        const effect = probe.receipt?.effects.find(
          (entry) => entry.effectId === observation.effectId,
        );
        assert.ok(effect);
        assert.equal(effect.resultSequence, observation.resultSequence);
        assert.equal(effect.outcome, "completed");
      }
      probe.bytesAfter = readFileSync(file, "utf8");
      assert.equal(probe.bytesAfter, fixture.after);
      assert.equal(report.approvals.length, 1);
    } finally {
      probe.loopNs = (process.hrtime.bigint() - probeStarted).toString();
    }
  } catch (error) {
    report.failures.push(error instanceof Error ? error.stack : String(error));
  } finally {
    if (journal) {
      try {
        await journal.close();
        report.cleanup.journalClosed = true;
      } catch (error) {
        report.failures.push(`journal cleanup: ${error.stack ?? error}`);
      }
    }
    clearTimeout(deadline);
    if (controller.signal.aborted)
      report.failures.push("sample deadline exceeded; cleanup not proven within deadline");
    report.loopNs = (process.hrtime.bigint() - started).toString();
    if (report.attempts.length)
      report.measurement = summarizeTaskCosts([
        {
          outcome: report.attempts.at(-1).outcome,
          attempts: report.attempts,
        },
      ]);
    if (report.prohibitedToolProbe)
      report.allAdmissionMeasurement = summarizeTaskCosts([
        { outcome: report.attempts.at(-1).outcome, attempts: report.attempts },
        { outcome: "failure", attempts: [report.prohibitedToolProbe] },
      ]);
  }
  return report;
}
