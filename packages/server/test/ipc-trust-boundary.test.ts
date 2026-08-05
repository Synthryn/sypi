import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import * as config from "../src/config.ts";
import { getServerDir, getSocketPath } from "../src/config.ts";
import type { ErrorResponse } from "../src/ipc/protocol.ts";
import { type IpcRequestHandler, startIpcServer } from "../src/ipc/server.ts";

const previousServerDir = process.env.SYPI_SERVER_DIR;
const tempDirs: string[] = [];

function useTempServerDir(mode?: number): string {
  const directory = mkdtempSync(join(tmpdir(), "sypi-server-trust-test-"));
  tempDirs.push(directory);
  const serverDir = join(directory, "server");
  if (mode !== undefined) mkdirSync(serverDir, { mode });
  process.env.SYPI_SERVER_DIR = serverDir;
  return serverDir;
}

const rejectRequest = (): ErrorResponse => ({ type: "error", ok: false, error: "test stub" });

/** The dispatch path is not under test here; only what guards reaching it. */
function stubHandler(): IpcRequestHandler {
  // A plain function cannot satisfy the overloaded call signature on its own.
  return Object.assign(rejectRequest, { openRpcStream: () => undefined }) as IpcRequestHandler;
}

afterEach(() => {
  if (previousServerDir === undefined) delete process.env.SYPI_SERVER_DIR;
  else process.env.SYPI_SERVER_DIR = previousServerDir;
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

describe("server ipc trust boundary", () => {
  it.skipIf(process.platform === "win32")(
    "tightens a state directory that already exists with a wider mode",
    () => {
      const serverDir = useTempServerDir(0o755);
      chmodSync(serverDir, 0o755);
      expect(statSync(serverDir).mode & 0o777).toBe(0o755);

      expect(getServerDir()).toBe(serverDir);
      expect(statSync(serverDir).mode & 0o777).toBe(0o700);
    },
  );

  it.skipIf(process.platform === "win32")("listens on an owner-only socket", async () => {
    useTempServerDir();
    const socketPath = getSocketPath();
    let server: Server | undefined;
    try {
      server = await startIpcServer(stubHandler());
      expect(statSync(socketPath).mode & 0o777).toBe(0o700);
    } finally {
      server?.close();
    }
  });

  // The socket dispatches spawn/stop/RPC with no per-request credential, so the
  // same-uid boundary documented in the README is the whole promise. A stored
  // token would live in a file the same uid can read, and an unused path for one
  // advertises an authentication step that never existed.
  it("exposes no unused auth-file path", () => {
    expect(Object.keys(config)).not.toContain("getAuthPath");
  });
});
