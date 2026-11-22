import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ChildProcessModule from "node:child_process";
import {
  recordRuntimeWorkspace,
  runtimeWorkspace,
} from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import { attachOrStartRuntime } from "./attach.ts";

// Real forks, observed: afterEach ends every runtime a test started.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>();
  return { ...actual, fork: vi.fn<typeof actual.fork>(actual.fork) };
});

const RUNTIME = new URL("../../../../packages/runtime/src/main.ts", import.meta.url);
let root: string;
let state: string;
let first: string;
let second: string;
let live: Server | undefined;

beforeEach(() => {
  vi.mocked(fork).mockClear();
  root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-attach-")));
  state = join(root, "state");
  first = join(root, "first");
  second = join(root, "second");
  for (const directory of [state, first, second]) mkdirSync(directory, { mode: 0o700 });
});

afterEach(async () => {
  for (const result of vi.mocked(fork).mock.results)
    if (result.type === "return") (result.value as ChildProcess).kill("SIGTERM");
  const server = live;
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  live = undefined;
  // A runtime started by a test leaves on its idle timeout; wait for it to release its home.
  for (
    let waited = 0;
    existsSync(join(state, "runtime-user.token")) && waited < 10_000;
    waited += 50
  )
    await delay(50);
  rmSync(root, { recursive: true, force: true });
});

const endpoint = () => ({
  socketPath: join(state, "runtime.sock"),
  userCredentialPath: join(state, "runtime-user.token"),
});

async function listen(): Promise<void> {
  const server = createServer((socket) => socket.destroy());
  live = server;
  await new Promise<void>((done) => server.listen(join(state, "runtime.sock"), done));
}

describe("attaching to the runtime", () => {
  it("reports why the forked runtime could not start", async () => {
    const missing = join(root, "missing-state");
    await expect(
      attachOrStartRuntime(
        missing,
        first,
        ["--state-directory", missing, "--workspace", first],
        RUNTIME,
      ),
    ).rejects.toThrowError(
      /Runtime startup failed: private runtime state directory must be pre-created/u,
    );
  });

  it("attaches only to a live runtime serving the requested workspace", async () => {
    await listen();
    recordRuntimeWorkspace(state, first);
    await expect(attachOrStartRuntime(state, second, [], RUNTIME)).rejects.toThrowError(
      `serves ${first}; quit that session`,
    );
    await expect(attachOrStartRuntime(state, first, [], RUNTIME)).resolves.toEqual(endpoint());
  });

  it("refuses a live runtime that does not report its workspace", async () => {
    await listen();
    await expect(attachOrStartRuntime(state, first, [], RUNTIME)).rejects.toThrowError(
      "does not report its workspace",
    );
  });

  it("starts a replacement when a crashed runtime left its socket behind", async () => {
    // Only a killed listener leaves its socket entry behind, as a SIGKILLed runtime does.
    const holder = spawn(
      process.execPath,
      [
        "-e",
        `require("node:net").createServer().listen(process.argv[1], () => console.log("up"))`,
        join(state, "runtime.sock"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await once(holder.stdout, "data");
    holder.kill("SIGKILL");
    await once(holder, "exit");
    recordRuntimeWorkspace(state, first);
    // The replacement is attempted rather than attached; its absent workspace makes it fail.
    const absent = join(root, "absent");
    await expect(
      attachOrStartRuntime(
        state,
        first,
        ["--state-directory", state, "--workspace", absent],
        RUNTIME,
      ),
    ).rejects.toThrowError(/^Runtime startup failed: /u);
  });

  it("reports a startup failure even when the failed runtime keeps running", async () => {
    const lingering = join(root, "lingering-runtime.mjs");
    writeFileSync(
      lingering,
      `setInterval(() => {}, 1000);
process.send({ kind: "runtime-failed", message: "journal is locked by another owner" });`,
    );
    await expect(
      attachOrStartRuntime(state, first, [], pathToFileURL(lingering)),
    ).rejects.toThrowError("Runtime startup failed: journal is locked by another owner");
  });

  it("concurrent launchers on a fresh home attach to the one runtime that won the lease", async () => {
    const args = ["--state-directory", state, "--workspace", first, "--idle-timeout-ms", "1000"];
    const launches = await Promise.all(
      [0, 1, 2].map(() => attachOrStartRuntime(state, first, args, RUNTIME)),
    );
    expect(launches).toEqual([endpoint(), endpoint(), endpoint()]);
    // Exactly one process owns the endpoint: the others attached instead of replacing it.
    expect(runtimeWorkspace(state)).toBe(first);
    expect(vi.mocked(fork)).toHaveBeenCalledOnce();
  });

  it("a launcher that loses the lease to another workspace's runtime reports that mismatch", async () => {
    const args = (workspace: string) => [
      "--state-directory",
      state,
      "--workspace",
      workspace,
      "--idle-timeout-ms",
      "1000",
    ];
    const results = await Promise.allSettled([
      attachOrStartRuntime(state, first, args(first), RUNTIME),
      attachOrStartRuntime(state, second, args(second), RUNTIME),
    ]);
    expect(results.map((result) => result.status).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const rejected = results.find((result) => result.status === "rejected");
    expect(String(rejected?.reason)).toMatch(/serves .+; quit that session/u);
  });
});
