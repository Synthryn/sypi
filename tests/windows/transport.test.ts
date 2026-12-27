import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { accessProblem, makePrivateDirectory } from "../../packages/protocol/src/private-access.ts";
import { encodeRpcRequest } from "../../packages/protocol/src/rpc-envelope.ts";

const entry = fileURLToPath(new URL("../../apps/sypi/src/main.ts", import.meta.url));
const fixture = fileURLToPath(new URL("../fixtures/local-service-process.ts", import.meta.url));

interface Ready {
  readonly child: ChildProcess;
  readonly socketPath: string;
  readonly userCredentialPath: string;
}

async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((accept) => child.once("exit", accept));
  child.kill("SIGKILL");
  await exited;
}

function openToEveryone(folder: string): void {
  const icacls = win32.join(process.env["SystemRoot"] ?? "", "System32", "icacls.exe");
  const result = spawnSync(icacls, [folder, "/grant", "*S-1-1-0:(OI)(CI)R"], {
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
}

async function connect(ready: Ready, credentialPath = ready.userCredentialPath): Promise<void> {
  const client = await connectPrivateLocalService({
    socketPath: ready.socketPath,
    credentialPath,
  });
  await client.close();
}

const pipeOf = (ready: Ready): string =>
  (JSON.parse(readFileSync(ready.socketPath, "utf8")) as { pipe: string }).pipe;

// Named pipes and access lists exist only on Windows; the Mac tests stand in for them elsewhere.
describe.skipIf(process.platform !== "win32")("the runtime transport on Windows", () => {
  let root: string;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    // TEMP can be spelled with 8.3 short names, which the runtime does not accept as its folder.
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "sypi-transport-")));
    mkdirSync(join(root, "workspace"));
  });

  afterEach(async () => {
    await Promise.all(children.splice(0).map(kill));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  function start(state: string): Promise<Ready> {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", fixture, state, join(root, "workspace")],
      { stdio: ["ignore", "ignore", "pipe", "ipc"] },
    );
    children.push(child);
    let stderr = "";
    child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
    return new Promise((accept, reject) => {
      child.once("message", (message) => {
        const ready = message as { socketPath: string; credentialPaths: { user: string } };
        accept({
          child,
          socketPath: ready.socketPath,
          userCredentialPath: ready.credentialPaths.user,
        });
      });
      child.once("exit", () => reject(new Error(stderr)));
    });
  }

  it("connects over a private pipe and refuses a wrong credential", async () => {
    const state = join(root, "state");
    makePrivateDirectory(state);
    const ready = await start(state);
    expect(pipeOf(ready)).toMatch(/^\\\\\.\\pipe\\sypi-[\w-]{43}$/u);
    await connect(ready);

    const wrong = join(state, "wrong.token");
    writeFileSync(wrong, `${"x".repeat(43)}\n`);
    await expect(connect(ready, wrong)).rejects.toThrow("did not prove");

    // A client that skips the proof is still turned away by the runtime.
    const answer = await new Promise<string>((accept, reject) => {
      const socket = createConnection(pipeOf(ready));
      let received = "";
      socket.on("data", (chunk) => (received += chunk.toString("utf8")));
      socket.once("error", reject);
      socket.once("close", () => accept(received));
      socket.once("connect", () =>
        socket.write(
          encodeRpcRequest("runtime.private.authenticate", "private-auth", {
            token: "x".repeat(43),
            clientInstanceId: "intruder",
          }),
        ),
      );
    });
    expect(answer).not.toContain('"result"');

    await expect(start(state)).rejects.toThrow("already owns");
    await connect(ready);
  });

  it("refuses a state folder that Everyone can read, for the runtime and the client", async () => {
    const open = join(root, "open");
    mkdirSync(open);
    openToEveryone(open);
    await expect(start(open)).rejects.toThrow("owner-only");

    // Made with plain mkdir, so this process has not checked it before it is opened up.
    const later = join(root, "later");
    mkdirSync(later);
    const ready = await start(later);
    openToEveryone(later);
    await expect(connect(ready)).rejects.toThrow("not owner-only");
  });

  it("makes a new SyPi home private when its parent is open to others", () => {
    const open = join(root, "open");
    mkdirSync(open);
    openToEveryone(open);
    const home = join(open, "home");
    const started = spawnSync(
      process.execPath,
      ["--experimental-strip-types", entry, "--version"],
      { encoding: "utf8", env: { ...process.env, SYPI_HOME: home } },
    );
    expect(started.status, started.stderr).toBe(0);
    expect(accessProblem(home, lstatSync(home))).toBeUndefined();
    expect(accessProblem(open, lstatSync(open))).toBe("open-to-others");
  });

  it("starts again after the runtime was killed, on a new pipe", async () => {
    const state = join(root, "state");
    makePrivateDirectory(state);
    const first = await start(state);
    const firstPipe = pipeOf(first);
    await kill(first.child);

    const second = await start(state);
    expect(pipeOf(second)).not.toBe(firstPipe);
    await connect(second);
  });
});
