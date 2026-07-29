/**
 * CLI smoke test for the compiled binary: it is named after this product, it
 * starts, and it completes a session end to end against the local mock model.
 *
 * Only the binary for THIS platform can be executed here — the other four
 * targets `npm run build:binaries` emits are cross-compiled and unrunnable on
 * a single machine, so this proves the shape of one and the naming of all.
 * Skipped entirely when nothing has been compiled, since the gate does not
 * build binaries.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mockModels, seedAgentDir, type AgentEnv } from "./bench/harness/fixtures.ts";
import { startMockModel, type MockModel } from "./bench/harness/mock-model.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages", "coding-agent", "dist");

/** The host build's binary, and the release binary for this same platform. */
const CANDIDATES = [
  join(DIST, "sypi"),
  join(
    DIST,
    `sypi-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`,
  ),
];

const BINARIES = CANDIDATES.filter((path) => existsSync(path));

interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Drive one headless session to completion. Async on purpose: the mock model
 * serves from this process, so a blocking spawn would deadlock the request the
 * child makes against it.
 */
interface SessionOptions {
  /** Replaces the inherited PATH, to prove what the binary can do without one. */
  readonly path?: string;
  /** Tool allowlist; the default session enables neither find nor grep. */
  readonly tools?: string;
}

function session(
  binary: string,
  env: AgentEnv,
  prompt: string,
  options: SessionOptions = {},
): Promise<Run> {
  const args = ["-p", "--model", "mock/mock-model", "--no-session"];
  if (options.tools !== undefined) args.push("--tools", options.tools);
  const child = spawn(binary, [...args, prompt], {
    cwd: env.projectDir,
    env: {
      ...process.env,
      ...(options.path === undefined ? {} : { PATH: options.path }),
      PI_CODING_AGENT_DIR: env.agentDir,
      PI_SKIP_VERSION_CHECK: "1",
      PI_OFFLINE: "1",
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (stdout += chunk));
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  // Print mode builds its prompt only once stdin reaches EOF.
  child.stdin.end();
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe.skipIf(BINARIES.length === 0)("compiled binary", () => {
  let mock: MockModel;
  let env: AgentEnv;

  beforeAll(async () => {
    mock = await startMockModel(() => ({ text: "smoke-ok", stopReason: "end_turn" }));
    env = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
  });

  afterAll(async () => {
    env.cleanup();
    await mock.close();
  });

  it("is not named after the tree it was forked from", () => {
    // The half-rename this guards: a build that succeeds under the old name.
    expect(existsSync(join(DIST, "pi"))).toBe(false);
    for (const binary of BINARIES) expect(binary).toContain("sypi");
  });

  it.each(BINARIES)("%s reports its version", (binary) => {
    const probe = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 60_000 });
    expect(probe.status).toBe(0);
    expect(probe.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/u);
  });

  it.each(BINARIES)("%s completes a session", async (binary) => {
    const run = await session(binary, env, "say something");
    expect(run.stderr).not.toMatch(/not found|cannot execute/iu);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("smoke-ok");
  });
});

/**
 * The embedded search binaries, proved the only way they can be: by running the
 * compiled artifact with an empty PATH, so nothing on this machine can satisfy
 * the search and only the copy inside the executable can.
 *
 * Release binaries only. The host build a developer gets from `build:binary`
 * embeds nothing — it is compiled straight from the bundle, and on a
 * development machine the tools are on PATH anyway.
 */
const RELEASE_BINARIES = BINARIES.filter((path) => !path.endsWith(`${sep}sypi`));

describe.skipIf(RELEASE_BINARIES.length === 0)("embedded search binaries", () => {
  let mock: MockModel;
  let env: AgentEnv;
  let emptyPath: string;

  beforeAll(async () => {
    // Keyed off transcript length, not a call counter: a token-count probe
    // would consume a counter and the tool call would never be asked for.
    mock = await startMockModel((body) => {
      const messages = (body as { messages?: unknown[] }).messages ?? [];
      return messages.length > 1
        ? { text: "search-ok", stopReason: "end_turn" }
        : {
            stopReason: "tool_use",
            toolCalls: [{ id: "call-find", name: "find", input: { pattern: "*.marker" } }],
          };
    });
    env = seedAgentDir({
      extensions: [],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    writeFileSync(join(env.projectDir, "needle.marker"), "found me\n");
    emptyPath = mkdtempSync(join(tmpdir(), "empty-path-"));
  });

  afterAll(async () => {
    rmSync(emptyPath, { recursive: true, force: true });
    env.cleanup();
    await mock.close();
  });

  it.each(RELEASE_BINARIES)("%s searches with nothing on PATH", async (binary) => {
    const run = await session(binary, env, "find the marker", {
      path: emptyPath,
      tools: "read,find",
    });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("search-ok");
    expect(run.stdout).not.toMatch(/could not be downloaded/iu);
    // Present only if the executable carried fd and unpacked it here.
    const extracted = join(env.agentDir, "bin", `fd${process.platform === "win32" ? ".exe" : ""}`);
    expect(existsSync(extracted)).toBe(true);
    // Running it covers the executable bit and, on macOS, the ad-hoc signature
    // the release asset carries: a broken one is killed rather than reported.
    const probe = spawnSync(extracted, ["--version"], { encoding: "utf8", timeout: 60_000 });
    expect(probe.status).toBe(0);
    expect(probe.stdout).toMatch(/^fd \d+\./u);
  });
});
