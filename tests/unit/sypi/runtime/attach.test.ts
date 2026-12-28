import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ChildProcessModule from "node:child_process";
import {
  buildStamp,
  legacyRuntimeWorkspace,
  recordRuntimeWorkspace,
  runtimeBuild,
} from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import {
  acquirePrivateFileLock,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import {
  attachOrStartRuntime,
  beginEarlyLaunch,
  cancelEarlyLaunch,
  connectedRuntime,
  takeEarlyLaunch,
} from "../../../../apps/sypi/src/runtime/attach.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { eventually } from "../../../helpers/eventually.ts";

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
  cancelEarlyLaunch();
  for (const result of vi.mocked(fork).mock.results)
    if (result.type === "return") result.value.kill("SIGTERM");
  const server = live;
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  live = undefined;
  // Wait for each runtime a test started to release its home.
  await eventually(() => {
    if (existsSync(join(state, "runtime-user.token"))) throw new Error("runtime still running");
  });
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

  it("starts the runtime with a capped young generation", async () => {
    // A start-up-sized allocation burst, then the committed new space, sent back as the startup
    // failure receipt: V8 grows new space to 32 MB unless the fork caps the young generation.
    const probe = join(root, "probe.mjs");
    writeFileSync(
      probe,
      `import { getHeapSpaceStatistics } from "node:v8";
const keep = [];
for (let i = 0; i < 400000; i++) {
  keep.push({ i, s: "x" + i, a: [i, i + 1] });
  if (keep.length > 200000) keep.splice(0, 1000);
}
const space = getHeapSpaceStatistics().find((entry) => entry.space_name === "new_space");
process.send({ kind: "runtime-failed", message: \`new space \${space.space_size}\` });
`,
    );
    const failure = await attachOrStartRuntime(state, first, [], pathToFileURL(probe)).then(
      () => "started",
      (error: unknown) => String(error),
    );
    const size = Number(/new space (\d+)/u.exec(failure)?.[1]);
    expect(size, failure).toBeLessThanOrEqual(4 * 1024 * 1024);
  });

  it("attaches to a live runtime, which serves every folder", async () => {
    await listen();
    recordRuntimeWorkspace(state);
    await expect(attachOrStartRuntime(state, first, [], RUNTIME)).resolves.toEqual(endpoint());
    expect(vi.mocked(fork)).not.toHaveBeenCalled();
  });

  const serving = (workspace: string) => [
    "--state-directory",
    state,
    "--workspace",
    workspace,
    "--idle-timeout-ms",
    "60000",
  ];

  /** What a runtime from before shared runtimes recorded: the one folder it works in. */
  const recordLegacyFolder = (workspace: string) =>
    writePrivateJsonAtomic(
      join(state, "runtime-workspace.json"),
      { workspaceDirectory: realpathSync(workspace) },
      8192,
    );

  it("attaches to a runtime from before shared runtimes from the one folder it works in", async () => {
    await listen();
    recordLegacyFolder(first);
    await expect(attachOrStartRuntime(state, first, [], RUNTIME)).resolves.toEqual(endpoint());
    expect(vi.mocked(fork)).not.toHaveBeenCalled();
  });

  it("replaces an idle runtime from before shared runtimes that works only in another folder", async () => {
    await attachOrStartRuntime(state, first, serving(first), RUNTIME);
    recordLegacyFolder(first);
    await expect(attachOrStartRuntime(state, second, serving(second), RUNTIME)).resolves.toEqual(
      endpoint(),
    );
    expect(vi.mocked(fork)).toHaveBeenCalledTimes(2);
    expect(legacyRuntimeWorkspace(state)).toBeUndefined();
  });

  it("keeps a runtime from before shared runtimes a client is attached to, and says why without a quit hint", async () => {
    await attachOrStartRuntime(state, first, serving(first), RUNTIME);
    recordLegacyFolder(first);
    const attached = await connectPrivateLocalService({
      socketPath: endpoint().socketPath,
      credentialPath: endpoint().userCredentialPath,
    });
    try {
      const refused = await attachOrStartRuntime(state, second, serving(second), RUNTIME).then(
        () => undefined,
        (error: unknown) => String(error),
      );
      expect(refused).toContain(
        `serves ${first} and cannot switch to ${second} because another client is attached`,
      );
      expect(refused).toContain("wait for it, or choose another --state-directory");
      expect(refused).not.toContain("quit that session");
      expect(vi.mocked(fork)).toHaveBeenCalledOnce();
    } finally {
      await attached.close();
    }
  });

  it("attaches to a live runtime that records no folder from any folder", async () => {
    await listen();
    await expect(attachOrStartRuntime(state, second, [], RUNTIME)).resolves.toEqual(endpoint());
    expect(vi.mocked(fork)).not.toHaveBeenCalled();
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
    recordRuntimeWorkspace(state);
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
    const args = ["--state-directory", state, "--workspace", first, "--idle-timeout-ms", "60000"];
    const launches = await Promise.all(
      [0, 1, 2].map(() => attachOrStartRuntime(state, first, args, RUNTIME)),
    );
    expect(launches).toEqual([endpoint(), endpoint(), endpoint()]);
    // Exactly one process owns the endpoint: the others attached instead of replacing it.
    expect(vi.mocked(fork)).toHaveBeenCalledOnce();
  });

  it("a started runtime records the build of the entry it was started from, which a rebuilt entry no longer matches", async () => {
    const args = ["--state-directory", state, "--workspace", first, "--idle-timeout-ms", "60000"];
    await attachOrStartRuntime(state, first, args, RUNTIME);
    const stamp = buildStamp(fileURLToPath(RUNTIME));
    expect(stamp).not.toBe("");
    expect(runtimeBuild(state)).toBe(stamp);
    const rebuilt = join(root, "rebuilt.mjs");
    writeFileSync(rebuilt, "export {};");
    expect(buildStamp(rebuilt)).not.toBe(stamp);
  });

  it("concurrent launchers for two folders share the one runtime that won the lease", async () => {
    const args = (workspace: string) => [
      "--state-directory",
      state,
      "--workspace",
      workspace,
      "--idle-timeout-ms",
      "60000",
    ];
    const launches = await Promise.all([
      attachOrStartRuntime(state, first, args(first), RUNTIME),
      attachOrStartRuntime(state, second, args(second), RUNTIME),
    ]);
    expect(launches).toEqual([endpoint(), endpoint()]);
    expect(vi.mocked(fork)).toHaveBeenCalledOnce();
  });
});

describe("an early launch", () => {
  const lock = () => join(state, "runtime-launch.lock");
  const args = () => ["--state-directory", state, "--workspace", first];

  it("is claimed once, by exactly its own parameters, and shares the runtime with another launcher", async () => {
    beginEarlyLaunch(state, first, args(), RUNTIME);
    expect(fork).toHaveBeenCalledOnce();
    // A concurrent launcher waits for the early launcher's lease and attaches to its runtime.
    const other = attachOrStartRuntime(state, first, args(), RUNTIME);
    expect(takeEarlyLaunch(state, second, args())).toBeUndefined();
    expect(
      takeEarlyLaunch(state, first, [...args(), "--tool-heartbeat-ms", "500"]),
    ).toBeUndefined();
    const early = await takeEarlyLaunch(state, first, args());
    expect(early).toEqual(endpoint());
    await expect(other).resolves.toEqual(early);
    expect(vi.mocked(fork)).toHaveBeenCalledOnce();
    expect(takeEarlyLaunch(state, first, args())).toBeUndefined();
  });

  it("leaves an existing runtime socket to the normal path", async () => {
    await listen();
    beginEarlyLaunch(state, first, args(), RUNTIME);
    expect(takeEarlyLaunch(state, first, args())).toBeUndefined();
    expect(fork).not.toHaveBeenCalled();
    expect(existsSync(lock())).toBe(false);
  });

  it("leaves a busy lease to the launcher holding it", () => {
    const held = acquirePrivateFileLock(join(state, "runtime-launch"));
    try {
      beginEarlyLaunch(state, first, args(), RUNTIME);
      expect(takeEarlyLaunch(state, first, args())).toBeUndefined();
      expect(fork).not.toHaveBeenCalled();
      expect(existsSync(lock())).toBe(true);
    } finally {
      held.release();
    }
  });

  it("releases the lease when the fork throws", () => {
    vi.mocked(fork).mockImplementationOnce(() => {
      throw new Error("spawn failed");
    });
    expect(() => beginEarlyLaunch(state, first, args(), RUNTIME)).toThrowError("spawn failed");
    expect(existsSync(lock())).toBe(false);
    expect(takeEarlyLaunch(state, first, args())).toBeUndefined();
  });

  it("is cancelled with its runtime and lease when the client rejects after it started", async () => {
    beginEarlyLaunch(state, first, args(), RUNTIME);
    expect(fork).toHaveBeenCalledOnce();
    expect(existsSync(lock())).toBe(true);
    const child = vi.mocked(fork).mock.results[0]?.value as ChildProcess;
    const exited = once(child, "exit");
    cancelEarlyLaunch();
    expect(existsSync(lock())).toBe(false);
    expect(takeEarlyLaunch(state, first, args())).toBeUndefined();
    await exited;
    expect(child.killed).toBe(true);
    // Nothing is left serving: the next launcher starts its own runtime.
    expect(existsSync(join(state, "runtime.sock"))).toBe(false);
    cancelEarlyLaunch();
  });

  it("reports a startup failure where the client claims it, and frees the lease", async () => {
    const failing = join(root, "failing-runtime.mjs");
    writeFileSync(
      failing,
      `process.send({ kind: "runtime-failed", message: "journal is locked by another owner" });
setInterval(() => {}, 1000);`,
    );
    beginEarlyLaunch(state, first, args(), pathToFileURL(failing));
    const claimed = takeEarlyLaunch(state, first, args());
    await expect(claimed).rejects.toThrowError(
      "Runtime startup failed: journal is locked by another owner",
    );
    expect(existsSync(lock())).toBe(false);
  });
});

describe("--connect", () => {
  it("only attaches: an empty folder starts nothing", async () => {
    await expect(connectedRuntime(state)).rejects.toThrow("never starts one");
    expect(fork).not.toHaveBeenCalled();
  });

  it("takes the endpoint of whatever already listens in the folder", async () => {
    const server = createServer((socket) => socket.end());
    live = server;
    await new Promise<void>((done) => server.listen(join(state, "runtime.sock"), done));
    await expect(connectedRuntime(state)).resolves.toEqual({
      socketPath: join(state, "runtime.sock"),
      userCredentialPath: join(state, "runtime-user.token"),
    });
  });
});
