import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { execRemote, runSsh } from "../src/ssh.ts";
import { host, settings } from "./helpers.ts";

// Optional: runs only where key auth to localhost already works without any prompt.
const reachable =
  spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=3", "localhost", "true"], {
    stdio: "ignore",
    timeout: 8000,
  }).status === 0;

describe.skipIf(!reachable)("real ssh to localhost", () => {
  it("runs a command with the real binary and reports its exit code", async () => {
    const result = await runSsh(
      host("localhost"),
      settings(),
      execRemote({ command: "printf live; exit 4" }).text,
      { timeoutMs: 15000, outputBytes: 1000, home: homedir() },
    );
    expect(result).toMatchObject({ stdout: "live", exitCode: 4, timedOut: false });
  });
});
