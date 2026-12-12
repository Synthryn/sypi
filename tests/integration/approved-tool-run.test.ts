import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, vi } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeCommandApproval } from "../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { privateRuntimeCommandResult } from "../../packages/client/src/remote-profile-peer/command-wire.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../packages/runtime/src/service/application.ts";
import * as journalModule from "../../packages/runtime/src/storage/journal.ts";

function response(id: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [index, item] of output.entries()) {
    events.push({ type: "response.output_item.added", response_id: id, output_index: index, item });
    if (item["type"] === "function_call") {
      events.push({
        type: "response.function_call_arguments.done",
        response_id: id,
        output_index: index,
        item_id: item["id"],
        arguments: item["arguments"],
      });
    }
    events.push({ type: "response.output_item.done", response_id: id, output_index: index, item });
  }
  events.push({
    type: "response.completed",
    response_id: id,
    response: { id, status: "completed", output },
  });
  return new Response(
    events
      .map((event) => {
        assert.equal(typeof event["type"], "string");
        return `event: ${event["type"] as string}\ndata: ${JSON.stringify(event)}\n\n`;
      })
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

interface NotificationObserver {
  next(method: string): Promise<unknown>;
  close(): void;
}

function notifications(connection: PrivateLocalConnection): NotificationObserver {
  const pending = new Set<{
    method: string;
    resolve(value: unknown): void;
    reject(error: Error): void;
    timer: NodeJS.Timeout;
  }>();
  const unsubscribe = connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification") return;
    for (const waiter of pending) {
      if (waiter.method !== envelope.method) continue;
      pending.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(envelope.params);
    }
  });
  return {
    next(method: string): Promise<unknown> {
      let resolve!: (value: unknown) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<unknown>((accept, refuse) => {
        resolve = accept;
        reject = refuse;
      });
      // Real IPC notifications need a platform-clock watchdog, not fake timers.
      const waiter = {
        method,
        resolve,
        reject,
        timer: setTimeout(() => {
          pending.delete(waiter);
          reject(new Error(`missing ${method} notification within 5s`));
        }, 5_000),
      };
      pending.add(waiter);
      // A failed earlier assertion may leave a pre-registered barrier unused.
      void promise.catch(() => undefined);
      return promise;
    },
    close(): void {
      unsubscribe();
      for (const waiter of pending) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("notification observer closed"));
      }
      pending.clear();
    },
  };
}

function object(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

it("public client reads edits and approves commands under policy without replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-approved-command-"));
  const workspace = join(temporary, "workspace");
  const stateDirectory = join(temporary, "state");
  const node = realpathSync(process.execPath);
  const marker = join(workspace, "executions.txt");
  const deniedMarker = join(workspace, "denied.txt");
  const notes = join(workspace, "notes.txt");
  const before = "original notes\n";
  const after = "edited notes\n";
  const script =
    "require('node:fs').appendFileSync('executions.txt', 'once\\n'); process.stdout.write('approved-command-output\\n');";
  const deniedScript = "require('node:fs').writeFileSync('denied.txt', 'must not run');";
  const clients: PrivateLocalConnection[] = [];
  const observers: NotificationObserver[] = [];
  let application: PrivateRuntimeApplication | undefined;
  let requests = 0;
  const failures: unknown[] = [];
  try {
    mkdirSync(workspace);
    writeFileSync(notes, before);
    mkdirSync(stateDirectory, { mode: 0o700 });
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      grants: [{ id: "fixture-files", directory: ".", operations: ["read", "edit"] }],
      commandPolicy: {
        grants: [{ id: "fixture-node", executable: node, directory: "." }],
        limits: {
          deadlineMs: 2_000,
          cleanupBudgetMs: 1_000,
          terminationGraceMs: 100,
          maxStdoutBytes: 1024,
          maxStderrBytes: 1024,
        },
      },
      provider: {
        label: "Command journey fixture",
        credentialReference: "command-fixture-credential",
        modelReference: "command-fixture-model",
        selection: {
          accountId: "command-fixture-account",
          apiKey: "fixture-only-key",
          model: "command-fixture-model",
        },
        fetcher: async (_input, init) => {
          requests++;
          assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-only-key");
          assert.ok(typeof init?.body === "string");
          const tools = object(JSON.parse(init.body))["tools"];
          assert.ok(Array.isArray(tools));
          assert.deepEqual(
            tools.map((tool: unknown) => object(tool)["name"]),
            [
              "read",
              "edit",
              "search",
              "command",
              "workspace_search",
              "glob",
              "todo",
              "har",
              "ask",
              "wait",
            ],
            "optional package tools must remain absent",
          );
          assert.ok(
            requests <= 4,
            "reconnect and stored-original reads must not call the provider",
          );
          if (requests === 1 || requests === 3) {
            const approved = requests === 1;
            return response(`response-${requests}`, [
              ...(approved
                ? [
                    {
                      id: "read-item",
                      type: "function_call",
                      call_id: "read-notes",
                      name: "read",
                      arguments: JSON.stringify({ path: "notes.txt" }),
                    },
                    {
                      id: "edit-item",
                      type: "function_call",
                      call_id: "edit-notes",
                      name: "edit",
                      arguments: JSON.stringify({
                        path: "notes.txt",
                        expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
                        replacement: after,
                      }),
                    },
                  ]
                : []),
              {
                id: `item-${requests}`,
                type: "function_call",
                call_id: approved ? "approved-command" : "denied-command",
                name: "command",
                arguments: JSON.stringify({
                  executable: node,
                  argv: ["-e", approved ? script : deniedScript],
                  cwd: ".",
                  why: approved
                    ? "Emit the requested output and record one execution."
                    : "Request a separate command for explicit denial.",
                }),
              },
            ]);
          }
          return response(`response-${requests}`, [
            {
              id: `message-${requests}`,
              type: "message",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: "Command outcome received." }],
            },
          ]);
        },
      },
    });
    const connect = async () => {
      assert.ok(application);
      const connection = await connectPrivateLocalService({
        clientInstanceId: "private-user",
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      clients.push(connection);
      return connection;
    };
    const connection = await connect();
    const peer = createRemoteProfilePeer(connection);
    if (peer.getSessionOriginal === undefined || peer.getSessionOriginalRange === undefined)
      throw new Error("session originals API unavailable");
    // Submit occupies its connection until the turn settles; controls use another.
    const controlPeer = createRemoteProfilePeer(await connect());
    const observer = notifications(connection);
    observers.push(observer);
    const opened = await peer.openWorkspace();
    assert.equal((await peer.getCommandState()).settings.mode, "always-ask");
    const submit = async (sequenceId: string) => {
      const snapshot = await peer.openWorkspace();
      const ready = snapshot.runtime.projection.submissions.findLast(
        (entry) => entry.terminal === null && entry.execution !== null,
      );
      assert.ok(ready?.execution);
      const result = parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest("client.session.submit", `submit-${sequenceId}`, {
            sequenceId,
            payload: { text: "Read and edit the notes, then run the requested fixture command." },
            selectionRevision: snapshot.runtime.selectionRevision,
          }),
        ),
      );
      assert.equal(result.kind, "response");
      assert.ok(result.kind === "response" && "result" in result);
      assert.equal(object(result.result)["status"], "admitted");
    };
    const run = async (
      sequenceId: string,
      decision: "allow-once" | "deny",
      expectedScript: string,
    ) => {
      const approvalNotice = observer.next("runtime.command.approval.pending");
      const resultNotice = observer.next("runtime.command.result");
      const terminalNotice = observer.next("runtime.session.terminal");
      let fileNotice =
        decision === "allow-once" ? observer.next("runtime.approval.pending") : undefined;
      const admission = submit(sequenceId);
      void admission.catch(() => undefined);
      if (fileNotice) {
        for (const operation of ["read", "edit"]) {
          await fileNotice;
          const approval = (await controlPeer.openWorkspace()).pendingApproval;
          assert.ok(approval);
          assert.equal(approval.operation, operation);
          assert.equal(approval.path, "notes.txt");
          assert.equal(readFileSync(notes, "utf8"), before);
          fileNotice = operation === "read" ? observer.next("runtime.approval.pending") : undefined;
          await controlPeer.decideApproval(approval, "allow-once");
        }
      }
      const approval = privateRuntimeCommandApproval(
        await Promise.race([approvalNotice, admission.then(() => approvalNotice)]),
      );
      assert.ok(approval);
      assert.equal(approval.callId, `${decision === "allow-once" ? "approved" : "denied"}-command`);
      assert.equal(approval.execution.profileId, opened.runtime.profile.id);
      assert.deepEqual(approval.action["argv"], ["-e", expectedScript]);
      assert.equal(approval.mode, "always-ask");
      assert.equal(existsSync(decision === "allow-once" ? marker : deniedMarker), false);
      assert.deepEqual((await controlPeer.getCommandState()).pendingApproval, approval);
      await controlPeer.decideCommandApproval(
        {
          approvalId: approval.approvalId,
          callId: approval.callId,
          execution: approval.execution,
          binding: approval.bindings.decision,
        },
        decision,
      );
      await admission;
      const result = privateRuntimeCommandResult(await resultNotice);
      const terminal = object(await terminalNotice);
      assert.equal(terminal["submissionId"], result.submissionId);
      assert.equal(terminal["status"], "completed");
      assert.deepEqual(result.execution, { ...approval.execution });
      assert.deepEqual(result.identity, { ...opened.runtime.projection.identity });
      return result;
    };
    const approved = await run("approved-sequence", "allow-once", script);
    assert.equal(approved.status, "completed");
    assert.equal(approved.exitCode, 0);
    assert.equal(approved.stdout?.text, "approved-command-output\\u000a");
    assert.equal(approved.stdout?.transformed, true);
    assert.equal(approved.decision?.source, "user");
    assert.equal(approved.cleanup?.status, "complete");
    assert.equal(readFileSync(marker, "utf8"), "once\n");
    assert.equal(readFileSync(notes, "utf8"), after);
    const readOriginal = await peer.getSessionOriginal(approved.submissionId, "read-notes");
    assert.equal(readOriginal["status"], "available");
    assert.ok(JSON.stringify(readOriginal).includes("original notes"));
    const editOriginal = await peer.getSessionOriginal(approved.submissionId, "edit-notes");
    assert.equal(editOriginal["status"], "available");
    const denied = await run("denied-sequence", "deny", deniedScript);
    assert.equal(denied.status, "denied");
    assert.equal(denied.reason, "approval");
    assert.equal(existsSync(deniedMarker), false);
    assert.equal(readFileSync(marker, "utf8"), "once\n");
    assert.equal(requests, 4);

    const original = await peer.getSessionOriginal(approved.submissionId, approved.callId);
    assert.equal(original["status"], "available");
    assert.equal(original["truncated"], false);
    assert.deepEqual(
      { ...object(original["reference"]) },
      {
        submissionId: approved.submissionId,
        effectId: approved.callId,
      },
    );
    const originalText = original["text"];
    assert.ok(typeof originalText === "string");
    const stored = object(JSON.parse(originalText));
    const operation = object(stored["operation"]);
    assert.equal(operation["kind"], "direct-command");
    assert.equal(operation["callId"], approved.callId);
    assert.equal(operation["grantId"], `consent:${approved.callId}`);
    assert.deepEqual(operation["execution"], approved.execution);
    assert.deepEqual(object(operation["action"])["argv"], ["-e", script]);
    assert.equal(object(stored["result"])["stdout"], "approved-command-output\\u000a");
    assert.equal(object(stored["result"])["stdoutTransformed"], true);
    assert.equal(object(stored["result"])["status"], "completed");
    assert.equal(object(stored["result"])["exitCode"], 0);
    assert.deepEqual(object(stored["result"])["decision"], { ...approved.decision });
    const range = await peer.getSessionOriginalRange(approved.submissionId, approved.callId, 0, 64);
    assert.equal(range["status"], "available");
    const base64 = range["base64"];
    assert.ok(typeof base64 === "string");
    assert.equal(Buffer.from(base64, "base64").toString("utf8"), originalText.slice(0, 64));
    assert.deepEqual(range["origin"], original["origin"]);
    observer.close();
    await connection.close();

    const reconnected = await connect();
    const recoveredPeer = createRemoteProfilePeer(reconnected);
    const recovered = await recoveredPeer.openWorkspace();
    if (
      recoveredPeer.getSessionOriginal === undefined ||
      recoveredPeer.getSessionOriginalRange === undefined
    )
      throw new Error("session originals API unavailable");
    assert.deepEqual({ ...recovered.runtime.projection.identity }, approved.identity);
    const completed = recovered.runtime.projection.submissions.find(
      (entry) => entry.submissionId === approved.submissionId,
    );
    assert.ok(completed?.terminal);
    assert.deepEqual({ ...completed.execution }, approved.execution);
    assert.deepEqual(
      await recoveredPeer.getSessionOriginal(approved.submissionId, approved.callId),
      original,
    );
    assert.equal((await recoveredPeer.getCommandState()).pendingApproval, undefined);
    await recoveredPeer.revokeCommandGrant("fixture-node");
    assert.deepEqual(
      { ...(await recoveredPeer.getSessionOriginal(approved.submissionId, approved.callId)) },
      { status: "unavailable" },
    );
    assert.deepEqual(
      {
        ...(await recoveredPeer.getSessionOriginalRange(
          approved.submissionId,
          approved.callId,
          0,
          64,
        )),
      },
      { status: "unavailable" },
    );
    assert.equal(requests, 4);
    assert.equal(readFileSync(marker, "utf8"), "once\n");
    assert.equal(readFileSync(notes, "utf8"), after);
    assert.equal(existsSync(deniedMarker), false);
  } catch (error) {
    failures.push(error);
  } finally {
    for (const observer of observers) {
      try {
        observer.close();
      } catch (error) {
        failures.push(error);
      }
    }
    const cleanup = await Promise.allSettled(clients.map(async (client) => client.close()));
    for (const result of cleanup) {
      if (result.status === "rejected") failures.push(result.reason);
    }
    try {
      await application?.close();
    } catch (error) {
      failures.push(error);
    }
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, "command journey or resource cleanup failed");
  }
}, 20_000);

it("public client reopens a closed intent store with an unknown command effect without replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-interrupted-command-"));
  const workspace = join(temporary, "workspace");
  const stateDirectory = join(temporary, "state");
  const node = realpathSync(process.execPath);
  const marker = join(workspace, "executions.txt");
  const script = "require('node:fs').appendFileSync('executions.txt', 'once\\n');";
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const clients: PrivateLocalConnection[] = [];
  const observers: NotificationObserver[] = [];
  let application: PrivateRuntimeApplication | undefined;
  let requests = 0;
  let interrupted = false;
  let signalInterrupted!: () => void;
  const interruption = new Promise<void>((resolve) => {
    signalInterrupted = resolve;
  });
  const openJournal = journalModule.openJournal;
  const journalSpy = vi.spyOn(journalModule, "openJournal").mockImplementation(async (path) => {
    const journal = await openJournal(path);
    return {
      ...journal,
      async recordResult(...args: Parameters<typeof journal.recordResult>) {
        const [scope, effectId] = args;
        if (effectId === "interrupted-command" && !interrupted) {
          // The real producer has finished, but its durable intent has no result receipt.
          assert.equal(readFileSync(marker, "utf8"), "once\n");
          const saved = await journal.readSubmission(scope);
          const effect = saved?.effects.find((entry) => entry.effectId === effectId);
          assert.ok(effect);
          assert.equal(effect.resultSequence, null);
          assert.equal(effect.recovery, "outcome-unknown");
          interrupted = true;
          await journal.close();
          signalInterrupted();
          throw new Error("fixture closed the runtime store before result publication");
        }
        return journal.recordResult(...args);
      },
    };
  });
  const options = {
    stateDirectory,
    workspaceDirectory: workspace,
    commandPolicy: {
      grants: [{ id: "fixture-node", executable: node, directory: "." }],
      limits: {
        deadlineMs: 2_000,
        cleanupBudgetMs: 1_000,
        terminationGraceMs: 100,
        maxStdoutBytes: 1024,
        maxStderrBytes: 1024,
      },
    },
    provider: {
      label: "Interrupted command fixture",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture", apiKey: "fixture-only-key", model: "fixture-model" },
      fetcher: async () => {
        requests++;
        assert.equal(requests, 1, "recovery must not resume the provider");
        return response("interrupted-response", [
          {
            id: "interrupted-item",
            type: "function_call",
            call_id: "interrupted-command",
            name: "command",
            arguments: JSON.stringify({
              executable: node,
              argv: ["-e", script],
              cwd: ".",
              why: "Record exactly one execution before interrupted result persistence.",
            }),
          },
        ]);
      },
    },
  };
  const connect = async () => {
    assert.ok(application);
    const connection = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(connection);
    return connection;
  };
  try {
    application = await startPrivateRuntimeApplication(options);
    const connection = await connect();
    const peer = createRemoteProfilePeer(connection);
    const control = createRemoteProfilePeer(await connect());
    const opened = await peer.openWorkspace();
    const observer = notifications(connection);
    observers.push(observer);
    const approvalNotice = observer.next("runtime.command.approval.pending");
    const submission = connection.sendFrame(
      encodeRpcRequest("client.session.submit", "crash-submit", {
        sequenceId: "interrupted-sequence",
        payload: { text: "Run the marker command once." },
        selectionRevision: opened.runtime.selectionRevision,
      }),
    );
    // A closed store may reject the in-flight request; recovery, not that reply, is the oracle.
    const settled = Promise.allSettled([submission]);
    const approval = privateRuntimeCommandApproval(await approvalNotice);
    assert.ok(approval);
    assert.equal(existsSync(marker), false);
    await control.decideCommandApproval(
      {
        approvalId: approval.approvalId,
        callId: approval.callId,
        execution: approval.execution,
        binding: approval.bindings.decision,
      },
      "allow-once",
    );
    await interruption;
    await settled;
    observer.close();
    await Promise.all(clients.map((client) => client.close()));
    await application.close();
    application = undefined;
    journalSpy.mockRestore();

    application = await startPrivateRuntimeApplication(options);
    const recoveredPeer = createRemoteProfilePeer(await connect());
    const recovered = await recoveredPeer.openWorkspace();
    assert.deepEqual(recovered.runtime.projection.identity, opened.runtime.projection.identity);
    // Without a terminal view, startup exposes the interrupted submission, not a completed tool.
    const unknown = recovered.runtime.transcript.find(
      (entry) => entry.title === "interrupted work",
    );
    assert.ok(unknown);
    assert.equal(
      unknown.content,
      "No terminal view was saved for this submission. Its final result is unknown; external effects may already have occurred. No automatic replay was attempted.",
    );
    assert.equal((await recoveredPeer.getCommandState()).pendingApproval, undefined);
    assert.equal(readFileSync(marker, "utf8"), "once\n");
    assert.equal(requests, 1);
    const reconnected = createRemoteProfilePeer(await connect());
    await reconnected.openWorkspace();
    await application.waitForActiveDispatches();
    assert.equal(readFileSync(marker, "utf8"), "once\n");
    assert.equal(requests, 1);
  } finally {
    journalSpy.mockRestore();
    for (const observer of observers) observer.close();
    await Promise.all(clients.map((client) => client.close()));
    await application?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

it("repeated reconnect during a running turn and approval never duplicates submission, approval, effect or transcript", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-reconnect-chaos-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const node = realpathSync(process.execPath);
  let entered!: () => void;
  let release!: () => void;
  const fetching = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const clients: PrivateLocalConnection[] = [];
  const observers: NotificationObserver[] = [];
  let requests = 0;
  let application: PrivateRuntimeApplication | undefined;
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      commandPolicy: {
        grants: [{ id: "node", executable: node, directory: "." }],
        limits: { deadlineMs: 2_000, cleanupBudgetMs: 1_000, terminationGraceMs: 100 },
      },
      provider: {
        label: "Reconnect fixture",
        credentialReference: "fixture-credential",
        modelReference: "fixture-model",
        selection: { accountId: "selected", apiKey: "fixture-only-key", model: "fixture-model" },
        fetcher: async () => {
          requests++;
          assert.ok(requests <= 2, "reconnect must not repeat a provider request");
          if (requests === 1) {
            entered();
            await gate;
            return response("command-response", [
              {
                id: "command-item",
                type: "function_call",
                call_id: "once",
                name: "command",
                arguments: JSON.stringify({
                  executable: node,
                  argv: ["-e", "require('node:fs').appendFileSync('effects.txt', 'once\\n')"],
                  cwd: ".",
                  why: "Record a single effect across client reconnects.",
                }),
              },
            ]);
          }
          return response("answer-response", [
            {
              id: "answer",
              type: "message",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: "Completed exactly once." }],
            },
          ]);
        },
      },
    });
    const connect = async (clientInstanceId = "reconnecting-user") => {
      assert.ok(application);
      const connection = await connectPrivateLocalService({
        clientInstanceId,
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      clients.push(connection);
      return connection;
    };
    // Keep a controller attached: this tests reconnect, not the separately configurable last-client exit policy.
    const keeper = await connect("keeper");
    const observer = notifications(keeper);
    observers.push(observer);
    let connection = await connect();
    const opened = await createRemoteProfilePeer(connection).openWorkspace();
    const original = Promise.allSettled([
      connection.sendFrame(
        encodeRpcRequest("client.session.submit", "original", {
          sequenceId: "reconnect-sequence",
          payload: { text: "Run the command exactly once." },
          selectionRevision: opened.runtime.selectionRevision,
        }),
      ),
    ]);
    await fetching;
    for (let index = 0; index < 3; index++) {
      await connection.close();
      connection = await connect();
      const view = await createRemoteProfilePeer(connection).openWorkspace();
      assert.equal(
        view.runtime.projection.submissions.filter((entry) => entry.terminal === null).length,
        1,
      );
      assert.equal(requests, 1);
    }
    const pending = observer.next("runtime.command.approval.pending");
    release();
    const approval = privateRuntimeCommandApproval(await pending);
    assert.ok(approval);
    for (let index = 0; index < 3; index++) {
      await connection.close();
      connection = await connect();
      const peer = createRemoteProfilePeer(connection);
      const view = await peer.openWorkspace();
      const replay = parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest("client.session.submit", `approval-retry-${index}`, {
            sequenceId: "reconnect-sequence",
            payload: { text: "Run the command exactly once." },
            selectionRevision: view.runtime.selectionRevision,
          }),
        ),
      );
      assert.ok(replay.kind === "response" && "result" in replay);
      const replayed = await peer.openWorkspace();
      assert.equal(
        replayed.runtime.projection.submissions.filter(
          (entry) => entry.submissionId === "reconnect-sequence",
        ).length,
        1,
      );
      assert.deepEqual((await peer.getCommandState()).pendingApproval, approval);
      assert.equal(existsSync(join(workspaceDirectory, "effects.txt")), false);
      assert.equal(requests, 1);
    }
    const peer = createRemoteProfilePeer(connection);
    const terminal = observer.next("runtime.session.terminal");
    const decision = {
      approvalId: approval.approvalId,
      callId: approval.callId,
      execution: approval.execution,
      binding: approval.bindings.decision,
    };
    await peer.decideCommandApproval(decision, "allow-once");
    await terminal;
    await original;
    assert.equal(readFileSync(join(workspaceDirectory, "effects.txt"), "utf8"), "once\n");
    const before = await peer.openWorkspace();
    const retry = parseRpcEnvelope(
      await connection.sendFrame(
        encodeRpcRequest("client.session.submit", "retry", {
          sequenceId: "reconnect-sequence",
          payload: { text: "Run the command exactly once." },
          selectionRevision: before.runtime.selectionRevision,
        }),
      ),
    );
    assert.equal(retry.kind, "response");
    assert.ok(retry.kind === "response" && "result" in retry);
    await peer.decideCommandApproval(decision, "allow-once");
    const after = await peer.openWorkspace();
    assert.deepEqual(after.runtime.transcript, before.runtime.transcript);
    assert.equal(
      after.runtime.projection.submissions.filter(
        (entry) => entry.submissionId === "reconnect-sequence",
      ).length,
      1,
    );
    assert.equal(
      after.runtime.transcript.filter((entry) => entry.content === "Run the command exactly once.")
        .length,
      1,
    );
    assert.equal(
      after.runtime.transcript.filter((entry) => entry.content === "Completed exactly once.")
        .length,
      1,
    );
    assert.equal((await peer.getCommandState()).pendingApproval, undefined);
    assert.equal(requests, 2);
    assert.equal(readFileSync(join(workspaceDirectory, "effects.txt"), "utf8"), "once\n");
  } finally {
    release();
    for (const observer of observers) observer.close();
    await Promise.all(clients.map((client) => client.close()));
    await application?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
