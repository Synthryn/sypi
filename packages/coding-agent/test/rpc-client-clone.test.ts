import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { RpcClient } from "../src/modes/rpc/rpc-client.ts";

const tempDirs: string[] = [];

/**
 * A child that answers each command line with `body`, a JS object expression
 * evaluated with `command` in scope. Driving the real transport is the point:
 * stubbing the client's own send would leave framing and correlation untested.
 */
function scriptedChild(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-rpc-client-clone-"));
  tempDirs.push(dir);
  const path = join(dir, "child.mjs");
  writeFileSync(
    path,
    `let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  let index = buffer.indexOf("\\n");
  while (index !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line.length > 0) {
      const command = JSON.parse(line);
      const response = { type: "response", id: command.id, command: command.type, ...(${body}) };
      process.stdout.write(JSON.stringify(response) + "\\n");
    }
    index = buffer.indexOf("\\n");
  }
});
process.stdin.resume();
`,
  );
  return path;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("RpcClient clone", () => {
  test("sends a clone command and returns the agent's answer", async () => {
    const client = new RpcClient({
      cliPath: scriptedChild(
        "{ success: true, data: { cancelled: false, echoedCommand: command.type } }",
      ),
    });
    await client.start();

    try {
      await expect(client.clone()).resolves.toEqual({ cancelled: false, echoedCommand: "clone" });
    } finally {
      await client.stop();
    }
  });

  test("rejects with the agent's own error text when the clone fails", async () => {
    const client = new RpcClient({
      cliPath: scriptedChild('{ success: false, error: "clone refused by extension" }'),
    });
    await client.start();

    try {
      await expect(client.clone()).rejects.toThrow("clone refused by extension");
    } finally {
      await client.stop();
    }
  });
});
