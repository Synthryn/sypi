import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeCommandApproval } from "../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeApproval } from "../../packages/runtime/src/service/application/types.ts";
import type { GrantDecision } from "../../packages/runtime/src/service/grants.ts";

function object(value: unknown): ControlObject {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value as ControlObject;
}

function response(id: string, output: ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [index, item] of output.entries()) {
    events.push({ type: "response.output_item.added", response_id: id, output_index: index, item });
    if (item["type"] === "function_call") {
      assert.equal(typeof item["id"], "string");
      assert.equal(typeof item["arguments"], "string");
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
      .map((event) => `event: ${event["type"] as string}\ndata: ${JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function notices(connection: PrivateLocalConnection) {
  const queued = new Map<string, unknown[]>();
  const waiting = new Map<string, (value: unknown) => void>();
  const unsubscribe = connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification") return;
    const resolve = waiting.get(envelope.method);
    if (resolve) {
      waiting.delete(envelope.method);
      resolve(envelope.params);
    } else {
      const items = queued.get(envelope.method) ?? [];
      items.push(envelope.params);
      queued.set(envelope.method, items);
    }
  });
  return {
    async next(method: string): Promise<unknown> {
      const items = queued.get(method);
      if (items?.length) return items.shift();
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      waiting.set(method, resolve);
      // Socket delivery requires a real-clock watchdog.
      const timer = setTimeout(() => {
        waiting.delete(method);
        reject(new Error(`missing ${method}`));
      }, 5_000);
      try {
        return await promise;
      } finally {
        clearTimeout(timer);
      }
    },
    close: unsubscribe,
  };
}

const edit = (workspace: string, value: string) => ({
  path: "notes.txt",
  expectedRevision: `sha256:${createHash("sha256")
    .update(readFileSync(join(workspace, "notes.txt")))
    .digest("hex")}`,
  replacement: value,
});
const count = (workspace: string) =>
  existsSync(join(workspace, "effects.txt"))
    ? readFileSync(join(workspace, "effects.txt"), "utf8").split("\n").length - 1
    : 0;
it("profile grants persist across restart and revoke fences the next exact dispatch", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-grants-"));
  const stateDirectory = join(root, "state");
  const workspaces = [join(root, "a"), join(root, "b")] as const;
  mkdirSync(stateDirectory, { mode: 0o700 });
  for (const workspace of workspaces) {
    mkdirSync(workspace);
    writeFileSync(join(workspace, "notes.txt"), "0");
  }
  const node = realpathSync(process.execPath);
  const script = "require('node:fs').appendFileSync('effects.txt', 'effect\\n')";
  let application: PrivateRuntimeApplication | undefined;
  let connections: PrivateLocalConnection[] = [];
  let observer: { next(method: string): Promise<unknown>; close(): void } | undefined;
  let serial = 0;
  let requestCount = 0;
  let nextCall: { name: string; arguments: ControlObject; id: string } | undefined;
  let held:
    | { reached: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }
    | undefined;
  const observedResults: ControlObject[] = [];
  const rpc = async (connection: PrivateLocalConnection, method: string, params: ControlObject) =>
    parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
    );
  const start = async (workspace: string) => {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      grants: [{ id: "file-ceiling", directory: ".", operations: ["read", "edit"] }],
      commandPolicy: {
        grants: [{ id: "command-ceiling", executable: node, directory: "." }],
        limits: {
          deadlineMs: 2_000,
          cleanupBudgetMs: 1_000,
          terminationGraceMs: 100,
          maxStdoutBytes: 1024,
          maxStderrBytes: 1024,
        },
      },
      provider: {
        label: "Grant acceptance fixture",
        credentialReference: "fixture-credential",
        modelReference: "fixture-model",
        selection: { accountId: "fixture-account", apiKey: "fixture-key", model: "fixture-model" },
        fetcher: async (_input, init) => {
          requestCount++;
          const body = JSON.parse(init?.body as string) as ControlObject;
          const input = body["input"] as ControlObject[];
          for (const item of input)
            if (item["type"] === "function_call_output") observedResults.push(item);
          const call = nextCall;
          nextCall = undefined;
          if (call) {
            if (held) {
              held.reached.resolve();
              await held.release.promise;
            }
            return response(`response-${requestCount}`, [
              {
                type: "function_call",
                id: call.id,
                call_id: call.id,
                name: call.name,
                arguments: JSON.stringify(call.arguments),
              },
            ]);
          }
          return response(`response-${requestCount}`, [
            {
              type: "message",
              id: `text-${requestCount}`,
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: "Recorded grant outcome." }],
            },
          ]);
        },
      },
    });
    const connect = async (principal: "user" | "plugin" = "user") => {
      assert.ok(application);
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths[principal],
      });
      connections.push(connection);
      return connection;
    };
    const submission = await connect();
    const control = await connect();
    observer = notices(submission);
    return {
      submission,
      control,
      // Selection moves only the window that asks, so the submitting window selects its profile.
      peer: createRemoteProfilePeer(submission),
      plugin: await connect("plugin"),
    };
  };
  const stop = async () => {
    observer?.close();
    await application?.close();
    for (const connection of connections) await connection.close();
    connections = [];
    application = undefined;
  };
  try {
    let client = await start(workspaces[0]);
    const original = (await client.peer.openWorkspace()).runtime.profile.id;
    const begin = async (name: string, args: ControlObject) => {
      assert.ok(observer);
      const id = `effect-${++serial}`;
      nextCall = { name, arguments: args, id };
      const opened = await createRemoteProfilePeer(client.submission).openWorkspace();
      const terminal = observer.next("runtime.session.terminal");
      void terminal.catch(() => undefined);
      const admission = await rpc(client.submission, "client.session.submit", {
        sequenceId: id,
        payload: { text: `Perform ${id}.` },
        selectionRevision: opened.runtime.selectionRevision,
      });
      expect(admission).toMatchObject({
        kind: "response",
        result: { status: "admitted" },
      });
      return {
        id,
        terminal,
        finish: async (status = "completed") => {
          const result = object(
            await terminal.catch((error: unknown) => {
              throw new Error(`${name} ${id} at provider request ${requestCount}`, {
                cause: error,
              });
            }),
          );
          assert.equal(result["submissionId"], id);
          assert.equal(result["status"], status);
        },
      };
    };
    const command = () => ({
      executable: node,
      argv: ["-e", script],
      cwd: ".",
      why: "Record exactly one effect.",
    });
    const choose = async (
      family: "file" | "command",
      decision: GrantDecision,
      before?: (approval: ControlObject) => Promise<void>,
    ) => {
      assert.ok(observer);
      const notice = await observer
        .next(family === "file" ? "runtime.approval.pending" : "runtime.command.approval.pending")
        .catch((error: unknown) => {
          throw new Error(`${family} ${decision} at request ${requestCount}`, { cause: error });
        });
      if (family === "file") {
        const approval = notice as PrivateRuntimeApproval;
        const displayed = await client.peer.getApprovalOffers(approval);
        const offer = displayed.offers.find(
          (item) =>
            item.scope.kind === (decision === "always-all" ? "all-workspaces" : "workspace") &&
            item.selector.family === "file" &&
            item.selector.resource.kind === "exact",
        );
        assert.ok(offer);
        await before?.(object(notice));
        await client.peer.decideApproval(approval, decision, {
          displayed,
          offerId: offer.id,
          highRiskConfirmed: offer.highRisk,
        });
      } else {
        const approval = privateRuntimeCommandApproval(notice);
        assert.ok(approval);
        const target = {
          approvalId: approval.approvalId,
          callId: approval.callId,
          execution: approval.execution,
          binding: approval.bindings.decision,
        };
        const displayed = await client.peer.getCommandApprovalOffers(target);
        const offer = displayed.offers.find(
          (item) =>
            item.scope.kind === (decision === "always-all" ? "all-workspaces" : "workspace") &&
            item.selector.family === "command" &&
            item.selector.mode === "exact",
        );
        assert.ok(offer);
        await before?.(object(target));
        await client.peer.decideCommandApproval(target, decision, {
          displayed,
          offerId: offer.id,
          highRiskConfirmed: offer.highRisk,
        });
      }
    };
    for (const family of ["file", "command"] as const) {
      for (const decision of ["deny", "allow-once", "always-workspace"] as const) {
        const run = await begin(
          family === "file" ? "edit" : "command",
          family === "file" ? edit(workspaces[0], decision) : command(),
        );
        await choose(family, decision, async (approval) => {
          expect(
            await rpc(
              client.plugin,
              family === "file" ? "client.approval.decide" : "client.command.approval.decide",
              { [family === "file" ? "approval" : "target"]: approval, decision: "always-all" },
            ),
          ).toMatchObject({ kind: "response", error: { code: -32001 } });
        });
        await run.finish();
        if (family === "file")
          assert.equal(
            readFileSync(join(workspaces[0], "notes.txt"), "utf8"),
            decision === "deny" ? "0" : decision,
          );
        else
          assert.equal(
            count(workspaces[0]),
            decision === "deny" ? 0 : decision === "allow-once" ? 1 : 2,
          );
      }
    }
    const saved = await client.peer.listProfileGrants(original);
    assert.equal(saved.grants.length, 2);
    const completedIdentity = (await client.peer.openWorkspace()).runtime.projection.identity;
    assert.equal(typeof client.peer.pageRecordedAdmissions, "function");
    assert.ok(client.peer.pageRecordedAdmissions !== undefined);
    const completedHistory = await client.peer.pageRecordedAdmissions(completedIdentity);
    assert.equal(completedHistory.admissions.length, 6);
    assert.ok(completedHistory.admissions.every((item) => item.completion === "completed"));
    const exported = await client.peer.exportProfile(original);
    const imported = await client.peer.importProfile(
      exported.document,
      "Imported without authority",
    );
    assert.deepEqual((await client.peer.listProfileGrants(imported.profile.id)).grants, []);
    await client.peer.selectProviderBinding(
      imported.profile.id,
      "fixture-credential",
      "fixture-model",
    );
    assert.equal((await client.peer.saveDraft(imported.profile.id)).status, "saved");
    await client.peer.selectProfile(imported.profile.id);
    const isolated = await begin("command", command());
    await choose("command", "deny");
    await isolated.finish();
    assert.equal(count(workspaces[0]), 2);
    await client.peer.selectProfile(original);
    await stop();
    client = await start(workspaces[0]);
    await client.peer.selectProfile(original);
    assert.deepEqual(await client.peer.listProfileGrants(original), saved);
    const replayFree = requestCount;
    assert.equal(typeof client.peer.pageRecordedAdmissions, "function");
    assert.ok(client.peer.pageRecordedAdmissions !== undefined);
    assert.deepEqual(
      (await client.peer.pageRecordedAdmissions(completedIdentity)).admissions,
      completedHistory.admissions,
    );
    assert.equal(requestCount, replayFree);
    const remembered = await begin("command", command());
    await remembered.finish();
    assert.equal(count(workspaces[0]), 3);
    const rememberedFile = await begin("edit", edit(workspaces[0], "remembered"));
    await rememberedFile.finish();
    assert.equal(readFileSync(join(workspaces[0], "notes.txt"), "utf8"), "remembered");
    await stop();
    client = await start(workspaces[1]);
    await client.peer.selectProfile(original);
    for (const family of ["file", "command"] as const) {
      const run = await begin(
        family === "file" ? "edit" : "command",
        family === "file" ? edit(workspaces[1], "all-workspaces") : command(),
      );
      await choose(family, "always-all");
      await run.finish();
    }
    assert.equal(count(workspaces[1]), 1);
    assert.equal(readFileSync(join(workspaces[1], "notes.txt"), "utf8"), "all-workspaces");
    await stop();
    client = await start(workspaces[0]);
    await client.peer.selectProfile(original);
    const all = await client.peer.listProfileGrants(original);
    assert.equal(all.grants.filter((grant) => grant.scope.kind === "all-workspaces").length, 2);
    const allControl = await begin("command", command());
    await allControl.finish();
    assert.equal(count(workspaces[0]), 4);
    const readControl = await begin("read", { path: "notes.txt" });
    await choose("file", "allow-once");
    await readControl.finish();
    assert.ok(
      observedResults.some(
        (item) =>
          item["call_id"] === readControl.id &&
          JSON.stringify(item["output"]).includes("remembered"),
      ),
    );
    held = { reached: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    const pending = await begin("command", command());
    await Promise.race([
      held.reached.promise,
      pending.terminal.then(() => {
        throw new Error("pending dispatch terminated before provider barrier");
      }),
    ]);
    const grant = all.grants.find(
      (item) => item.scope.kind === "all-workspaces" && item.selector.family === "command",
    );
    assert.ok(grant);
    await client.peer.revokeProfileGrant(all, grant);
    held.release.resolve();
    held = undefined;
    await pending.finish("stopped");
    assert.equal(
      count(workspaces[0]),
      4,
      "revocation fences frozen work even with another matching workspace grant",
    );
    const changed = await begin("command", { ...command(), argv: ["-e", `${script}; void 0`] });
    assert.ok(observer);
    const stale = privateRuntimeCommandApproval(
      await observer.next("runtime.command.approval.pending"),
    );
    assert.ok(stale);
    const target = {
      approvalId: stale.approvalId,
      callId: stale.callId,
      execution: stale.execution,
      binding: stale.bindings.decision,
    };
    const displayed = await client.peer.getCommandApprovalOffers(target);
    const current = await client.peer.listProfileGrants(original);
    const workspaceGrant = current.grants.find(
      (item) => item.selector.family === "command" && item.status === "active",
    );
    assert.ok(workspaceGrant);
    await client.peer.revokeProfileGrant(current, workspaceGrant);
    await expect(
      client.peer.decideCommandApproval(target, "allow-once", {
        displayed,
        offerId: displayed.defaultOfferId,
        highRiskConfirmed: false,
      }),
    ).rejects.toThrow(/consent|grant|approval/u);
    await changed.finish("stopped");
    assert.equal(count(workspaces[0]), 4);
    const retainedIdentity = (await client.peer.openWorkspace()).runtime.projection.identity;
    const starter = await client.peer.createProfile("General", "General");
    assert.ok(starter.status === "created");
    const offer = await client.peer.getStarterOffer(starter.profile.id);
    assert.deepEqual((await client.peer.listProfileGrants(starter.profile.id)).grants, []);
    expect(
      await rpc(client.control, "client.profile.starter.confirm", {
        offer: offer as unknown as ControlObject,
        confirmed: false,
      }),
    ).toMatchObject({ kind: "response", error: { code: -32602 } });
    assert.deepEqual((await client.peer.listProfileGrants(starter.profile.id)).grants, []);
    assert.equal((await client.peer.confirmStarter(offer)).grants.length, 2);
    assert.equal(typeof client.peer.pageRecordedAdmissions, "function");
    assert.ok(client.peer.pageRecordedAdmissions !== undefined);
    const history = await client.peer.pageRecordedAdmissions(retainedIdentity);
    assert.equal(
      history.admissions.find((item) => item.submissionId === allControl.id)?.completion,
      "completed",
    );
    assert.equal(count(workspaces[0]), 4);
    assert.equal(count(workspaces[1]), 1);
    await client.peer.selectProfile(imported.profile.id);
    // Revocation can leave an interrupted turn paused for explicit user continuation.
    expect(await rpc(client.control, "client.queue.continue", {})).toMatchObject({
      kind: "response",
      result: { pausedSessions: [] },
    });
    held = { reached: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    const unavailable = await begin("read", { path: "notes.txt" });
    await Promise.race([
      held.reached.promise,
      unavailable.terminal.then((terminal) => {
        throw new Error(
          `unavailable probe terminated before provider barrier: ${JSON.stringify(terminal)}`,
        );
      }),
    ]);
    // The admitted resource root disappears before the real enforcement boundary.
    renameSync(workspaces[0], join(root, "offline"));
    held.release.resolve();
    held = undefined;
    await unavailable.finish("failed");
    assert.equal(
      observedResults.filter((item) => item["call_id"] === unavailable.id).length,
      0,
      "unavailable root cannot disclose a tool result",
    );
    renameSync(join(root, "offline"), workspaces[0]);
    assert.equal(readFileSync(join(workspaces[0], "notes.txt"), "utf8"), "remembered");
  } finally {
    held?.release.resolve();
    await stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
