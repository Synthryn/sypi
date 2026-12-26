import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import {
  CredentialStore,
  assertCredentialSecret,
} from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import {
  HEADLESS_WARNING,
  resolveSecretStorage,
} from "../../../../../packages/runtime/src/providers/_shared/secret-backends.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Fake `security` / `secret-tool` executables that keep their vault in $FAKE_VAULT and log
// argv. The fake `security -i` reproduces the real tool's ~4095-byte command-line limit.
const SECURITY = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const vault = process.env.FAKE_VAULT;
fs.appendFileSync(path.join(vault, "..", "argv.log"), JSON.stringify(process.argv.slice(2)) + "\\n");
if (fs.existsSync(path.join(vault, "..", "fail")) && process.argv.includes("-i")) { console.error("security: fail"); process.exit(1); }
const file = (a) => path.join(vault, Buffer.from(a).toString("hex"));
function run(args, out) {
  const a = args[args.indexOf("-a") + 1];
  if (args[0] === "find-generic-password") {
    if (!fs.existsSync(file(a))) return 44;
    out.push(fs.readFileSync(file(a), "utf8") + "\\n");
    return 0;
  }
  if (args[0] === "delete-generic-password") {
    if (!fs.existsSync(file(a))) return 44;
    fs.rmSync(file(a));
    return 0;
  }
  if (args[0] === "add-generic-password") {
    fs.writeFileSync(file(a), args[args.indexOf("-w") + 1]);
    return 0;
  }
  return 1;
}
if (process.argv[2] === "-i") {
  const lines = fs.readFileSync(0, "utf8").split("\\n").filter(Boolean);
  for (const line of lines) {
    if (line.length > 4095) { console.error("security: unknown command " + line.slice(4095, 4100)); process.exit(0); }
    run(line.split(" "), []);
  }
  process.exit(0);
}
const out = [];
const status = run(process.argv.slice(2), out);
process.stdout.write(out.join(""));
process.exit(status);
`;
const SECRET_TOOL = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const vault = process.env.FAKE_VAULT;
fs.appendFileSync(path.join(vault, "..", "argv.log"), JSON.stringify(process.argv.slice(2)) + "\\n");
const args = process.argv.slice(2);
const a = args[args.indexOf("account") + 1];
const file = path.join(vault, Buffer.from(a).toString("hex"));
if (args[0] === "store") { fs.writeFileSync(file, fs.readFileSync(0, "utf8")); process.exit(0); }
if (args[0] === "lookup") { if (!fs.existsSync(file)) process.exit(1); process.stdout.write(fs.readFileSync(file, "utf8")); process.exit(0); }
if (args[0] === "clear") { fs.rmSync(file, { force: true }); process.exit(0); }
process.exit(2);
`;

function sandbox(tool: "security" | "secret-tool" | undefined) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cred-"));
  temporaryRoots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  const bin = join(root, "bin");
  const vault = join(root, "vault");
  for (const directory of [state, workspace, bin, vault]) mkdirSync(directory, { mode: 0o700 });
  if (tool) {
    const executable = join(bin, tool);
    writeFileSync(executable, tool === "security" ? SECURITY : SECRET_TOOL);
    chmodSync(executable, 0o755);
  }
  const env = { PATH: bin, FAKE_VAULT: vault } as NodeJS.ProcessEnv;
  const platform = tool === "security" ? "darwin" : "linux";
  const open = (extra: NodeJS.ProcessEnv = {}) =>
    new CredentialStore(
      state,
      workspace,
      resolveSecretStorage({ platform, env: { ...env, ...extra } }),
    );
  const authFile = join(state, "auth", "auth.json");
  return {
    open,
    vault,
    authFile,
    state,
    workspace,
    env,
    argv: () => readFileSync(join(root, "argv.log"), "utf8"),
    vaultSize: () => readdirSync(vault).length,
  };
}

const binding = (accountId: string) => ({
  provider: "responses",
  accountId,
  model: "gpt-x",
  kind: "responses",
});
// Longer than the 4095-byte `security -i` line limit and with a distinctive prefix.
const LONG = "tok" + "AbCdEf0123".repeat(1500);

describe.each([["security" as const], ["secret-tool" as const]])(
  "OS secret store via %s",
  (tool) => {
    it("keeps secret bytes out of auth.json and argv and round-trips them", () => {
      const box = sandbox(tool);
      const store = box.open();
      expect(store.protection).toEqual({
        storage: tool === "security" ? "macos-keychain" : "libsecret",
      });
      const saved = store.save(binding("a"), {
        type: "oauth",
        accessToken: LONG,
        refreshToken: "refresh-secret-value",
        expiresAt: 4_000_000_000_000,
      });
      const file = readFileSync(box.authFile, "utf8");
      expect(file).not.toContain("AbCdEf0123");
      expect(file).not.toContain("refresh-secret-value");
      expect(box.argv()).not.toContain("AbCdEf0123");
      expect(box.argv()).not.toContain("refresh-secret-value");
      expect(box.vaultSize()).toBeGreaterThan(0);
      const reopened = box.open().get(saved.id);
      expect(reopened.secret).toEqual(saved.secret);
      expect(reopened.revision).toBe(saved.revision);
    });

    it("rotation replaces the old entry and logout removes every entry", () => {
      const box = sandbox(tool);
      const store = box.open();
      const first = store.save(binding("a"), { type: "api-key", apiKey: LONG });
      const entries = box.vaultSize();
      const second = store.rotate(first.id, first.revision, {
        type: "api-key",
        apiKey: "short-key",
      });
      expect(box.vaultSize()).toBe(tool === "security" ? 1 : entries);
      expect(box.open().get(first.id).secret).toEqual({ type: "api-key", apiKey: "short-key" });
      expect(() =>
        store.rotate(first.id, first.revision, { type: "api-key", apiKey: "x-key" }),
      ).toThrow("Credential changed during refresh");
      store.logout(second.id);
      expect(box.vaultSize()).toBe(0);
      expect(box.open().records()).toEqual([]);
    });

    it("migrates legacy inline secrets into the OS store on open", () => {
      const box = sandbox(tool);
      const legacy = box.open({ SYPI_CREDENTIAL_STORE: "file" });
      expect(legacy.protection.warning).toBe(HEADLESS_WARNING);
      const record = legacy.save(binding("a"), { type: "api-key", apiKey: "legacy-inline-key" });
      expect(readFileSync(box.authFile, "utf8")).toContain("legacy-inline-key");
      const migrated = box.open();
      expect(readFileSync(box.authFile, "utf8")).not.toContain("legacy-inline-key");
      expect(migrated.get(record.id).secret).toEqual({
        type: "api-key",
        apiKey: "legacy-inline-key",
      });
      expect(box.vaultSize()).toBe(1);
    });
  },
);

describe("held values for masking", () => {
  it("never asks the OS store, and lists a value once this process has read or saved it", () => {
    const box = sandbox("security");
    const saver = box.open();
    const first = saver.save(binding("a"), { type: "api-key", apiKey: "first-held-key" });
    saver.save(binding("b"), { type: "api-key", apiKey: "second-held-key" });
    expect(saver.values().toSorted()).toEqual(["first-held-key", "second-held-key"]);

    const reopened = box.open();
    const before = box.argv();
    expect(reopened.values()).toEqual([]);
    expect(box.argv()).toBe(before);
    const seen: string[] = [];
    reopened.onChange(() => seen.push("changed"));
    reopened.get(first.id);
    expect(seen).toEqual(["changed"]);
    expect(reopened.values()).toEqual(["first-held-key"]);
    reopened.get(first.id);
    expect(seen).toEqual(["changed"]);
  });

  it("skips a record missing from the OS store instead of failing the others", () => {
    const box = sandbox("security");
    const store = box.open();
    store.save(binding("a"), { type: "api-key", apiKey: "kept-held-key" });
    const gone = store.save(binding("b"), { type: "api-key", apiKey: "gone-held-key" });
    rmSync(box.vault, { recursive: true });
    mkdirSync(box.vault, { mode: 0o700 });
    expect(box.open().values()).toEqual([]);
    expect(() => box.open().get(gone.id)).toThrow("missing from the OS secret store");
  });
});

describe("OS secret store failures", () => {
  it("a failing keychain write fails the save and leaves the credential file unchanged", () => {
    const box = sandbox("security");
    const store = box.open();
    store.save(binding("a"), { type: "api-key", apiKey: "first-key-value" });
    const before = readFileSync(box.authFile, "utf8");
    writeFileSync(join(box.vault, "..", "fail"), "");
    expect(() => store.save(binding("b"), { type: "api-key", apiKey: "second-key-value" })).toThrow(
      "OS keychain write failed",
    );
    expect(readFileSync(box.authFile, "utf8")).toBe(before);
  });

  it("a record held by the OS store is refused, not silently emptied, when the store is gone", () => {
    const box = sandbox("secret-tool");
    const record = box.open().save(binding("a"), { type: "api-key", apiKey: "held-key-value" });
    const headless = new CredentialStore(
      box.state,
      box.workspace,
      resolveSecretStorage({ platform: "linux", env: { PATH: "", SYPI_CREDENTIAL_STORE: "file" } }),
    );
    expect(() => headless.get(record.id)).toThrow("unavailable");
  });
});

describe("headless fallback", () => {
  it("falls back when reads work but writes are refused (locked, non-interactive keychain)", () => {
    const box = sandbox("security");
    writeFileSync(join(box.vault, "..", "fail"), "");
    const store = box.open();
    expect(store.protection).toEqual({ storage: "file", warning: HEADLESS_WARNING });
    expect(box.vaultSize()).toBe(0);
  });

  it("falls back to the 0600 file with an explicit warning when no OS store answers", () => {
    const box = sandbox(undefined);
    const store = box.open();
    expect(store.protection).toEqual({ storage: "file", warning: HEADLESS_WARNING });
    store.save(binding("a"), { type: "api-key", apiKey: "inline-key-value" });
    expect(readFileSync(box.authFile, "utf8")).toContain("inline-key-value");
  });

  it("refuses to fall back when the keychain is required", () => {
    const box = sandbox(undefined);
    expect(() => box.open({ SYPI_CREDENTIAL_STORE: "keychain" })).toThrow("no OS secret store");
  });

  it("rejects an unknown storage mode", () => {
    const box = sandbox(undefined);
    expect(() => box.open({ SYPI_CREDENTIAL_STORE: "vault" })).toThrow(
      "must be auto, file or keychain",
    );
  });

  it("a platform without a supported store falls back", () => {
    const resolved = resolveSecretStorage({ platform: "win32", env: {} });
    expect(resolved.backend).toBeUndefined();
    expect(resolved.protection.warning).toBe(HEADLESS_WARNING);
  });
});

describe("assertCredentialSecret", () => {
  const aws = {
    type: "aws",
    accessKeyId: "AKIAABCDEFGHIJKLMNOP",
    secretAccessKey: "secret-value",
  };
  it("accepts a well-formed secret and refuses a missing or mistyped one", () => {
    expect(() => assertCredentialSecret(aws)).not.toThrow();
    // A number would pass the key-id pattern by coercion; the secret must hold a string.
    expect(() => assertCredentialSecret({ ...aws, accessKeyId: 1_234_567_890_123_456 })).toThrow(
      /token set/u,
    );
    expect(() => assertCredentialSecret(null)).toThrow(/token set/u);
  });
});

it("lets a short placeholder key appear in settings, and never a real-length one", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-short-key-"));
  temporaryRoots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace);
  const store = new CredentialStore(
    state,
    workspace,
    resolveSecretStorage({ platform: "linux", env: { PATH: "", SYPI_CREDENTIAL_STORE: "file" } }),
  );
  const account = { ...binding("none-server"), optionsJson: '{"route":"none"}' };
  expect(() => store.save(account, { type: "api-key", apiKey: "none" })).not.toThrow();
  expect(() =>
    store.save(binding("sk-realistic-key"), { type: "api-key", apiKey: "sk-realistic-key" }),
  ).toThrow("must not contain secret bytes");
});
