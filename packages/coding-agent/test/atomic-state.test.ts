import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { updateAtomicStateObject } from "../src/core/atomic-state.ts";

const bootstrapModule = fileURLToPath(new URL("../src/core/startup-bootstrap.ts", import.meta.url));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface BootstrapChild {
  readonly ready: Promise<void>;
  readonly done: Promise<void>;
}

function noop(): void {
  return undefined;
}

function runBootstrap(projectDir: string, agentDir: string, gate: string): BootstrapChild {
  const source = `
		import { existsSync } from "node:fs";
		import { bootstrapStartupSettings } from ${JSON.stringify(bootstrapModule)};
		process.stdout.write("ready\\n");
		const wait = new Int32Array(new SharedArrayBuffer(4));
		while (!existsSync(${JSON.stringify(gate)})) Atomics.wait(wait, 0, 0, 5);
		bootstrapStartupSettings(${JSON.stringify(projectDir)}, ${JSON.stringify(agentDir)});
	`;
  let markReady: () => void = noop;
  let rejectReady: (error: Error) => void = noop;
  const ready = new Promise<void>((resolve, reject) => {
    markReady = resolve;
    rejectReady = reject;
  });
  const done = new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", source],
      {
        stdio: ["ignore", "pipe", "pipe"],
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
    child.on("error", (error) => {
      rejectReady(error);
      reject(error);
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else {
        const error = new Error(`bootstrap child exited ${String(code)}: ${stderr}`);
        rejectReady(error);
        reject(error);
      }
    });
  });
  return { ready, done };
}

describe("atomic state", () => {
  it("repairs an existing state parent to owner-only permissions", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-atomic-state-"));
    roots.push(root);
    chmodSync(root, 0o755);

    updateAtomicStateObject(join(root, "state.json"), () => ({ ready: true }));

    expect(statSync(root).mode & 0o777).toBe(0o700);
  });

  it("concurrent clean-state bootstraps seed one valid profile without residue", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-atomic-bootstrap-"));
    roots.push(root);
    const projectDir = join(root, "project");
    const agentDir = join(root, "agent");
    const gate = join(root, "go");
    mkdirSync(projectDir);
    const children = [
      runBootstrap(projectDir, agentDir, gate),
      runBootstrap(projectDir, agentDir, gate),
    ];
    await Promise.all(children.map((child) => child.ready));
    writeFileSync(gate, "go");
    await Promise.all(children.map((child) => child.done));

    expect(JSON.parse(readFileSync(join(agentDir, "state.json"), "utf8"))).toEqual({
      activeProfile: "personal",
    });
    expect(JSON.parse(readFileSync(join(agentDir, "profiles", "personal.json"), "utf8"))).toEqual({
      description:
        "your own machine - can run shell commands, edit any file, reach the network, and rewrite git history; only the safety floor refuses destructive commands",
      memory: { autoCapture: true, reSearch: true },
      osc: { hyperlinks: true, marks: true },
      permissions: "personal",
      settings: { theme: "dark" },
      statusline: { contextMeter: true, usageLimit: true },
    });
    expect(
      readdirSync(agentDir).filter((name) => name.endsWith(".lock") || name.endsWith(".tmp")),
    ).toEqual([]);
  });
});
