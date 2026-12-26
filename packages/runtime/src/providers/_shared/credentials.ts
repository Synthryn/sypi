import { createHash, randomUUID } from "node:crypto";
import { isRecord, oneOf } from "../../../../protocol/src/value-guards.ts";
import { join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../../storage/private-files.ts";
import {
  credentialStoreMode,
  resolveSecretStorage,
  type CredentialProtection,
  type ResolvedStorage,
} from "./secret-backends.ts";

export type OAuthProvider =
  | "anthropic"
  | "openai-codex"
  | "github-copilot"
  | "kimi-code"
  | "muse-code"
  | "xai-oauth";
export type CloudProvider = "aws" | "vertex" | "entra";
export interface CredentialBinding {
  provider: string;
  accountId: string;
  model: string;
  kind: string;
  optionsJson?: string;
}
/**
 * `external` carries no secret bytes: the cloud credential is resolved at send time from the
 * process environment or a vendor shared-config file and is never persisted by SyPi.
 */
export type CredentialSecret =
  | { type: "api-key"; apiKey: string }
  | { type: "oauth"; accessToken: string; refreshToken: string; expiresAt: number }
  | { type: "aws"; accessKeyId: string; secretAccessKey: string; sessionToken?: string }
  | { type: "vertex-service-account"; clientEmail: string; privateKey: string }
  | { type: "entra-client"; tenantId: string; clientId: string; clientSecret: string }
  | {
      type: "external";
      cloud: CloudProvider;
      source: "environment" | "shared-config";
      profile?: string;
    };
export interface CredentialIdentity {
  id: string;
  binding: CredentialBinding;
}
export interface CredentialRecord extends CredentialIdentity {
  revision: string;
  secret: CredentialSecret;
}
/** On-disk form: the secret is inline (file storage) or held by the OS secret store. */
interface StoredCredential extends CredentialIdentity {
  revision: string;
  secret?: CredentialSecret;
  /** `env`: the secret came from the variable named `env` and lives only in this process. */
  vault?: "os" | "env";
  env?: string;
}
interface CredentialFile {
  version: 1;
  credentials: StoredCredential[];
  identities: CredentialIdentity[];
}
const MAX_BYTES = 1_048_576;
function text(value: unknown, max = 16_384): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    /^[\x20-\x7e]+$/u.test(value)
  );
}

/** Every string that must never reach a log, journal, profile or provider-visible projection. */
export function secretValues(secret: CredentialSecret): string[] {
  switch (secret.type) {
    case "api-key":
      return [secret.apiKey];
    case "oauth":
      return [secret.accessToken, ...(secret.refreshToken === "" ? [] : [secret.refreshToken])];
    case "aws":
      return [
        secret.secretAccessKey,
        ...(secret.sessionToken === undefined ? [] : [secret.sessionToken]),
      ];
    case "vertex-service-account":
      return [secret.privateKey];
    case "entra-client":
      return [secret.clientSecret];
    case "external":
      return [];
  }
}
/** The bearer-style token sent to the provider for secrets that are themselves the token. */
export function bearerToken(secret: CredentialSecret): string | undefined {
  return secret.type === "api-key"
    ? secret.apiKey
    : secret.type === "oauth"
      ? secret.accessToken
      : undefined;
}
function validateIdentity(record: unknown): asserts record is CredentialIdentity {
  const binding = isRecord(record) ? record["binding"] : undefined;
  if (
    !isRecord(record) ||
    !isRecord(binding) ||
    typeof record["id"] !== "string" ||
    !/^credential-[a-f0-9-]{36}$/u.test(record["id"]) ||
    ![binding["provider"], binding["accountId"], binding["model"], binding["kind"]].every((value) =>
      text(value, 256),
    ) ||
    (binding["optionsJson"] !== undefined && !text(binding["optionsJson"]))
  )
    throw new Error("Invalid credential metadata");
}
const INVALID_TOKEN_SET = () => new Error("Invalid credential token set");
const matches = (pattern: RegExp, value: unknown): boolean =>
  typeof value === "string" && pattern.test(value);
export function assertCredentialSecret(secret: unknown): asserts secret is CredentialSecret {
  if (!isRecord(secret)) throw INVALID_TOKEN_SET();
  const token = (value: unknown): boolean => text(value) && !value.includes(" ");
  switch (secret["type"]) {
    case "api-key":
      if (!token(secret["apiKey"])) throw INVALID_TOKEN_SET();
      return;
    case "oauth": {
      const expiresAt = secret["expiresAt"];
      if (
        !token(secret["accessToken"]) ||
        // A one-year token has no refresh token; the empty string records that.
        (secret["refreshToken"] !== "" && !token(secret["refreshToken"])) ||
        typeof expiresAt !== "number" ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= 0
      )
        throw INVALID_TOKEN_SET();
      return;
    }
    case "aws":
      if (
        !matches(/^[A-Z0-9]{16,128}$/u, secret["accessKeyId"]) ||
        !token(secret["secretAccessKey"]) ||
        (secret["sessionToken"] !== undefined && !token(secret["sessionToken"]))
      )
        throw INVALID_TOKEN_SET();
      return;
    case "vertex-service-account":
      if (
        !text(secret["clientEmail"], 256) ||
        !matches(/^[A-Za-z0-9+/=]{100,8192}$/u, secret["privateKey"])
      )
        throw INVALID_TOKEN_SET();
      return;
    case "entra-client":
      if (
        !matches(/^[A-Za-z0-9.-]{1,256}$/u, secret["tenantId"]) ||
        !matches(/^[A-Za-z0-9-]{1,64}$/u, secret["clientId"]) ||
        !token(secret["clientSecret"])
      )
        throw INVALID_TOKEN_SET();
      return;
    case "external":
      if (
        !oneOf(["aws", "vertex", "entra"], secret["cloud"]) ||
        !oneOf(["environment", "shared-config"], secret["source"]) ||
        (secret["profile"] !== undefined && !matches(/^[A-Za-z0-9_.-]{1,128}$/u, secret["profile"]))
      )
        throw INVALID_TOKEN_SET();
      return;
    default:
      throw INVALID_TOKEN_SET();
  }
}
const jsonEscaped = (value: string) => JSON.stringify(value).slice(1, -1);
function assertNoLeak(metadata: string, secret: CredentialSecret): void {
  if (
    secretValues(secret).some(
      (value) =>
        // A shorter value, such as a local server's "none", is too likely to be an ordinary word.
        value.length >= 12 && (metadata.includes(value) || metadata.includes(jsonEscaped(value))),
    )
  )
    throw new Error("Credential metadata must not contain secret bytes");
}
function validate(record: unknown): asserts record is CredentialRecord {
  if (!isRecord(record)) throw new Error("Invalid credential metadata");
  validateIdentity(record);
  if (!text(record["revision"], 64)) throw new Error("Invalid credential revision");
  const secret = record["secret"];
  assertCredentialSecret(secret);
  assertNoLeak(JSON.stringify(record.binding), secret);
}
function validateStored(record: unknown): asserts record is StoredCredential {
  if (!isRecord(record)) throw new Error("Invalid credential metadata");
  if (record["vault"] === "os" || record["vault"] === "env") {
    if (record["secret"] !== undefined || (record["vault"] === "env" && !text(record["env"], 256)))
      throw new Error("Invalid credential storage");
    validateIdentity(record);
    if (!text(record["revision"], 64)) throw new Error("Invalid credential revision");
  } else if (record["vault"] === undefined) {
    validate(record);
  } else throw new Error("Invalid credential storage");
}

/** The prefix of every OS-store account of the credential file at `authFile`. */
export function credentialScope(authFile: string): string {
  return createHash("sha256").update(authFile).digest("hex").slice(0, 16);
}

/** One probe per process and mode: the stores of the provider accounts and of MCP share it. */
const probed = new Map<string, ResolvedStorage>();
function shared(): ResolvedStorage {
  const mode = credentialStoreMode(process.env);
  let found = probed.get(mode);
  if (found === undefined) {
    found = resolveSecretStorage();
    probed.set(mode, found);
  }
  return found;
}

/**
 * Only the OS secret store or this private file contains secrets; profile bindings contain
 * random credential IDs. With an OS store the file keeps metadata and revisions only.
 */
export class CredentialStore {
  readonly path: string;
  private resolved: ResolvedStorage | undefined;
  private readonly scope: string;
  private readonly secrets = new Map<string, CredentialSecret>();
  private migrationFailed = false;
  constructor(stateDirectory: string, workspaceDirectory: string, storage?: ResolvedStorage) {
    this.path = join(
      openPrivateSubdirectory(stateDirectory, workspaceDirectory, "auth"),
      "auth.json",
    );
    // The OS store is probed (several `security`/`secret-tool` runs) on first use, not at start;
    // a store the person demanded (`keychain`) still fails here when it is not there.
    this.resolved = storage ?? (credentialStoreMode(process.env) === "auto" ? undefined : shared());
    this.scope = credentialScope(this.path);
    this.stored();
    this.migrate();
  }
  private get storage(): ResolvedStorage {
    this.resolved ??= shared();
    return this.resolved;
  }
  /** Where secrets live, with the explicit warning when they are not OS-protected. */
  get protection(): CredentialProtection {
    const { protection } = this.storage;
    if (!this.migrationFailed) return protection;
    return {
      storage: protection.storage,
      warning:
        "Existing credentials could not be moved into the OS secret store and remain in the owner-only file.",
    };
  }
  records(): CredentialRecord[] {
    // A variable this run has not read leaves its account unusable, not the whole list.
    return this.stored().flatMap((record) =>
      record.vault === "env" && !this.secrets.has(this.key(record)) ? [] : [this.resolve(record)],
    );
  }
  /**
   * Records whose secret is already in this process: file-held ones, and OS-store ones this runtime
   * saved, rotated or read. Unlike `records`, it never asks the OS store, so it cannot prompt for
   * access or fail on a record that is missing there. For masking only.
   */
  heldRecords(): CredentialRecord[] {
    return this.stored().flatMap((record) => {
      if (record.vault === undefined) return [record as CredentialRecord];
      const secret = this.secrets.get(this.key(record));
      if (secret === undefined) return [];
      const { vault: _vault, env: _env, ...identity } = record;
      return [{ ...identity, secret }];
    });
  }
  /** Every secret value `heldRecords` holds, for masking only. */
  values(): string[] {
    return this.heldRecords().flatMap((record) => secretValues(record.secret));
  }
  identities(): CredentialIdentity[] {
    return this.read().identities;
  }
  private stored(): StoredCredential[] {
    return this.read().credentials;
  }
  private read(): CredentialFile {
    try {
      const value: unknown = readPrivateJson(this.path, MAX_BYTES);
      if (value === undefined) return { version: 1, credentials: [], identities: [] };
      if (
        !isRecord(value) ||
        value["version"] !== 1 ||
        !Array.isArray(value["credentials"]) ||
        value["credentials"].length > 256 ||
        !Array.isArray(value["identities"]) ||
        value["identities"].length > 4096
      )
        throw new Error("schema");
      const listedCredentials: readonly unknown[] = value["credentials"];
      const listedIdentities: readonly unknown[] = value["identities"];
      const credentials: StoredCredential[] = [];
      const identities: CredentialIdentity[] = [];
      const ids = new Set<string>();
      const accounts = new Set<string>();
      for (const record of listedCredentials) {
        validateStored(record);
        const account = JSON.stringify([record.binding.provider, record.binding.accountId]);
        if (ids.has(record.id) || accounts.has(account)) throw new Error("duplicate");
        ids.add(record.id);
        accounts.add(account);
        credentials.push(record);
      }
      for (const identity of listedIdentities) {
        validateIdentity(identity);
        identities.push(identity);
      }
      return { version: 1, credentials, identities };
    } catch {
      throw new Error(
        "Cannot read private credential file; check ownership, permissions and format",
      );
    }
  }
  private account(id: string, revision: string): string {
    return `${this.scope}/${id}/${revision}`;
  }
  /** Where a secret that is not in the file is kept in memory. */
  private key(record: StoredCredential): string {
    return record.vault === "env" ? `env:${record.id}` : `${record.id}:${record.revision}`;
  }
  private resolve(record: StoredCredential): CredentialRecord {
    if (record.vault === undefined) return record as CredentialRecord;
    const key = this.key(record);
    let secret = this.secrets.get(key);
    if (secret === undefined && record.vault === "env")
      throw new Error(`Set the environment variable ${record.env} to use this account`);
    if (secret === undefined) {
      const { backend } = this.storage;
      if (backend === undefined)
        throw new Error("Credential is held by an OS secret store that is unavailable");
      const encoded = backend.read(this.account(record.id, record.revision));
      if (encoded === undefined) throw new Error("Credential is missing from the OS secret store");
      try {
        const decoded: unknown = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
        assertCredentialSecret(decoded);
        secret = decoded;
      } catch {
        throw new Error("Credential in the OS secret store is unreadable");
      }
      assertNoLeak(JSON.stringify(record.binding), secret);
      this.secrets.set(key, secret);
      this.changed(undefined);
    }
    const { vault: _vault, env: _env, ...identity } = record;
    return { ...identity, secret };
  }
  /** Move the secret into the OS store when one exists; otherwise keep it inline. */
  private externalize(record: CredentialRecord): StoredCredential {
    const { backend } = this.storage;
    if (backend === undefined) return record;
    backend.write(
      this.account(record.id, record.revision),
      Buffer.from(JSON.stringify(record.secret), "utf8").toString("base64url"),
      this.path,
    );
    this.secrets.set(`${record.id}:${record.revision}`, record.secret);
    const { secret: _secret, ...rest } = record;
    return { ...rest, vault: "os" };
  }
  private discard(record: StoredCredential | undefined): void {
    if (record?.vault === "env") this.secrets.delete(this.key(record));
    if (record?.vault !== "os" || this.storage.backend === undefined) return;
    this.secrets.delete(this.key(record));
    this.storage.backend.remove(this.account(record.id, record.revision));
  }
  private migrate(): void {
    if (
      !this.stored().some((record) => record.vault === undefined) ||
      this.storage.backend === undefined
    )
      return;
    try {
      withPrivateFileLock(this.path, () => {
        const file = this.read();
        const next = file.credentials.map((record) =>
          record.vault !== undefined ? record : this.externalize(record as CredentialRecord),
        );
        this.publish(next, file.identities);
      });
    } catch {
      this.migrationFailed = true;
    }
  }
  get(id: string): CredentialRecord {
    const record = this.stored().find((entry) => entry.id === id);
    if (!record) throw new Error("Credential is logged out or unavailable");
    return this.resolve(record);
  }
  private publish(credentials: StoredCredential[], identities: CredentialIdentity[]): void {
    if (credentials.length > 256 || identities.length > 4096)
      throw new Error("Credential file capacity exceeded");
    const metadata = JSON.stringify(identities);
    for (const record of credentials) {
      validateStored(record);
      if (record.secret !== undefined) assertNoLeak(metadata, record.secret);
    }
    writePrivateJsonAtomic(this.path, { version: 1, credentials, identities }, MAX_BYTES);
  }
  private replace(
    file: CredentialFile,
    next: StoredCredential[],
    created: StoredCredential | undefined,
    dropped: StoredCredential | undefined,
  ): void {
    try {
      this.publish(next, file.identities);
    } catch (error) {
      try {
        this.discard(created);
      } catch {
        // The original publish failure is the actionable error.
      }
      throw error;
    }
    this.discard(dropped);
  }
  private readonly listeners = new Set<() => void>();
  /** Calls `listener` after this store saves, rotates, removes or first reads a credential (not for other processes' writes). */
  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }
  private changed<T>(result: T): T {
    for (const listener of this.listeners) listener();
    return result;
  }
  save(binding: CredentialBinding, secret: CredentialSecret): CredentialRecord {
    return this.changed(
      withPrivateFileLock(this.path, () => {
        const file = this.read();
        const records = file.credentials;
        const previous = records.find(
          (record) =>
            record.binding.provider === binding.provider &&
            record.binding.accountId === binding.accountId,
        );
        const record: CredentialRecord = {
          id: previous?.id ?? `credential-${randomUUID()}`,
          revision: randomUUID(),
          binding,
          secret,
        };
        validate(record);
        const identity = { id: record.id, binding: record.binding };
        if (!file.identities.some((entry) => JSON.stringify(entry) === JSON.stringify(identity)))
          file.identities.push(identity);
        assertNoLeak(JSON.stringify(file.identities), secret);
        const stored = this.externalize(record);
        this.replace(
          file,
          [...records.filter((entry) => entry.id !== record.id), stored],
          stored,
          previous,
        );
        return record;
      }),
    );
  }
  /** Whether the account's secret comes from an environment variable and is never written. */
  fromEnv(id: string): boolean {
    return this.envOf(id) !== undefined;
  }
  /** The variable the secret of `id` is read from, when it comes from the environment. */
  envOf(id: string): string | undefined {
    const record = this.stored().find((one) => one.id === id);
    return record?.vault === "env" ? record.env : undefined;
  }
  /**
   * Uses a secret read from the variable `env`: it stays in memory, and the file gets only the
   * account (replacing a secret an earlier version had written there).
   */
  hold(binding: CredentialBinding, secret: CredentialSecret, env: string): void {
    const changed = withPrivateFileLock(this.path, () => {
      const file = this.read();
      const previous = file.credentials.find(
        (record) =>
          record.binding.provider === binding.provider &&
          record.binding.accountId === binding.accountId,
      );
      const id = previous?.id ?? `credential-${randomUUID()}`;
      const record: CredentialRecord = { id, revision: randomUUID(), binding, secret };
      validate(record);
      const kept =
        previous?.vault === "env" &&
        previous.env === env &&
        JSON.stringify(previous.binding) === JSON.stringify(binding);
      if (!kept) {
        const identity = { id, binding };
        // The latest choice goes last: the next start takes its model from there.
        const known = file.identities.findIndex(
          (entry) => JSON.stringify(entry) === JSON.stringify(identity),
        );
        if (known >= 0) file.identities.splice(known, 1);
        file.identities.push(identity);
        assertNoLeak(JSON.stringify(file.identities), secret);
        const stored: StoredCredential = {
          ...identity,
          revision: record.revision,
          vault: "env",
          env,
        };
        const others = file.credentials.filter((entry) => entry.id !== id);
        this.replace(file, [...others, stored], undefined, previous);
      }
      const first = !this.secrets.has(`env:${id}`);
      this.secrets.set(`env:${id}`, secret);
      return !kept || first;
    });
    if (changed) this.changed(undefined);
  }
  rotate(id: string, revision: string, secret: CredentialSecret): CredentialRecord {
    return this.changed(
      withPrivateFileLock(this.path, () => {
        const file = this.read();
        const records = file.credentials;
        const previous = records.find((record) => record.id === id && record.revision === revision);
        if (!previous) throw new Error("Credential changed during refresh; login again");
        const record: CredentialRecord = {
          id: previous.id,
          binding: previous.binding,
          revision: randomUUID(),
          secret,
        };
        validate(record);
        assertNoLeak(JSON.stringify(file.identities), secret);
        const stored = this.externalize(record);
        this.replace(
          file,
          records.map((entry) => (entry.id === id ? stored : entry)),
          stored,
          previous,
        );
        return record;
      }),
    );
  }
  logout(id: string): void {
    withPrivateFileLock(this.path, () => {
      const file = this.read();
      const dropped = file.credentials.find((record) => record.id === id);
      this.publish(
        file.credentials.filter((record) => record.id !== id),
        file.identities,
      );
      this.discard(dropped);
    });
    this.changed(undefined);
  }
}
