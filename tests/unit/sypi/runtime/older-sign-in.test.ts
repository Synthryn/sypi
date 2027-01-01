import { fork } from "node:child_process";
import type * as ChildProcessModule from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPrivateStreamReader } from "../../../../packages/protocol/src/private-stream.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  buildStamp,
  runtimeBuild,
} from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import {
  acquirePrivateFileLock,
  writePrivateJsonAtomic,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { processRuntime } from "../../../../apps/sypi/src/cli/uninstall.ts";
import {
  attachOrStartRuntime,
  findRuntimeEntry,
} from "../../../../apps/sypi/src/runtime/attach.ts";
import { connectRuntimeFor } from "../../../../apps/sypi/src/runtime/open.ts";
import { openPastOlder } from "../../../../apps/sypi/src/runtime/upgrade.ts";
import { isLasting } from "../../../../apps/sypi/src/runtime/lasting.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { ACCESS, connectTo, EXTENSIONS, newClient } from "./connect-only-fixture.ts";

// Real forks, observed: afterEach ends the runtime a test started.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>();
  return { ...actual, fork: vi.fn<typeof actual.fork>(actual.fork) };
});

const ENTRY = new URL("../../../../packages/runtime/src/main.ts", import.meta.url);
const newToken = (): string => `${randomBytes(32).toString("base64url")}\n`;
let root: string;
let state: string;
let workspace: string;
let stop: () => Promise<void> = () => Promise.resolve();

beforeEach(() => {
  vi.mocked(fork).mockClear();
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-older-"));
  state = join(root, "state");
  workspace = join(root, "workspace");
  for (const directory of [state, workspace]) mkdirSync(directory, { mode: 0o700 });
});

afterEach(async () => {
  await stop();
  stop = () => Promise.resolve();
  for (const result of vi.mocked(fork).mock.results)
    if (result.type === "return") result.value.kill("SIGTERM");
  await eventually(() => {
    if (existsSync(join(state, "runtime-user.token"))) throw new Error("runtime still running");
  });
  rmSync(root, { recursive: true, force: true });
});

/**
 * A runtime that signs in and leaves as 0.1.0-alpha.1 does: it closes the connection on a sign-in with
 * any other field than its two and on a wrong token, and leaves once whoever asked is gone, unless
 * `busy`. Returns the methods it was asked for.
 */
async function alpha(options: { busy?: string; build?: unknown } = {}): Promise<string[]> {
  const asked: string[] = [];
  const socketPath = join(state, "runtime.sock");
  const tokenPath = join(state, "runtime-user.token");
  const token = newToken();
  writeFileSync(tokenPath, token, { mode: 0o400 });
  writePrivateJsonAtomic(
    join(state, "runtime-workspace.json"),
    { build: "build" in options ? options.build : "1:1", network: "" },
    8192,
  );
  const lock = acquirePrivateFileLock(socketPath);
  const sockets = new Set<Socket>();
  let retiring = false;
  const server = createServer((socket) => {
    sockets.add(socket);
    let signedIn = false;
    const reader = createPrivateStreamReader((frame) => {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("not a request");
      asked.push(call.method);
      const params = (call.params ?? {}) as Record<string, unknown>;
      const answer = (result: Record<string, string | boolean>) =>
        void socket.write(encodeRpcResponse(call.id, { result }));
      if (!signedIn) {
        const known = Object.keys(params).toSorted().join() === "clientInstanceId,token";
        if (!known || `${String(params["token"])}\n` !== token) throw new Error("refused");
        signedIn = true;
        return answer({ authenticated: true });
      }
      if (call.method !== "client.runtime.retire") throw new Error("not expected");
      retiring = options.busy === undefined;
      answer(retiring ? { status: "retiring" } : { status: "busy", reason: options.busy ?? "" });
    });
    socket.on("data", (data: Buffer) => void reader.push(data).catch(() => socket.destroy()));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      sockets.delete(socket);
      if (retiring) void stop();
    });
  });
  await new Promise<void>((done) => server.listen(socketPath, done));
  chmodSync(socketPath, 0o600);
  let stopped: Promise<void> | undefined;
  stop = () =>
    (stopped ??= new Promise<void>((done) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => {
        for (const path of [tokenPath, join(state, "runtime-workspace.json")])
          rmSync(path, { force: true });
        lock.release();
        done();
      });
    }));
  return asked;
}

/** Replaces the credential by one the running runtime does not take. */
function wrongCredential(): void {
  rmSync(join(state, "runtime-user.token"));
  writeFileSync(join(state, "runtime-user.token"), newToken(), { mode: 0o400 });
}

/** What a start of this version does; the runtime it starts is a real one. */
const start = () =>
  openPastOlder(
    state,
    () => fileURLToPath(ENTRY),
    () =>
      attachOrStartRuntime(
        state,
        workspace,
        ["--state-directory", state, "--workspace", workspace],
        ENTRY,
        (endpoint) =>
          connectPrivateLocalService({
            socketPath: endpoint.socketPath,
            credentialPath: endpoint.userCredentialPath,
          }),
      ),
  );

const SIGN_IN = "runtime.private.authenticate";
const LEAVE = "client.runtime.retire";

describe("a start while 0.1.0-alpha.1 is still running", () => {
  it("replaces it when nothing uses it", async () => {
    const asked = await alpha();
    const connection = await start();
    expect(asked).toEqual([SIGN_IN, SIGN_IN, LEAVE]);
    expect(runtimeBuild(state)).toBe(buildStamp(fileURLToPath(ENTRY)));
    expect(fork).toHaveBeenCalledOnce();
    await connection.close();
  });

  it.each(["a run is active or queued", "another client is attached to this runtime"])(
    "ends and leaves it alone when %s",
    async (busy) => {
      const asked = await alpha({ busy });
      const refusal = await start().catch((error: unknown) => error);
      expect(String(refusal)).toContain(
        "An older version of SyPi is still running. Close its windows, or wait for its run to end",
      );
      expect(isLasting(refusal)).toBe(true);
      expect(asked).toEqual([SIGN_IN, SIGN_IN, LEAVE]);
      expect(fork).not.toHaveBeenCalled();
      expect(existsSync(join(state, "runtime.sock"))).toBe(true);
    },
  );

  it("tries a wrong credential twice and only supposes an older version", async () => {
    const asked = await alpha();
    wrongCredential();
    await expect(start()).rejects.toThrowError(
      /authentication failed\. An older version of SyPi may still be running/u,
    );
    expect(asked).toEqual([SIGN_IN, SIGN_IN]);
    expect(fork).not.toHaveBeenCalled();
  });

  it.each([
    { what: "of this build", build: buildStamp(fileURLToPath(ENTRY)) },
    { what: "without a build", build: undefined },
    { what: "with an unreadable build", build: 7 },
  ])("tries once at a runtime $what", async ({ build }) => {
    const asked = await alpha({ build });
    wrongCredential();
    await expect(start()).rejects.toThrowError(/^private runtime authentication failed$/u);
    expect(asked).toEqual([SIGN_IN]);
  });

  it("is stopped by an uninstall when nothing uses it", async () => {
    const asked = await alpha();
    await expect(processRuntime.retire(state)).resolves.toBeUndefined();
    await processRuntime.waitForExit(state);
    expect(asked).toEqual([SIGN_IN, SIGN_IN, LEAVE]);
    expect(processRuntime.alive(state)).toBe(false);
  });

  it("is left alone by an uninstall while it is used, and by one it refuses twice", async () => {
    const asked = await alpha({ busy: "a run is active or queued" });
    await expect(processRuntime.retire(state)).resolves.toBe(
      "an older version of SyPi: a run is active or queued",
    );
    expect(asked).toEqual([SIGN_IN, SIGN_IN, LEAVE]);
    wrongCredential();
    await expect(processRuntime.retire(state)).rejects.toThrowError(
      /An older version of SyPi may still be running: close its windows, then run again/u,
    );
    expect(asked).toHaveLength(5);
    expect(existsSync(join(state, "runtime.sock"))).toBe(true);
  });

  it("is asked once by an uninstall when it is of this build", async () => {
    const asked = await alpha({ build: buildStamp(fileURLToPath(findRuntimeEntry())) });
    wrongCredential();
    await expect(processRuntime.retire(state)).rejects.toThrowError(
      /^private runtime authentication failed$/u,
    );
    expect(asked).toEqual([SIGN_IN]);
  });

  it("never asks someone else's runtime to leave", async () => {
    const asked = await alpha();
    const window = connectRuntimeFor(
      connectTo(state),
      workspace,
      newClient(),
      1000,
      ACCESS,
      EXTENSIONS,
      () => "",
    );
    await expect(window).rejects.toThrowError(/^private runtime authentication failed$/u);
    expect(asked).toEqual([SIGN_IN]);
  });
});
