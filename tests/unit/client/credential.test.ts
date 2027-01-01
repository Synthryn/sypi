import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type * as FilePromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateLocalService } from "../../../packages/runtime/src/service/local-service.ts";

// Runs once, right after the first look at `path`.
const afterLook = vi.hoisted(() => ({
  path: "",
  run: undefined as (() => void) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FilePromises>();
  const lstat = async (path: string) => {
    const info = await actual.lstat(path);
    if (path === afterLook.path) {
      afterLook.run?.();
      afterLook.run = undefined;
    }
    return info;
  };
  return { ...actual, lstat };
});

let root: string;
let service: Awaited<ReturnType<typeof startPrivateLocalService>>;
let path: string;
let token: string;

beforeEach(async () => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-credential-"));
  for (const name of ["state", "work"]) mkdirSync(join(root, name), { mode: 0o700 });
  service = await startPrivateLocalService({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "work"),
    dispatch: async (frame) => {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("unexpected frame");
      return encodeRpcResponse(call.id, { result: {} });
    },
  });
  path = service.credentialPaths.user;
  token = readFileSync(path, "utf8");
});
afterEach(async () => {
  await service.close();
  rmSync(root, { recursive: true, force: true });
});

const connect = () =>
  connectPrivateLocalService({ socketPath: service.socketPath, credentialPath: path });

it("waits for a runtime that is still writing its credential", async () => {
  writeFileSync(path, "", { mode: 0o600 });
  const connecting = connect();
  setImmediate(() => writeFileSync(path, token));
  const connection = await connecting;
  const reply = await connection.sendFrame(encodeRpcRequest("test.any", "one", {}));
  expect(reply).toEqual(encodeRpcResponse("one", { result: {} }));
  await connection.close();
});

it("waits for a runtime that listens but has not made its socket owner-only yet", async () => {
  chmodSync(service.socketPath, 0o755);
  afterLook.path = service.socketPath;
  afterLook.run = () => chmodSync(service.socketPath, 0o600);
  await (await connect()).close();
  expect(afterLook.run).toBeUndefined();
});

it("names the check that refused the credential", async () => {
  writeFileSync(path, token, { mode: 0o600 });
  chmodSync(path, 0o644);
  await expect(connect()).rejects.toThrow("is open to other users");
  chmodSync(path, 0o600);
  writeFileSync(path, `${"!".repeat(43)}\n`);
  await expect(connect()).rejects.toThrow("is malformed");
  rmSync(path);
  await expect(connect()).rejects.toThrow("is missing");
});
