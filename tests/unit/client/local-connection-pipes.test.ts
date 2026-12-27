import type * as ChildProcessModule from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import { startPrivateLocalService } from "../../../packages/runtime/src/service/local-service.ts";

// Stands in for the PowerShell that reads a folder's access list on Windows.
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcessModule>()),
  spawnSync: () => ({
    status: 0,
    stdout: "me S-1-5-21-1\nowner S-1-5-21-1\nallow S-1-5-21-1\nend\n",
  }),
}));

// On the host a "pipe name" is a Unix socket of that odd name in the working folder, so the whole
// pipe handshake runs for real.
const platform = process.platform;
const started = process.cwd();
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-pipe-")));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  process.chdir(root);
  Object.defineProperty(process, "platform", { value: "win32" });
  vi.stubEnv("SystemRoot", "C:\\Windows");
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  vi.unstubAllEnvs();
  process.chdir(started);
  rmSync(root, { recursive: true, force: true });
});

const start = () =>
  startPrivateLocalService({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
    dispatch: async () => undefined,
  });

const pipeName = (socketPath: string): string => {
  const record = JSON.parse(readFileSync(socketPath, "utf8")) as { pipe: string };
  return record.pipe;
};

it("names a new pipe for each runtime inside the state folder and admits only its credential", async () => {
  const first = await start();
  const firstPipe = pipeName(first.socketPath);
  expect(firstPipe).toMatch(/^\\\\\.\\pipe\\sypi-[\w-]{43}$/u);
  await expect(start()).rejects.toThrow("already owns");

  const client = await connectPrivateLocalService({
    socketPath: first.socketPath,
    credentialPath: first.credentialPaths.user,
  });
  await client.close();

  writeFileSync(first.credentialPaths.user, `${"x".repeat(43)}\n`);
  await expect(
    connectPrivateLocalService({
      socketPath: first.socketPath,
      credentialPath: first.credentialPaths.user,
    }),
  ).rejects.toThrow("did not prove");
  await first.close();

  const second = await start();
  expect(pipeName(second.socketPath)).not.toBe(firstPipe);
  await second.close();
});

it("never sends the credential to a listener that took over a dead runtime's pipe name", async () => {
  const state = join(root, "state");
  const pipe = `\\\\.\\pipe\\sypi-${"a".repeat(43)}`;
  const token = "t".repeat(43);
  writeFileSync(join(state, "runtime.sock"), JSON.stringify({ pipe }), { mode: 0o600 });
  writeFileSync(join(state, "runtime-user.token"), `${token}\n`, { mode: 0o600 });
  let received = "";
  const peers: Socket[] = [];
  const squatter = createServer((socket) => {
    peers.push(socket);
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
      socket.end(
        `${JSON.stringify({ jsonrpc: "2.0", id: "private-challenge", result: { proofs: ["no"] } })}\n`,
      );
    });
  });
  await new Promise<void>((accept) => squatter.listen(pipe, accept));
  try {
    await expect(
      connectPrivateLocalService({
        socketPath: join(state, "runtime.sock"),
        credentialPath: join(state, "runtime-user.token"),
      }),
    ).rejects.toThrow("did not prove");
    expect(received).toContain("runtime.private.challenge");
    expect(received).not.toContain(token);
  } finally {
    for (const peer of peers) peer.destroy();
    squatter.close();
  }
});
