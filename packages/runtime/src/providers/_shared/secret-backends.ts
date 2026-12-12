import { spawnSync, type SpawnSyncOptions } from "node:child_process";

/** Where credential secret bytes live. The file backend is the explicit headless fallback. */
type CredentialStorageKind = "macos-keychain" | "libsecret" | "file";

export interface CredentialProtection {
  readonly storage: CredentialStorageKind;
  /** Present only when secrets are NOT protected by an OS secret store. */
  readonly warning?: string;
}

/** One stored credential as listed: its account and the auth.json it was saved for, when recorded. */
export interface SecretItem {
  readonly account: string;
  readonly store: string | undefined;
}

/**
 * Synchronous OS secret store. Accounts are opaque ASCII names chosen by the caller. `store` is the
 * auth.json path a secret belongs to, recorded beside it so `sypi --credentials prune` can tell
 * whether its home still exists; `list` never returns secret bytes.
 */
export interface SecretBackend {
  readonly kind: Exclude<CredentialStorageKind, "file">;
  read(account: string): string | undefined;
  write(account: string, value: string, store?: string): void;
  remove(account: string): void;
  list(): SecretItem[];
}

const KEYCHAIN_SERVICE = "sypi-credentials";
export const HEADLESS_WARNING =
  "No OS secret store is available (macOS Keychain or Secret Service/libsecret); " +
  "credentials are stored unencrypted in an owner-only (0600) file. " +
  "Anyone with access to this user account or its backups can read them.";

type Spawn = (
  command: string,
  args: readonly string[],
  options: SpawnSyncOptions & { encoding: "utf8" },
) => {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error | undefined;
};

interface BackendEnvironment {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly spawn?: Spawn;
}

const TIMEOUT_MS = 15_000;
// `security -i` reads at most ~4095 bytes per command line; larger input is split into extra
// (bogus) commands. A chunk plus the command prefix must stay below that.
const MACOS_CHUNK = 2_800;
const MACOS_NOT_FOUND = 44;
const SAFE_ACCOUNT = /^[A-Za-z0-9._/#-]{1,200}$/u;
const SAFE_VALUE = /^[A-Za-z0-9_-]*$/u;
// A chunk, the command and this label must fit one `security -i` line; a longer path is left
// unrecorded, which only makes the item unlabeled (never pruned without --include-unlabeled).
const MAX_LABEL = 1_000;
const LIST_BUFFER = 67_108_864;
const PROBE_ACCOUNT = "probe/availability";

/** Paths go into the store as base64url: no spaces or quotes for `security -i` to split on. */
function encodeStore(store: string | undefined): string | undefined {
  if (store === undefined) return undefined;
  const label = Buffer.from(store, "utf8").toString("base64url");
  return label.length <= MAX_LABEL ? label : undefined;
}

function decodeStore(label: string | undefined): string | undefined {
  if (label === undefined || label === "" || !SAFE_VALUE.test(label)) return undefined;
  return Buffer.from(label, "base64url").toString("utf8");
}

/** Keeps SyPi's own accounts, folding macOS chunks (`name#0`, `name#1`) into one item. */
function items(found: readonly { account: string; label: string | undefined }[], chunked: boolean) {
  const byAccount = new Map<string, SecretItem>();
  for (const { account: name, label } of found) {
    const base = chunked ? name.replace(/#\d+$/u, "") : name;
    if (!SAFE_ACCOUNT.test(base) || base === PROBE_ACCOUNT) continue;
    const store = byAccount.get(base)?.store ?? decodeStore(label);
    byAccount.set(base, { account: base, store });
  }
  return [...byAccount.values()];
}

function account(value: string): string {
  if (!SAFE_ACCOUNT.test(value)) throw new Error("Invalid secret-store account");
  return value;
}

function run(
  spawn: Spawn,
  env: NodeJS.ProcessEnv,
  command: string,
  args: readonly string[],
  input?: string,
  maxBuffer = 4_194_304,
) {
  const result = spawn(command, args, {
    encoding: "utf8",
    env,
    timeout: TIMEOUT_MS,
    maxBuffer,
    stdio: ["pipe", "pipe", "pipe"],
    ...(input === undefined ? {} : { input }),
  });
  return result;
}

/** macOS login keychain through `/usr/bin/security`; secret bytes never enter argv. */
function macosKeychain(spawn: Spawn, env: NodeJS.ProcessEnv): SecretBackend {
  const security = (args: readonly string[], input?: string) =>
    run(spawn, env, "security", args, input);
  const chunkName = (name: string, index: number) => `${account(name)}#${index}`;
  const readChunk = (name: string, index: number): string | undefined => {
    const result = security([
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      chunkName(name, index),
      "-w",
    ]);
    if (result.status === MACOS_NOT_FOUND) return undefined;
    if (result.status !== 0) throw new Error("OS keychain read failed");
    return result.stdout.replace(/\n$/u, "");
  };
  const removeChunk = (name: string, index: number): boolean => {
    const result = security([
      "delete-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      chunkName(name, index),
    ]);
    if (result.status === MACOS_NOT_FOUND) return false;
    if (result.status !== 0) throw new Error("OS keychain delete failed");
    return true;
  };
  return {
    kind: "macos-keychain",
    read(name) {
      const parts: string[] = [];
      for (let index = 0; ; index += 1) {
        const part = readChunk(name, index);
        if (part === undefined) break;
        parts.push(part);
      }
      return parts.length === 0 ? undefined : parts.join("");
    },
    write(name, value, store) {
      if (!SAFE_VALUE.test(value) || value.length === 0)
        throw new Error("Secret-store value must be base64url");
      const label = encodeStore(store);
      const comment = label === undefined ? "" : `-j ${label} `;
      let count = 0;
      for (let offset = 0; offset < value.length; offset += MACOS_CHUNK) {
        const command =
          `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${chunkName(name, count)} ` +
          `${comment}-w ${value.slice(offset, offset + MACOS_CHUNK)}\n`;
        const result = security(["-i"], command);
        if (result.status !== 0 || /\bsecurity: /u.test(result.stderr))
          throw new Error("OS keychain write failed");
        count += 1;
      }
      // Drop stale chunks of a longer previous value under the same account.
      while (removeChunk(name, count)) count += 1;
    },
    remove(name) {
      for (let index = 0; removeChunk(name, index); index += 1);
    },
    list() {
      // Without -d the dump holds attributes only, never a password.
      const result = run(spawn, env, "security", ["dump-keychain"], undefined, LIST_BUFFER);
      if (result.status !== 0) throw new Error("OS keychain list failed");
      const found = result.stdout.split(/^keychain: /mu).flatMap((block) => {
        const attribute = (name: string) =>
          new RegExp(`^\\s+"${name}"<blob>="([^"]*)"$`, "mu").exec(block)?.[1];
        const name = attribute("acct");
        if (!/^class: "genp"$/mu.test(block) || attribute("svce") !== KEYCHAIN_SERVICE) return [];
        return name === undefined ? [] : [{ account: name, label: attribute("icmt") }];
      });
      return items(found, true);
    },
  };
}

/** Secret Service (GNOME Keyring, KWallet, ...) through `secret-tool`; secret goes on stdin. */
export function libsecret(spawn: Spawn, env: NodeJS.ProcessEnv): SecretBackend {
  const tool = (args: readonly string[], input?: string) =>
    run(spawn, env, "secret-tool", args, input);
  const attributes = (name: string) => ["service", KEYCHAIN_SERVICE, "account", account(name)];
  return {
    kind: "libsecret",
    read(name) {
      const result = tool(["lookup", ...attributes(name)]);
      if (result.status === 0) return result.stdout;
      if (result.status === 1 && result.stderr.trim() === "") return undefined;
      throw new Error("OS secret store read failed");
    },
    write(name, value, store) {
      if (!SAFE_VALUE.test(value) || value.length === 0)
        throw new Error("Secret-store value must be base64url");
      const label = encodeStore(store);
      const result = tool(
        [
          "store",
          "--label=SyPi credential",
          ...attributes(name),
          ...(label === undefined ? [] : ["store", label]),
        ],
        value,
      );
      if (result.status !== 0) throw new Error("OS secret store write failed");
    },
    remove(name) {
      const result = tool(["clear", ...attributes(name)]);
      if (result.status !== 0 && result.status !== 1) throw new Error("OS secret store failed");
    },
    list() {
      const result = run(
        spawn,
        env,
        "secret-tool",
        ["search", "--all", "service", KEYCHAIN_SERVICE],
        undefined,
        LIST_BUFFER,
      );
      if (result.status === 1 && result.stdout.trim() === "") return [];
      if (result.status !== 0) throw new Error("OS secret store list failed");
      // The search prints each secret too (`secret = ...`); only attribute lines are read.
      const found = result.stdout.split(/^\[/mu).flatMap((block) => {
        const attribute = (name: string) =>
          new RegExp(`^attribute\\.${name} = (.*)$`, "mu").exec(block)?.[1];
        const name = attribute("account");
        return name === undefined ? [] : [{ account: name, label: attribute("store") }];
      });
      return items(found, false);
    },
  };
}

/** Reads alone succeed on a locked or non-interactive keychain; only a write round trip proves use. */
function probe(backend: SecretBackend): boolean {
  const name = PROBE_ACCOUNT;
  try {
    backend.write(name, "cHJvYmU");
    const ok = backend.read(name) === "cHJvYmU";
    backend.remove(name);
    return ok;
  } catch {
    return false;
  }
}

type StoreMode = "auto" | "file" | "keychain";

export function credentialStoreMode(env: NodeJS.ProcessEnv): StoreMode {
  const value = env["SYPI_CREDENTIAL_STORE"];
  if (value === undefined || value === "" || value === "auto") return "auto";
  if (value === "file" || value === "keychain") return value;
  throw new Error("SYPI_CREDENTIAL_STORE must be auto, file or keychain");
}

export interface ResolvedStorage {
  readonly backend: SecretBackend | undefined;
  readonly protection: CredentialProtection;
}

/**
 * Pick the secret store. `auto` uses the OS store when it answers a probe and otherwise falls
 * back to the owner-only file with an explicit warning; `keychain` refuses to fall back.
 */
export function resolveSecretStorage(
  environment: BackendEnvironment = {
    platform: process.platform,
    env: process.env,
  },
): ResolvedStorage {
  const mode = credentialStoreMode(environment.env);
  if (mode === "file")
    return { backend: undefined, protection: { storage: "file", warning: HEADLESS_WARNING } };
  const spawn: Spawn =
    environment.spawn ?? ((command, args, options) => spawnSync(command, args, options));
  const backend =
    environment.platform === "darwin"
      ? macosKeychain(spawn, environment.env)
      : environment.platform === "linux"
        ? libsecret(spawn, environment.env)
        : undefined;
  if (backend !== undefined && probe(backend))
    return { backend, protection: { storage: backend.kind } };
  if (mode === "keychain")
    throw new Error("SYPI_CREDENTIAL_STORE=keychain but no OS secret store is available");
  return { backend: undefined, protection: { storage: "file", warning: HEADLESS_WARNING } };
}
