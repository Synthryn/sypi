/**
 * Two independent sessions each learn a different model's tok/s cap and
 * persist it through saveTempoCache() at roughly the same time. Real child
 * processes (not sequenced calls in one process) so the two writes actually
 * contend for the same on-disk lock, the way two concurrent `sypi` sessions
 * would. Neither session knows about the other's learned cap, so the only
 * way both survive is for saveTempoCache() to merge onto what the lock
 * hands back, not overwrite it with its own stale snapshot.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const tempoCacheModule = fileURLToPath(
  new URL("../src/core/tui/statusline/tempo-cache.ts", import.meta.url),
);

function noop(): void {
  return undefined;
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface SaverChild {
  /** Resolves once the child is blocked on the gate, ready to race. */
  readonly ready: Promise<void>;
  /** Resolves once the child has saved its cap and exited cleanly. */
  readonly done: Promise<void>;
}

/**
 * Spawn a child that blocks until `gate` exists, then saves one learned
 * cap. Mirrors the ready/gate pattern in atomic-state.test.ts so the two
 * children are released together rather than one after the other.
 */
function runSaver(agentDir: string, gate: string, modelId: string, cap: number): SaverChild {
  const source = `
    import { existsSync } from "node:fs";
    import { saveTempoCache } from ${JSON.stringify(tempoCacheModule)};
    process.stdout.write("ready\\n");
    const wait = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(${JSON.stringify(gate)})) Atomics.wait(wait, 0, 0, 5);
    saveTempoCache(new Map([[${JSON.stringify(modelId)}, ${cap}]]));
  `;
  let markReady: () => void = noop;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const done = new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", source],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, SYPI_CODING_AGENT_DIR: agentDir },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.includes("ready\n")) markReady();
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => reject(error));
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`tempo-cache saver exited ${String(code)}: ${stderr}`));
    });
  });
  return { ready, done };
}

describe("saveTempoCache under concurrent writers", () => {
  it("keeps both sessions' learned caps instead of the last writer clobbering the first", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-tempo-race-"));
    roots.push(root);
    const agentDir = join(root, "agent");
    const gateA = join(root, "go-a");
    const gateB = join(root, "go-b");

    // Two children, each racing to persist a cap for a model the other
    // session never saw. Only release the gates once both are already
    // blocked on them, so their lock acquisitions genuinely contend.
    const childA = runSaver(agentDir, gateA, "model-a", 42);
    const childB = runSaver(agentDir, gateB, "model-b", 77);
    await Promise.all([childA.ready, childB.ready]);
    writeFileSync(gateA, "go");
    writeFileSync(gateB, "go");
    await Promise.all([childA.done, childB.done]);

    const cachePath = join(agentDir, "statusline", "tempo-cache.json");
    const cache = JSON.parse(readFileSync(cachePath, "utf8")) as Record<string, number>;
    expect(cache["model-a"]).toBe(42);
    expect(cache["model-b"]).toBe(77);
  });
});
