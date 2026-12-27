import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { pruneCredentials } from "../../../../../packages/runtime/src/providers/_shared/credential-prune.ts";
import { CredentialStore } from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import {
  resolveSecretStorage,
  type SecretBackend,
} from "../../../../../packages/runtime/src/providers/_shared/secret-backends.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Fake `security` / `secret-tool` that keep {secret, label} per account in $FAKE_VAULT and print
// the real tools' listing formats: `security dump-keychain` attribute blocks (with another
// service's item beside SyPi's) and `secret-tool search --all` blocks, secret line included.
const SECURITY = `const fs = require("node:fs"), path = require("node:path");
const vault = process.env.FAKE_VAULT;
const file = (a) => path.join(vault, Buffer.from(a).toString("hex"));
function run(args, out) {
  const at = (flag) => args.indexOf(flag) < 0 ? undefined : args[args.indexOf(flag) + 1];
  const a = at("-a");
  if (args[0] === "dump-keychain") {
    out.push('keychain: "/k"\\nversion: 512\\nclass: "genp"\\nattributes:\\n    "acct"<blob>="mail"\\n    "svce"<blob>="other"\\n');
    for (const name of fs.readdirSync(vault)) {
      const item = JSON.parse(fs.readFileSync(path.join(vault, name), "utf8"));
      const acct = Buffer.from(name, "hex").toString();
      const icmt = item.label === undefined ? "<NULL>" : '"' + item.label + '"';
      out.push('keychain: "/k"\\nversion: 512\\nclass: "genp"\\nattributes:\\n    0x00000007 <blob>="sypi-credentials"\\n    "acct"<blob>="' + acct + '"\\n    "icmt"<blob>=' + icmt + '\\n    "svce"<blob>="sypi-credentials"\\n');
    }
    return 0;
  }
  if (args[0] === "find-generic-password") {
    if (!fs.existsSync(file(a))) return 44;
    out.push(JSON.parse(fs.readFileSync(file(a), "utf8")).secret + "\\n");
    return 0;
  }
  if (args[0] === "delete-generic-password") {
    if (!fs.existsSync(file(a))) return 44;
    fs.rmSync(file(a));
    return 0;
  }
  if (args[0] === "add-generic-password") {
    fs.writeFileSync(file(a), JSON.stringify({ secret: at("-w"), label: at("-j") }));
    return 0;
  }
  return 1;
}
if (process.argv[2] === "-i") {
  for (const line of fs.readFileSync(0, "utf8").split("\\n").filter(Boolean)) run(line.split(" "), []);
  process.exit(0);
}
const out = [];
const status = run(process.argv.slice(2), out);
process.stdout.write(out.join(""));
process.exit(status);
`;
const SECRET_TOOL = `const fs = require("node:fs"), path = require("node:path");
const vault = process.env.FAKE_VAULT;
const args = process.argv.slice(2);
const at = (name) => args.indexOf(name, 1) < 0 ? undefined : args[args.indexOf(name, 1) + 1];
if (args[0] === "search") {
  const names = fs.readdirSync(vault);
  for (const name of names) {
    const item = JSON.parse(fs.readFileSync(path.join(vault, name), "utf8"));
    process.stdout.write("[/org/freedesktop/secrets/collection/login/" + name + "]\\nlabel = SyPi credential\\nsecret = " + item.secret + "\\nattribute.service = sypi-credentials\\nattribute.account = " + Buffer.from(name, "hex").toString() + "\\n" + (item.label === undefined ? "" : "attribute.store = " + item.label + "\\n"));
  }
  process.exit(names.length === 0 ? 1 : 0);
}
const file = path.join(vault, Buffer.from(at("account")).toString("hex"));
if (args[0] === "store") { fs.writeFileSync(file, JSON.stringify({ secret: fs.readFileSync(0, "utf8"), label: at("store") })); process.exit(0); }
if (args[0] === "lookup") { if (!fs.existsSync(file)) process.exit(1); process.stdout.write(JSON.parse(fs.readFileSync(file, "utf8")).secret); process.exit(0); }
if (args[0] === "clear") { fs.rmSync(file, { force: true }); process.exit(0); }
process.exit(2);
`;

const binding = (accountId: string) => ({
  provider: "responses",
  accountId,
  model: "gpt-x",
  kind: "responses",
});
const KEY = { type: "api-key" as const, apiKey: "sk-test-secret-value" };
// Longer than one macOS keychain chunk, so the item is stored as `name#0`, `name#1`, ...
const LONG = { type: "api-key" as const, apiKey: "k" + "AbCdEf0123".repeat(600) };

function machine(tool: "security" | "secret-tool") {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-prune-"));
  temporaryRoots.push(root);
  const bin = join(root, "bin");
  const vault = join(root, "vault");
  const workspace = join(root, "workspace");
  for (const directory of [bin, vault, workspace]) mkdirSync(directory, { mode: 0o700 });
  writeFileSync(join(bin, tool), tool === "security" ? SECURITY : SECRET_TOOL);
  const storage = resolveSecretStorage({
    platform: tool === "security" ? "darwin" : "linux",
    env: { PATH: bin, FAKE_VAULT: vault },
    // Named to node, not started by their `#!` line, which Windows does not read.
    spawn: (command, args, options) =>
      spawnSync(process.execPath, [join(bin, command), ...args], options),
  });
  const backend = storage.backend;
  if (backend === undefined) throw new Error("the fake store was not usable");
  /** A home's state directory with one provider credential saved through the real store. */
  const home = (name: string, secret: typeof KEY = KEY) => {
    const state = join(root, name, "state");
    const store = new CredentialStore(state, workspace, storage);
    return { state, store, record: store.save(binding(name), secret) };
  };
  return { root, backend, home };
}

const accounts = (backend: SecretBackend) => backend.list().map((item) => item.account);

describe.each([["security" as const], ["secret-tool" as const]])("listing via %s", (tool) => {
  it("lists each saved credential once with the auth.json it was saved for, never another service's", () => {
    const { backend, home } = machine(tool);
    const { state, store, record } = home("long", LONG);
    expect(backend.list()).toEqual([
      {
        account: expect.stringMatching(new RegExp(`/${record.id}/${record.revision}$`, "u")),
        store: store.path,
      },
    ]);
    expect(store.path).toBe(join(state, "auth", "auth.json"));
  });
});

function scene(tool: "security" | "secret-tool") {
  const world = machine(tool);
  const current = world.home("current");
  const live = world.home("live");
  const deleted = world.home("deleted", LONG);
  rmSync(join(world.root, "deleted"), { recursive: true });
  // A record dropped from an auth.json that still exists, its keychain item left behind.
  const dropped = world.home("dropped");
  writeFileSync(dropped.store.path, JSON.stringify({ version: 1, credentials: [] }));
  // Saved before SyPi recorded the home: one of another home, one of the current home.
  world.backend.write("0123456789abcdef/legacy/1", "c2VjcmV0");
  const currentScope = accounts(world.backend)
    .find((name) => name.includes(current.record.id))
    ?.split("/")[0];
  world.backend.write(`${currentScope}/old/1`, "c2VjcmV0");
  return { ...world, current, live, deleted, dropped };
}
const run = (
  world: ReturnType<typeof scene>,
  apply: boolean,
  includeUnlabeled = false,
  stateDirectories = [world.current.state],
) => pruneCredentials({ backend: world.backend, stateDirectories, apply, includeUnlabeled });

describe.each([["security" as const], ["secret-tool" as const]])("pruning via %s", (tool) => {
  it("a dry run sorts orphaned, unlabeled and kept credentials and deletes nothing", () => {
    const world = scene(tool);
    const before = new Set(accounts(world.backend));
    const report = run(world, false);
    expect(new Set(report.orphaned.map((item) => item.account))).toEqual(
      new Set(
        [world.deleted.record, world.dropped.record].map((record) =>
          [...before].find((name) => name.includes(record.id)),
        ),
      ),
    );
    expect(report.unlabeled.map((item) => item.account)).toEqual(["0123456789abcdef/legacy/1"]);
    expect(report).toMatchObject({ kept: 3, removed: 0 });
    expect(new Set(accounts(world.backend))).toEqual(before);
  });

  it("--apply removes every chunk of the orphaned ones and keeps unlabeled, live and current ones", () => {
    const world = scene(tool);
    expect(run(world, true)).toMatchObject({ removed: 2 });
    const left = accounts(world.backend);
    expect(left).toHaveLength(4);
    expect(left.some((name) => name.includes(world.deleted.record.id))).toBe(false);
    expect(left.some((name) => name.includes(world.dropped.record.id))).toBe(false);
    expect(world.current.store.get(world.current.record.id).secret).toEqual(KEY);
    expect(world.live.store.get(world.live.record.id).secret).toEqual(KEY);
  });

  it("--include-unlabeled also removes legacy items but never the current home's", () => {
    const world = scene(tool);
    expect(run(world, true, true)).toMatchObject({ removed: 3 });
    const left = accounts(world.backend);
    expect(left).toHaveLength(3);
    expect(left).not.toContain("0123456789abcdef/legacy/1");
    expect(left.filter((name) => name.endsWith("/old/1"))).toHaveLength(1);
    expect(world.current.store.get(world.current.record.id).secret).toEqual(KEY);
  });

  it("keeps a credential whose auth.json cannot be read rather than guess", () => {
    const world = scene(tool);
    writeFileSync(world.live.store.path, "{not json");
    expect(
      run(world, true).orphaned.some((item) => item.account.includes(world.live.record.id)),
    ).toBe(false);
    expect(accounts(world.backend).some((name) => name.includes(world.live.record.id))).toBe(true);
  });

  it("keeps a credential whose auth.json fails to read for any reason but absence", () => {
    const world = scene(tool);
    // EISDIR: the path exists but is not a readable file, so the home may still be alive.
    rmSync(world.live.store.path);
    mkdirSync(world.live.store.path);
    expect(
      run(world, true).orphaned.some((item) => item.account.includes(world.live.record.id)),
    ).toBe(false);
    expect(accounts(world.backend).some((name) => name.includes(world.live.record.id))).toBe(true);
  });

  it("keeps every store of the given homes even when their auth.json is gone", () => {
    const world = scene(tool);
    rmSync(join(world.root, "live"), { recursive: true });
    const report = run(world, true, true, [world.current.state, world.live.state]);
    expect(report.orphaned.some((item) => item.account.includes(world.live.record.id))).toBe(false);
    expect(accounts(world.backend).some((name) => name.includes(world.live.record.id))).toBe(true);
  });
});
