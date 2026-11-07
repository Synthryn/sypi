import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  recordRuntimeWorkspace,
  runtimeWorkspace,
} from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import { attachOrStartRuntime, beginEarlyLaunch, takeEarlyLaunch } from "./runtime-host.ts";

const RUNTIME = new URL("../../../../packages/runtime/src/main.ts", import.meta.url);
let root: string;
let state: string;
let first: string;
let second: string;
let live: Server | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-runtime-host-")));
  state = join(root, "state");
  first = join(root, "first");
  second = join(root, "second");
  for (const directory of [state, first, second]) mkdirSync(directory, { mode: 0o700 });
});

afterEach(async () => {
  await new Promise<void>((done) => (live ? live.close(() => done()) : done()));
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

async function listen(): Promise<void> {
  const server = createServer((socket) => socket.destroy());
  live = server;
  await new Promise<void>((done) => server.listen(join(state, "runtime.sock"), done));
}

it("attaches only to a live runtime serving the requested workspace", async () => {
  await listen();
  recordRuntimeWorkspace(state, first);
  await expect(attachOrStartRuntime(state, second, [], RUNTIME)).rejects.toThrowError(
    `serves ${first}; quit that session`,
  );
  await expect(attachOrStartRuntime(state, first, [], RUNTIME)).resolves.toEqual({
    socketPath: join(state, "runtime.sock"),
    userCredentialPath: join(state, "runtime-user.token"),
  });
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
  // A runtime whose failed startup leaves a helper alive, so it never exits on its own.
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
  const endpoint = {
    socketPath: join(state, "runtime.sock"),
    userCredentialPath: join(state, "runtime-user.token"),
  };
  expect(launches).toEqual([endpoint, endpoint, endpoint]);
  // Exactly one process owns the endpoint: the remaining launchers attached instead of replacing it.
  expect(runtimeWorkspace(state)).toBe(first);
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
  expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
  const rejected = results.find((result) => result.status === "rejected");
  expect(String((rejected as PromiseRejectedResult).reason)).toMatch(
    /serves .+; quit that session/u,
  );
});

it("an early launch is claimed once, by exactly its own parameters, and shares the runtime with another launcher", async () => {
  const args = ["--state-directory", state, "--workspace", first, "--idle-timeout-ms", "1000"];
  beginEarlyLaunch(args, RUNTIME);
  // A concurrent launcher waits for the early launcher's lease and attaches to its runtime.
  const other = attachOrStartRuntime(state, first, args, RUNTIME);
  expect(takeEarlyLaunch(state, second, args)).toBeUndefined();
  const early = await takeEarlyLaunch(state, first, args);
  expect(early).toEqual({
    socketPath: join(state, "runtime.sock"),
    userCredentialPath: join(state, "runtime-user.token"),
  });
  await expect(other).resolves.toEqual(early);
  expect(runtimeWorkspace(state)).toBe(first);
  expect(takeEarlyLaunch(state, first, args)).toBeUndefined();
});

it("an early launch leaves attach mode and an existing runtime socket to the normal path", async () => {
  beginEarlyLaunch(
    ["--socket-path", join(state, "runtime.sock"), "--user-credential", "x"],
    RUNTIME,
  );
  expect(takeEarlyLaunch(state, first, [])).toBeUndefined();
  await listen();
  const args = ["--state-directory", state, "--workspace", first];
  beginEarlyLaunch(args, RUNTIME);
  expect(takeEarlyLaunch(state, first, args)).toBeUndefined();
});
