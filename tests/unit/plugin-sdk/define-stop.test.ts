import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

const root = mkdtempSync(join(tmpdir(), "sypi-define-stop-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const define = new URL("../../../packages/plugin-sdk/src/define.ts", import.meta.url).href;

/** Runs a plugin whose host closes the connection, and returns how it ended. */
async function ended(name: string, stop: string) {
  const file = join(root, `${name}.mjs`);
  writeFileSync(
    file,
    `import { definePlugin } from ${JSON.stringify(define)};\n` +
      `definePlugin({ name: "demo", declarations: [], stop: ${stop} });\n`,
  );
  const child = spawn(process.execPath, [file], {
    stdio: ["pipe", "ignore", "pipe"],
    env: {
      ...process.env,
      SYPI_PLUGIN_PACKAGE: JSON.stringify({ origin: "local:demo", id: "demo", version: "1.0.0" }),
      SYPI_PLUGIN_REGISTRY_REVISION: "r1",
    },
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  child.stdin.end();
  const [code, signal] = (await once(child, "close")) as [number | null, string | null];
  return { code, signal, stderr };
}

it("waits for a plugin's asynchronous cleanup", async () => {
  const result = await ended(
    "slow",
    `async () => { await new Promise((done) => setTimeout(done, 50)); process.stderr.write("cleaned"); }`,
  );
  expect(result).toMatchObject({ code: 0, stderr: expect.stringContaining("cleaned") });
});

it("ends a plugin whose cleanup never settles", async () => {
  const result = await ended("stuck", `() => new Promise(() => setInterval(() => {}, 1_000))`);
  expect(result).toMatchObject({ code: 0, signal: null });
}, 15_000);

it("still exits, naming the fault, when cleanup fails", async () => {
  const result = await ended("broken", `async () => { throw new Error("cleanup broke"); }`);
  expect(result).toMatchObject({ code: 0, stderr: expect.stringContaining("cleanup broke") });
});
