import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";
import { workerUrl } from "../../../scripts/worker-url.mjs";

void test("a worker started from a module bundled into a chunk still loads", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "worker-url-")));
  try {
    const host = join(directory, "host.ts");
    const worker = join(directory, "echo-worker.ts");
    await writeFile(
      worker,
      'import { parentPort } from "node:worker_threads";\nparentPort.postMessage("ready");\n',
    );
    await writeFile(
      host,
      'import { Worker } from "node:worker_threads";\nimport { once } from "node:events";\n' +
        "export async function start() {\n" +
        '  const worker = new Worker(new URL("./echo-worker.ts", import.meta.url));\n' +
        '  const [message] = await once(worker, "message");\n' +
        "  await worker.terminate();\n  return message;\n}\n",
    );
    // A lazy import puts the host in chunks/, one folder below the worker the plugin emits.
    const entry = join(directory, "main.ts");
    await writeFile(entry, 'export const load = () => import("./host.ts");\n');
    const bundle = await rolldown({
      input: { main: entry },
      platform: "node",
      external: [/^[^./]/u],
      logLevel: "warn",
      plugins: [workerUrl({ module: host, worker, fileName: "echo-worker.js" })],
    });
    const out = join(directory, "out");
    await bundle.write({
      dir: out,
      format: "esm",
      entryFileNames: "[name].js",
      chunkFileNames: "chunks/[name]-[hash].js",
    });
    await bundle.close();
    const { load } = await import(pathToFileURL(join(out, "main.js")).href);
    const { start } = await load();
    assert.equal(await start(), "ready");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
