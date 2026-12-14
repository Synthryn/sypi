import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { StaleProfileReply } from "../../packages/client/src/remote-profile-peer/peer-state.ts";
import {
  BLOCKED_SESSION_TITLE,
  TURN_LIMIT_TITLE,
} from "../../packages/protocol/src/blocked-session.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../packages/runtime/src/service/application.ts";
import { notification } from "../helpers/service-provider-rpc.ts";
import { createChainProviderFixture } from "../fixtures/chain-provider.ts";

/** The `--fixture-provider --fixture-scenario chain` path: a scripted model that chains tool calls. */
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

async function start(stateRoot?: string, stepMs?: number) {
  const root = stateRoot ?? realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-chain-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  mkdirSync(workspaceDirectory, { recursive: true });
  writeFileSync(join(workspaceDirectory, "notes.txt"), "step-1 and step-2 live here\n");
  const provider = createChainProviderFixture(stepMs === undefined ? {} : { stepMs });
  const bodies: string[] = [];
  const inner = provider.fetcher;
  const recording: typeof fetch = (input, init) => {
    bodies.push(typeof init?.body === "string" ? init.body : "");
    return inner(input, init);
  };
  const app: PrivateRuntimeApplication = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    grants: [{ id: "chain-files", directory: ".", operations: ["read"] }],
    provider: { ...provider, fetcher: recording },
  });
  const clients: PrivateLocalConnection[] = [];
  const connect = async () => {
    const client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    clients.push(client);
    return client;
  };
  const client = await connect();
  const control = await connect();
  let serial = 0;
  const rpc = async (
    connection: PrivateLocalConnection,
    method: string,
    params: ControlObject = {},
  ) => {
    const reply = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `chain-${++serial}`, params)),
    );
    if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
    return reply.result as ControlObject;
  };
  const peer = createRemoteProfilePeer(control);
  let closing = false;
  const handlerErrors: unknown[] = [];
  const allowPending = async () => {
    // A newer workspace read (the test's own) supersedes this one; read again, as the app does.
    for (let attempt = 1; ; attempt++) {
      try {
        const pending = (await peer.openWorkspace()).pendingApproval;
        if (pending) await peer.decideApproval(pending, "allow-once");
        return;
      } catch (error) {
        if (!(error instanceof StaleProfileReply) || attempt === 3) throw error;
      }
    }
  };
  // Each search asks to read the workspace; the person allows it once per step, one at a time.
  let approvals = Promise.resolve();
  client.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification" || envelope.method !== "runtime.approval.pending") return;
    approvals = approvals.then(allowPending).catch((error: unknown) => {
      if (!closing) handlerErrors.push(error);
    });
  });
  const opened = await rpc(client, "client.runtime.open");
  const profileId = (opened["profile"] as ControlObject)["id"] as string;
  const submit = async (text: string) => {
    const terminal = notification(client, "runtime.session.terminal", undefined, 30_000);
    const current = await rpc(control, "client.runtime.open");
    const admitted = await rpc(control, "client.session.submit", {
      sequenceId: `chain-turn-${++serial}`,
      selectionRevision: current["selectionRevision"],
      payload: { text },
    });
    expect(admitted["status"]).toBe("admitted");
    return terminal;
  };
  const closeAll = async () => {
    closing = true;
    for (const connection of clients) await connection.close();
    await app.close();
  };
  cleanup.push(async () => {
    await closeAll().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
    expect(handlerErrors).toEqual([]);
  });
  return { root, bodies, peer, profileId, submit, closeAll };
}

const outputs = (body: string): number => body.split("function_call_output").length - 1;

it("a ten-step tool chain completes in one turn", async () => {
  const f = await start();
  const done = await f.submit("chain 10");
  expect(done.params).toMatchObject({ status: "completed" });
  expect(f.bodies).toHaveLength(11);
  expect(outputs(f.bodies.at(-1) ?? "")).toBe(10);
});

it("a turn that uses its request budget stops with a continuation status and Continue carries on", async () => {
  const f = await start();
  await f.peer.setContextSettings(f.profileId, { updates: { maxModelRequestsPerTurn: 3 } });
  await f.submit("chain 10");
  expect(f.bodies).toHaveLength(3);
  // The transcript says why it stopped, in the card the client offers Continue on.
  const card = (await f.peer.openWorkspace()).runtime.transcript.findLast(
    (entry) => entry.title === TURN_LIMIT_TITLE,
  );
  expect(card).toMatchObject({
    status: "failed",
    content: expect.stringContaining("limit of model requests"),
  });
  await f.peer.setContextSettings(f.profileId, { updates: { maxModelRequestsPerTurn: 100 } });
  const cont = await f.submit("continue");
  expect(cont.params).toMatchObject({ status: "completed" });
  // The first three steps were not run again: eight more requests finish the ten.
  expect(outputs(f.bodies.at(-1) ?? "")).toBe(10);
  expect(f.bodies.length).toBe(3 + 8);
});

it("zero removes the request budget", async () => {
  const f = await start();
  await f.peer.setContextSettings(f.profileId, { updates: { maxModelRequestsPerTurn: 3 } });
  await f.peer.setContextSettings(f.profileId, { updates: { maxModelRequestsPerTurn: 0 } });
  expect((await f.submit("chain 5")).params).toMatchObject({ status: "completed" });
  expect(f.bodies).toHaveLength(6);
});

it("Stop in the middle of a chain ends the turn without finishing the chain", async () => {
  const f = await start(undefined, 150);
  const terminal = f.submit("chain 10");
  await expect.poll(() => f.bodies.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
  const snapshot = await f.peer.openWorkspace();
  const running = snapshot.runtime.projection.submissions.findLast(
    (entry) => entry.terminal === null && entry.execution !== null,
  );
  if (running?.execution === undefined || running.execution === null)
    throw new Error("no running submission to stop");
  await f.peer.stopSession(
    snapshot.runtime.projection.identity,
    running.submissionId,
    running.execution,
  );
  const ended = (await terminal).params as ControlObject;
  expect(ended["status"]).not.toBe("completed");
  const seen = f.bodies.length;
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(f.bodies.length).toBe(seen);
  expect(seen).toBeLessThan(11);
});

it("after the runtime is killed mid-chain nothing is replayed", async () => {
  const first = await start(undefined, 200);
  void first.submit("chain 10").catch(() => undefined);
  await expect.poll(() => first.bodies.length, { timeout: 8_000 }).toBeGreaterThanOrEqual(3);
  await first.closeAll().catch(() => undefined);
  const second = await start(first.root);
  // The request that was in flight has an unknown outcome: Continue is refused, never silently re-sent.
  await second.submit("continue");
  expect(second.bodies).toHaveLength(0);
  const card = (await second.peer.openWorkspace()).runtime.transcript.findLast(
    (entry) => entry.title === BLOCKED_SESSION_TITLE,
  );
  expect(card).toMatchObject({ status: "failed" });
});
