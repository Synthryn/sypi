import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateLocalService } from "../../../packages/runtime/src/service/local-service.ts";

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
