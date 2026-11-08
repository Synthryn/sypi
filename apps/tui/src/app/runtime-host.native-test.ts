import assert from "node:assert/strict";
import { ChildProcess, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as immediate, setTimeout as delay } from "node:timers/promises";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";

import { runCommandLine } from "../main.tsx";
import {
  attachOrStartRuntime,
  beginEarlyLaunch,
  cancelEarlyLaunch,
  takeEarlyLaunch,
} from "./runtime-host.ts";
import { acquirePrivateFileLock } from "../../../../packages/runtime/src/storage/private-files.ts";

void test("CLI rejection cancels the early child and releases its launch lease", async (t) => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cli-rejection-"));
  const state = join(directory, "state");
  const work = join(directory, "work");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });
  const args = ["--state-directory", state, "--workspace", work, "--search-key", "Escape"];
  const argv = process.argv;
  const exitCode = process.exitCode;
  const diagnostics: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => {
    diagnostics.push(chunk.toString());
    return true;
  });
  const kill = t.mock.method(ChildProcess.prototype, "kill");
  try {
    beginEarlyLaunch(args, new URL("../../../../packages/runtime/src/main.js", import.meta.url));
    assert.equal(existsSync(join(state, "runtime-launch.lock")), true);
    process.argv = [process.execPath, "sypi", ...args];
    runCommandLine();
    await immediate();
    assert.match(diagnostics.join(""), /conflict/iu);
    assert.equal(process.exitCode, 1);
    const child = kill.mock.calls[0]?.this as ChildProcess | undefined;
    assert.ok(child?.killed, "the CLI rejection must terminate the real early child");
    assert.equal(existsSync(join(state, "runtime-launch.lock")), false);
    assert.equal(takeEarlyLaunch(state, work, args), undefined);
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    assert.equal(child.signalCode, "SIGTERM");
    // A new launcher can acquire the released lease.
    const lease = acquirePrivateFileLock(join(state, "runtime-launch"));
    lease.release();
  } finally {
    cancelEarlyLaunch();
    for (const call of kill.mock.calls) {
      const child = call.this as ChildProcess;
      if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    }
    process.argv = argv;
    process.exitCode = exitCode;
    rmSync(directory, { recursive: true, force: true });
  }
});
for (const stop of [true, false]) {
  void test(
    `detached runtime exits ${stop ? "after Stop" : "without an attached UI"} at the unattended idle timeout`,
    { timeout: 160_000 },
    async (t) => {
      const idleTimeoutMs = 2_000;
      const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-daemon-"));
      const state = join(directory, "state");
      const work = join(directory, "work");
      mkdirSync(state, { mode: 0o700 });
      mkdirSync(work, { mode: 0o700 });
      let releaseResponse!: () => void;
      const responseGate = new Promise<void>((resolve) => {
        releaseResponse = resolve;
      });
      let requestStarted!: () => void;
      const requested = new Promise<void>((resolve) => {
        requestStarted = resolve;
      });
      const server = createServer((request, response) => {
        request.resume();
        request.on("end", () => {
          requestStarted();
          void responseGate.then(() => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                id: "idle-control",
                object: "chat.completion",
                created: 1,
                model: "idle-model",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "Finished." },
                    finish_reason: "stop",
                  },
                ],
              }),
            );
            return null;
          });
        });
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const child = fork(
        new URL("../../../../packages/runtime/src/main.js", import.meta.url),
        [
          "--state-directory",
          state,
          "--workspace",
          work,
          "--idle-timeout-ms",
          String(idleTimeoutMs),
          "--provider-kind",
          "chat-completions",
          "--provider-account",
          "idle-account",
          "--provider-model",
          "idle-model",
          "--provider-credential-reference",
          "idle-credential",
          "--provider-model-reference",
          "idle-model",
          "--provider-label",
          "Local idle control",
          "--provider-options",
          JSON.stringify({
            "chat-completions": {
              service: "local",
              local: {
                endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`,
                capabilities: "none",
              },
            },
          }),
        ],
        {
          detached: true,
          stdio: ["ignore", "ignore", "pipe", "ipc"],
          execArgv: [],
        },
      );
      let exitedAt: number | undefined;
      const exited = once(child, "exit").then((result) => {
        exitedAt = performance.now();
        return result;
      });
      let diagnostic = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        diagnostic += chunk.toString();
      });
      t.signal.addEventListener("abort", () => child.kill("SIGKILL"), {
        once: true,
      });
      let connection: PrivateLocalConnection | undefined;
      try {
        const [message] = (await Promise.race([
          once(child, "message"),
          exited.then(() => {
            throw new Error(`runtime exited before readiness: ${diagnostic}`);
          }),
        ])) as [{ kind: string; socketPath: string; userCredentialPath: string }];
        assert.equal(message.kind, "runtime-ready", diagnostic);
        const connectionOptions = {
          socketPath: message.socketPath,
          credentialPath: message.userCredentialPath,
        };
        const staysAlive = async (milliseconds: number, reason: string) => {
          assert.equal(
            await Promise.race([
              exited.then(() => "exited"),
              delay(milliseconds, "alive", { signal: t.signal }),
            ]),
            "alive",
            `${reason}: ${diagnostic}`,
          );
          assert.equal(child.exitCode, null, diagnostic);
          assert.equal(child.signalCode, null, diagnostic);
        };
        connection = await connectPrivateLocalService(connectionOptions);
        if (!stop) {
          const peer = createRemoteProfilePeer(connection);
          const initial = await peer.openWorkspace();
          await peer.selectProfile(initial.runtime.profile.id);
          const selected = await peer.openWorkspace();
          const submitted = parseRpcEnvelope(
            await connection.sendFrame(
              encodeRpcRequest("client.session.submit", "idle-submit", {
                sequenceId: "idle-submission",
                selectionRevision: selected.runtime.selectionRevision ?? "",
                payload: { text: "Keep working" },
              }),
            ),
          );
          assert.equal(submitted.kind, "response");
          assert.equal("error" in submitted, false, JSON.stringify(submitted));
          await Promise.race([
            requested,
            exited.then(() => {
              throw new Error(`runtime exited before starting work: ${diagnostic}`);
            }),
          ]);
          await createExitPeer(connection).quit("continue");
          await connection.close();
          connection = undefined;
          await staysAlive(
            idleTimeoutMs + 200,
            "retained work prevents reclamation without clients",
          );
          connection = await connectPrivateLocalService(connectionOptions);
          assert.equal((await createExitPeer(connection).state()).active, true);
          releaseResponse();
        }
        await createExitPeer(connection).quit("stop");
        assert.equal((await createExitPeer(connection).state()).active, false);
        await staysAlive(idleTimeoutMs + 200, "attached clients prevent reclamation without work");
        const detachedAt = performance.now();
        await connection.close();
        connection = undefined;
        await staysAlive(
          idleTimeoutMs - 200,
          "reclamation must not precede the configured deadline",
        );
        assert.deepEqual(await exited, [0, null], diagnostic);
        assert.ok(
          exitedAt !== undefined && exitedAt - detachedAt >= idleTimeoutMs,
          "exit must follow the full configured idle interval",
        );
        assert.throws(() => process.kill(child.pid ?? -1, 0), {
          code: "ESRCH",
        });
        assert.equal(existsSync(message.socketPath), false, "idle shutdown retires its endpoint");
      } finally {
        releaseResponse();
        await connection?.close();
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await exited;
        }
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
}

function readPid(path: string): number {
  const owner = JSON.parse(readFileSync(path, "utf8")) as { pid: number };
  return owner.pid;
}

function reap(pid: number | undefined): void {
  try {
    if (pid !== undefined) process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

// A killed launcher (kill -9, SIGHUP on window close) leaves its detached runtime running,
// either already serving or still starting.
for (const signal of ["SIGKILL", "SIGHUP"] as const) {
  for (const phase of ["serving", "starting"] as const) {
    void test(`relaunch after the launcher gets ${signal} while the runtime is ${phase} attaches`, async () => {
      const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-relaunch-"));
      const state = join(directory, "state");
      const work = join(directory, "work");
      mkdirSync(state, { mode: 0o700 });
      mkdirSync(work, { mode: 0o700 });
      const args = ["--state-directory", state, "--workspace", work];
      const hostUrl = new URL("./runtime-host.js", import.meta.url).href;
      const launcher = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const { attachOrStartRuntime } = await import(${JSON.stringify(hostUrl)});
await attachOrStartRuntime(${JSON.stringify(state)}, ${JSON.stringify(work)}, ${JSON.stringify(args)});
process.stdout.write("ready");
setInterval(() => {}, 1000);`,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const starting = join(state, "runtime-starting.pid");
      let launched: number | undefined;
      let owner: number | undefined;
      try {
        if (phase === "serving") {
          await once(launcher.stdout, "data");
          launched = readPid(join(state, "runtime.sock.lock"));
        } else {
          while (!existsSync(starting)) await delay(5);
          launched = readPid(starting);
        }
        const exited = once(launcher, "exit");
        launcher.kill(signal);
        await exited;
        const endpoint = await attachOrStartRuntime(state, work, args);
        assert.equal(endpoint.socketPath, join(state, "runtime.sock"));
        owner = readPid(join(state, "runtime.sock.lock"));
        // A runtime still starting may die with its launcher's IPC channel; a serving one must not.
        if (phase === "serving") assert.equal(owner, launched);
      } finally {
        launcher.kill("SIGKILL");
        reap(launched);
        reap(owner);
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }
}

void test("relaunch after a crashed runtime starts a replacement", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-relaunch-"));
  const state = join(directory, "state");
  const work = join(directory, "work");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(work, { mode: 0o700 });
  const args = ["--state-directory", state, "--workspace", work];
  const lock = join(state, "runtime.sock.lock");
  let first: number | undefined;
  let second: number | undefined;
  try {
    await attachOrStartRuntime(state, work, args);
    first = readPid(lock);
    process.kill(first, "SIGKILL");
    await delay(200);
    await attachOrStartRuntime(state, work, args);
    second = readPid(lock);
    assert.notEqual(second, first);
  } finally {
    reap(first);
    reap(second);
    rmSync(directory, { recursive: true, force: true });
  }
});
