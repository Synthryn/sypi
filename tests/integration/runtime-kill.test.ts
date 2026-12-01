import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeCommandApproval } from "../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import { openJournal, type JournalScope } from "../../packages/runtime/src/storage/journal.ts";
import type { GraphRevision } from "../../packages/runtime/src/plugins/install-receipts.ts";
import { makePluginFixtureWritable } from "../helpers/plugin-activation.ts";

interface Notice {
  event: string;
  socketPath: string;
  credentialPath: string;
  scope: JournalScope;
  submission: { effects: { effectId: string }[] };
  approvals: { decision: string }[];
  requests: number;
  graph: GraphRevision;
  candidate: GraphRevision;
  state: unknown;
  fenced: boolean;
}

// Same pipe/exit/readiness pattern as the installed-runtime consumer journey, with IPC barriers.
function runtime(root: string, boundary: string) {
  const loader = new URL("../fixtures/runtime-kill-loader.mjs", import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--disable-warning=ExperimentalWarning",
      "--import",
      `data:text/javascript,import { register } from 'node:module'; register(${JSON.stringify(loader)});`,
      fileURLToPath(new URL("../fixtures/runtime-kill.ts", import.meta.url)),
      root,
      boundary,
    ],
    {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, SYPI_KILL_BOUNDARY: boundary },
    },
  );
  let stderr = "";
  if (!child.stderr) throw new Error("runtime stderr pipe missing");
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-16384);
  });
  const notices: Notice[] = [];
  const waiters = new Set<{
    event: string;
    resolve(value: Notice): void;
    reject(error: Error): void;
  }>();
  let exited = false;
  const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    child.once("close", (code, signal) => {
      exited = true;
      for (const waiter of waiters)
        waiter.reject(new Error(`runtime exited: ${code}/${signal}\n${stderr}`));
      resolve({ code, signal });
    });
  });
  child.on("message", (message: Notice) => {
    notices.push(message);
    for (const waiter of waiters)
      if (waiter.event === message.event) {
        waiters.delete(waiter);
        waiter.resolve(message);
      }
  });
  child.on("error", (error) => {
    for (const waiter of waiters) waiter.reject(error);
  });
  return {
    child,
    notices,
    async next(event: string): Promise<Notice> {
      const prior = notices.find((notice) => notice.event === event);
      if (prior) return prior;
      assert.equal(exited, false, stderr);
      return new Promise<Notice>((resolve, reject) => {
        const waiter = {
          event,
          resolve: (value: Notice) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error: Error) => {
            clearTimeout(timer);
            reject(error);
          },
        };
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`missing ${event}\n${stderr}`));
        }, 10000);
        waiters.add(waiter);
      });
    },
    async kill() {
      assert.equal(child.kill("SIGKILL"), true);
      assert.deepEqual(await exit, { code: null, signal: "SIGKILL" });
    },
    async close() {
      if (exited) return;
      // An assertion failure must also tear down a child parked at an unreachable barrier.
      child.kill("SIGKILL");
      await exit;
    },
  };
}

function notification(connection: PrivateLocalConnection, method: string) {
  return new Promise<unknown>((resolve, reject) => {
    // Real socket events need a platform-clock watchdog, never a timing sleep.
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`missing ${method}`));
    }, 10000);
    const unsubscribe = connection.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind === "notification" && envelope.method === method) {
        clearTimeout(timer);
        unsubscribe();
        resolve(envelope.params);
      }
    });
  });
}

it.each(["admission", "approval", "result"])(
  "SIGKILL after %s reconnects without replay or transcript loss",
  async (boundary) => {
    const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-runtime-kill-")));
    mkdirSync(join(root, "state"), { mode: 0o700 });
    mkdirSync(join(root, "workspace"));
    const clients: PrivateLocalConnection[] = [];
    const processes: ReturnType<typeof runtime>[] = [];
    const connect = async (notice: Notice) => {
      const connection = await connectPrivateLocalService({
        socketPath: notice.socketPath,
        credentialPath: notice.credentialPath,
        clientInstanceId: "crash-user",
      });
      clients.push(connection);
      return connection;
    };
    try {
      const first = runtime(root, boundary);
      processes.push(first);
      const ready = await first.next("ready");
      const connection = await connect(ready);
      const peer = createRemoteProfilePeer(connection);
      const opened = await peer.openWorkspace();
      const submit = (sequenceId: string, text: string) =>
        connection.sendFrame(
          encodeRpcRequest("client.session.submit", sequenceId, {
            sequenceId,
            payload: { text },
            selectionRevision: opened.runtime.selectionRevision,
          }),
        );
      const terminal = notification(connection, "runtime.session.terminal");
      const earlierReply = parseRpcEnvelope(await submit("earlier", "earlier"));
      assert.equal(earlierReply.kind, "response");
      await terminal;
      const earlier = await peer.openWorkspace();
      assert.ok(
        earlier.runtime.transcript.some((entry) =>
          entry.content.includes("Earlier transcript survives."),
        ),
      );
      const approval =
        boundary === "admission"
          ? undefined
          : notification(connection, "runtime.command.approval.pending");
      const submission = submit("crash", "crash");
      // The socket is expected to disappear with the owner; only durable recovery is the oracle.
      const settled = Promise.allSettled([submission]);
      if (approval) {
        const prompt = privateRuntimeCommandApproval(await approval);
        assert.ok(prompt);
        const control = createRemoteProfilePeer(await connect(ready));
        const decision = control.decideCommandApproval(
          {
            approvalId: prompt.approvalId,
            callId: prompt.callId,
            execution: prompt.execution,
            binding: prompt.bindings.decision,
          },
          "allow-once",
        );
        void decision.catch(() => undefined);
      }
      const paused = await first.next("boundary");
      assert.equal(
        paused.submission.effects.filter((effect) => effect.effectId === "crash-command").length,
        boundary === "result" ? 1 : 0,
      );
      if (boundary === "approval")
        assert.ok(paused.approvals.some((receipt) => receipt.decision === "approved"));
      const marker = join(root, "workspace", "effects.txt");
      assert.equal(existsSync(marker), boundary === "result");
      if (boundary === "result") assert.equal(readFileSync(marker, "utf8"), "once\n");
      await first.kill();
      await settled;
      const second = runtime(root, "recovery");
      processes.push(second);
      const restarted = await second.next("ready");
      for (let reconnect = 0; reconnect < 2; reconnect++) {
        const recovered = createRemoteProfilePeer(await connect(restarted));
        const snapshot = await recovered.openWorkspace();
        assert.deepEqual(snapshot.runtime.projection.identity, opened.runtime.projection.identity);
        assert.ok(earlier.runtime.transcript.length > 0);
        for (const entry of earlier.runtime.transcript)
          assert.ok(
            snapshot.runtime.transcript.some(
              (saved) => saved.title === entry.title && saved.content === entry.content,
            ),
          );
        assert.ok(
          snapshot.runtime.transcript.some(
            (entry) =>
              entry.title === "interrupted work" &&
              entry.content.includes("unknown") &&
              entry.content.includes("No automatic replay"),
          ),
        );
        assert.equal((await recovered.getCommandState()).pendingApproval, undefined);
      }
      second.child.send("inspect");
      assert.equal(
        (await second.next("inspected")).requests,
        0,
        "restart/reconnect must not resume provider dispatch",
      );
      assert.equal(existsSync(marker), boundary === "result");
      if (boundary === "result") assert.equal(readFileSync(marker, "utf8"), "once\n");
      const journal = await openJournal(join(root, "state", "journal.sqlite"));
      try {
        const saved = await journal.readSubmission(paused.scope);
        assert.ok(saved);
        const effect = saved.effects.find((entry) => entry.effectId === "crash-command");
        if (boundary === "result") {
          assert.equal(saved.recovery, "outcome-unknown");
          assert.equal(effect?.resultSequence, null);
          assert.equal(effect?.outcome, null);
        } else assert.equal(effect, undefined);
      } finally {
        await journal.close();
      }
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await Promise.all(processes.map((process) => process.close()));
      rmSync(root, { recursive: true, force: true });
    }
  },
  25000,
);

it("SIGKILL during staged migration retains the old generation and writer fence", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-migration-kill-")));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"));
  const processes: ReturnType<typeof runtime>[] = [];
  let connection: PrivateLocalConnection | undefined;
  try {
    const first = runtime(root, "migration");
    processes.push(first);
    const before = await first.next("ready");
    first.child.send("migrate");
    const paused = await first.next("migration");
    assert.equal(paused.fenced, true);
    assert.notEqual(paused.candidate.revision, before.graph.revision);
    await first.kill();
    const second = runtime(root, "migration");
    processes.push(second);
    const after = await second.next("ready");
    assert.deepEqual(after.graph, before.graph);
    assert.deepEqual(after.state, { oldFormat: "preserved" });
    connection = await connectPrivateLocalService({
      socketPath: after.socketPath,
      credentialPath: after.credentialPath,
    });
    await createRemoteProfilePeer(connection).openWorkspace();
    const plugins = await createPluginClient(connection, portableContributionMode).listPlugins();
    assert.equal(plugins.generation, before.graph.revision);
    assert.equal(plugins.packages.length, 1);
    assert.equal(plugins.packages[0]?.binding.manifest.identity.id, "crash");
    assert.equal(plugins.packages[0]?.enabled, true);
    assert.equal(plugins.packages[0]?.state, "active");
    assert.deepEqual(plugins.packages[0]?.remaining, []);
    second.child.send("inspect");
    const inspected = await second.next("inspected");
    assert.deepEqual(inspected.graph, before.graph);
    assert.deepEqual(inspected.state, { oldFormat: "preserved" });
    assert.equal(inspected.requests, 0);
  } finally {
    await connection?.close();
    await Promise.all(processes.map((process) => process.close()));
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 25000);
