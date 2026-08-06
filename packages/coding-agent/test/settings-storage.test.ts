import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const settingsStorageModule = fileURLToPath(
  new URL("../src/core/settings-storage.ts", import.meta.url),
);
const roots: string[] = [];

function noop(): void {
  return undefined;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * Runs one `FileSettingsStorage.withLock("global", fn)` call in a separate OS
 * process, gated on `gatePath` existing, so two first writers to a
 * not-yet-existing settings.json genuinely race for the create instead of
 * running sequentially on one thread. `fn` sleeps before returning, holding
 * the window between reading "no file yet" and writing wide open long enough
 * that both processes are guaranteed to land in it together, rather than
 * relying on process-start scheduling to happen to overlap.
 */
function runSettingsWriter(
  cwd: string,
  agentDir: string,
  gatePath: string,
  marker: string,
): { ready: Promise<void>; done: Promise<void> } {
  const source = `
		import { existsSync } from "node:fs";
		import { FileSettingsStorage } from ${JSON.stringify(settingsStorageModule)};
		process.stdout.write("ready\\n");
		const wait = new Int32Array(new SharedArrayBuffer(4));
		while (!existsSync(${JSON.stringify(gatePath)})) Atomics.wait(wait, 0, 0, 5);
		new FileSettingsStorage(${JSON.stringify(cwd)}, ${JSON.stringify(agentDir)}).withLock("global", (current) => {
			Atomics.wait(wait, 0, 0, 100);
			const data = current ? JSON.parse(current) : {};
			data[${JSON.stringify(marker)}] = true;
			return JSON.stringify(data);
		});
	`;
  let markReady: () => void = noop;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const done = new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", source],
      { stdio: ["ignore", "pipe", "pipe"] },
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
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`settings writer exited ${String(code)}: ${stderr}`));
    });
  });
  return { ready, done };
}

describe("FileSettingsStorage", () => {
  it("does not let two first writers to a new settings.json clobber each other", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-settings-storage-"));
    roots.push(root);
    const agentDir = join(root, "agent");
    const projectDir = join(root, "project");
    const gate = join(root, "go");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(projectDir, { recursive: true });

    const writers = [
      runSettingsWriter(projectDir, agentDir, gate, "fromFirst"),
      runSettingsWriter(projectDir, agentDir, gate, "fromSecond"),
    ];
    await Promise.all(writers.map((writer) => writer.ready));
    writeFileSync(gate, "go");
    await Promise.all(writers.map((writer) => writer.done));

    const settingsPath = join(agentDir, "settings.json");
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      fromFirst: true,
      fromSecond: true,
    });
    expect(existsSync(gate)).toBe(true);
  });
});
