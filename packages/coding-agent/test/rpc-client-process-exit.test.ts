import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  RpcClient,
  RpcRequestAbortedError,
  RpcTransportClosedError,
} from "../src/modes/rpc/rpc-client.ts";

const tempDirs: string[] = [];

function writeChildScript(contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-rpc-client-exit-"));
  tempDirs.push(dir);
  const path = join(dir, "child.mjs");
  writeFileSync(path, contents);
  return path;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("RpcClient child process failures", () => {
  test("rejects an in-flight request when the child process exits", async () => {
    const client = new RpcClient({
      cliPath: writeChildScript(`
process.stdin.once("data", () => {
  process.exit(43);
});
process.stdin.resume();
`),
    });

    await client.start();

    await expect(client.getCommands()).rejects.toThrow(
      /Agent process exited \(code=43 signal=null\)/,
    );
  });

  test("rejects an in-flight request when its caller aborts", async () => {
    const client = new RpcClient({
      cliPath: writeChildScript(`
process.stdin.resume();
`),
    });

    await client.start();
    const controller = new AbortController();
    const request = client.getCommands({ signal: controller.signal });
    controller.abort("caller stopped");

    await expect(request).rejects.toBeInstanceOf(RpcRequestAbortedError);
    await client.stop();
  });

  test("rejects on stdout EOF and reports intentional stop", async () => {
    const eofClient = new RpcClient({
      cliPath: writeChildScript(`
process.stdout.end();
process.stdin.resume();
`),
    });
    await eofClient.start();
    await expect(eofClient.getCommands()).rejects.toBeInstanceOf(RpcTransportClosedError);
    await eofClient.stop();

    const stoppedClient = new RpcClient({
      cliPath: writeChildScript(`
process.stdin.resume();
`),
    });
    const failures: unknown[] = [];
    stoppedClient.onError((error) => failures.push(error));
    await stoppedClient.start();
    const request = stoppedClient.getCommands();
    const rejected = request.catch((error: unknown) => error);
    await stoppedClient.stop();

    await expect(rejected).resolves.toBeInstanceOf(RpcTransportClosedError);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toBeInstanceOf(RpcTransportClosedError);
  });
});
