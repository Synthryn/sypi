import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createExitPeer } from "../../../../packages/client/src/exit-peer.ts";

for (const stop of [true, false]) {
  void test(
    `detached runtime exits ${stop ? "after Stop" : "without an attached UI"} at the unattended idle timeout`,
    { timeout: 40_000 },
    async (t) => {
      const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-daemon-"));
      const state = join(directory, "state");
      const work = join(directory, "work");
      mkdirSync(state, { mode: 0o700 });
      mkdirSync(work, { mode: 0o700 });
      const child = fork(
        new URL("../../../../packages/runtime/src/main.js", import.meta.url),
        ["--state-directory", state, "--workspace", work],
        { detached: true, stdio: ["ignore", "ignore", "pipe", "ipc"], execArgv: [] },
      );
      const exited = once(child, "exit");
      let diagnostic = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        diagnostic += chunk.toString();
      });
      t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
      try {
        const [message] = (await once(child, "message")) as [
          { kind: string; socketPath: string; userCredentialPath: string },
        ];
        assert.equal(message.kind, "runtime-ready", diagnostic);
        if (stop) {
          const connection = await connectPrivateLocalService({
            socketPath: message.socketPath,
            credentialPath: message.userCredentialPath,
          });
          try {
            await createExitPeer(connection).quit("stop");
          } finally {
            await connection.close();
          }
        }
        assert.deepEqual(await exited, [0, null], diagnostic);
        assert.throws(() => process.kill(child.pid ?? -1, 0), { code: "ESRCH" });
        assert.equal(existsSync(message.socketPath), false, "idle shutdown retires its endpoint");
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await exited;
        }
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
}
