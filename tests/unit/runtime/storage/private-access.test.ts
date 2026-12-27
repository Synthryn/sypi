import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { startPrivateLocalService } from "../../../../packages/runtime/src/service/local-service.ts";
import { readPrivateUtf8 } from "../../../../packages/runtime/src/storage/private-files.ts";

let root: string;
let state: string;
let secret: string;
const platform = Object.getOwnPropertyDescriptor(process, "platform") ?? {};

beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-"));
  state = join(root, "state");
  secret = join(state, "runtime-user.token");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(join(root, "work"), { mode: 0o700 });
  writeFileSync(secret, `${"a".repeat(43)}\n`, { mode: 0o600 });
});
afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", platform);
  rmSync(root, { recursive: true, force: true });
});

// The credential is checked before the socket is looked at, so none has to be listening.
const connect = () =>
  connectPrivateLocalService({
    socketPath: join(state, "runtime.sock"),
    credentialPath: secret,
  });

it("refuses another user's folder and another user's file", async () => {
  const uid = process.getuid?.() ?? -1;
  const getuid = vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
  expect(() => readPrivateUtf8(secret, 64)).toThrow("directory must be owner-owned");
  await expect(connect()).rejects.toThrow("directory belongs to another user");

  // The folder is checked first, so only the file's check sees the other user.
  getuid.mockReturnValueOnce(uid);
  expect(() => readPrivateUtf8(secret, 64)).toThrow("file must be owner-owned");
  // Connecting asks once more, up front, whether ownership can be checked at all.
  getuid.mockReturnValueOnce(uid).mockReturnValueOnce(uid);
  await expect(connect()).rejects.toThrow("credential belongs to another user");
});

it.each(["640", "620", "610", "604", "602", "601"])("refuses a file of mode %s", async (mode) => {
  chmodSync(secret, Number.parseInt(mode, 8));
  expect(() => readPrivateUtf8(secret, 64)).toThrow("file must be owner-owned");
  await expect(connect()).rejects.toThrow("is open to other users");
});

it.each(["750", "720", "710", "705", "702", "701"])("refuses a folder of mode %s", async (mode) => {
  chmodSync(state, Number.parseInt(mode, 8));
  expect(() => readPrivateUtf8(secret, 64)).toThrow("directory must be owner-owned");
  await expect(connect()).rejects.toThrow("directory is not owner-only");
});

it("refuses a file its owner cannot read", async () => {
  chmodSync(secret, 0o200);
  await expect(connect()).rejects.toThrow("is not readable by its owner");
});

it("refuses a socket other users can write to", async () => {
  const service = await startPrivateLocalService({
    stateDirectory: state,
    workspaceDirectory: join(root, "work"),
    dispatch: async () => undefined,
  });
  try {
    chmodSync(service.socketPath, 0o622);
    await expect(connect()).rejects.toThrow("endpoint is unavailable or insecure");
    chmodSync(service.socketPath, 0o600);
    await (await connect()).close();
  } finally {
    await service.close();
  }
});

it("refuses a symbolic link in place of the file", async () => {
  const target = join(root, "elsewhere");
  writeFileSync(target, `${"a".repeat(43)}\n`, { mode: 0o600 });
  rmSync(secret);
  symlinkSync(target, secret);
  expect(() => readPrivateUtf8(secret, 64)).toThrow("ELOOP");
  await expect(connect()).rejects.toThrow("is not a regular file");
});

it("refuses on Windows, saying why", async () => {
  Object.defineProperty(process, "platform", { value: "win32" });
  const why = "cannot check on this system that its files are private";
  expect(() => readPrivateUtf8(secret, 64)).toThrow(why);
  await expect(
    startPrivateLocalService({
      stateDirectory: state,
      workspaceDirectory: join(root, "work"),
      dispatch: async () => undefined,
    }),
  ).rejects.toThrow(why);
  await expect(connect()).rejects.toThrow(why);
});
