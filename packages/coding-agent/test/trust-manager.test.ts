import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../src/core/trust-manager.ts";

const trustManagerModule = fileURLToPath(new URL("../src/core/trust-manager.ts", import.meta.url));

function noop(): void {
  return undefined;
}

/**
 * Runs `store.set(projectPath, decision)` in a separate OS process, gated on
 * `gatePath` existing, so two writers genuinely contend for the trust.json
 * lock instead of racing themselves on one thread.
 */
function runTrustWriter(
  agentDir: string,
  projectPath: string,
  decision: boolean,
  gatePath: string,
): { ready: Promise<void>; done: Promise<void> } {
  const source = `
		import { existsSync } from "node:fs";
		import { ProjectTrustStore } from ${JSON.stringify(trustManagerModule)};
		process.stdout.write("ready\\n");
		const wait = new Int32Array(new SharedArrayBuffer(4));
		while (!existsSync(${JSON.stringify(gatePath)})) Atomics.wait(wait, 0, 0, 5);
		new ProjectTrustStore(${JSON.stringify(agentDir)}).set(${JSON.stringify(projectPath)}, ${JSON.stringify(decision)});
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
      else reject(new Error(`trust writer exited ${String(code)}: ${stderr}`));
    });
  });
  return { ready, done };
}

describe("ProjectTrustStore", () => {
  let tempDir: string;
  let agentDir: string;
  let cwd: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), `trust-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    agentDir = join(tempDir, "agent");
    cwd = join(tempDir, "project");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("stores decisions and inherits from parent directories", () => {
    const store = new ProjectTrustStore(agentDir);
    const parentDir = join(tempDir, "trusted-parent");
    const childDir = join(parentDir, "project");
    mkdirSync(childDir, { recursive: true });

    expect(store.get(childDir)).toBeNull();
    store.set(parentDir, true);
    expect(store.get(childDir)).toBe(true);
    store.set(childDir, false);
    expect(store.get(childDir)).toBe(false);
    store.set(childDir, null);
    expect(store.get(childDir)).toBe(true);
  });

  it("serializes concurrent writers so neither decision is lost", async () => {
    const gate = join(tempDir, "go");
    const projectA = join(tempDir, "project-a");
    const projectB = join(tempDir, "project-b");
    mkdirSync(projectA, { recursive: true });
    mkdirSync(projectB, { recursive: true });

    const writers = [
      runTrustWriter(agentDir, projectA, true, gate),
      runTrustWriter(agentDir, projectB, false, gate),
    ];
    await Promise.all(writers.map((writer) => writer.ready));
    writeFileSync(gate, "go");
    await Promise.all(writers.map((writer) => writer.done));

    const store = new ProjectTrustStore(agentDir);
    expect(store.get(projectA)).toBe(true);
    expect(store.get(projectB)).toBe(false);
    expect(existsSync(gate)).toBe(true);
  });

  it("detects trust-requiring project resources", () => {
    const originalHome = process.env.HOME;
    process.env.HOME = tempDir;
    try {
      mkdirSync(join(tempDir, ".sypi", "agent"), { recursive: true });
      mkdirSync(join(tempDir, ".agents", "skills"), { recursive: true });
      expect(hasTrustRequiringProjectResources(tempDir)).toBe(false);
      expect(hasTrustRequiringProjectResources(cwd)).toBe(false);

      writeFileSync(join(tempDir, ".sypi", "settings.json"), "{}");
      expect(hasTrustRequiringProjectResources(tempDir)).toBe(true);
      rmSync(join(tempDir, ".sypi", "settings.json"), { force: true });

      writeFileSync(join(tempDir, ".sypi", "profile.json"), "{}");
      expect(hasTrustRequiringProjectResources(tempDir)).toBe(true);
      rmSync(join(tempDir, ".sypi", "profile.json"), { force: true });

      writeFileSync(join(tempDir, ".sypi", "profile"), "{}");
      expect(hasTrustRequiringProjectResources(tempDir)).toBe(true);
      rmSync(join(tempDir, ".sypi", "profile"), { force: true });

      mkdirSync(join(cwd, ".sypi"), { recursive: true });
      writeFileSync(join(cwd, ".sypi", "settings.json"), "{}");
      expect(hasTrustRequiringProjectResources(cwd)).toBe(true);

      rmSync(join(cwd, ".sypi"), { recursive: true, force: true });
      mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
      expect(hasTrustRequiringProjectResources(cwd)).toBe(true);
    } finally {
      if (originalHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = originalHome;
      }
    }
  });
});
