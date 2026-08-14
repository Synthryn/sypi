/**
 * CredentialStore implementation backed by auth.json.
 * Provider auth orchestration belongs to ModelRuntime and sypi-ai Models.
 */

import type { Credential, CredentialInfo, CredentialStore } from "@synthryn/sypi-ai";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { getAgentDir } from "../config.ts";
import { normalizePath } from "../utils/paths.ts";
import { resolveConfigValue } from "./resolve-config-value.ts";

type AuthStorageData = Record<string, Credential>;

/**
 * Mirrors `Credential`. Extra properties stay legal because `OAuthCredential`
 * carries provider-specific fields, and because a newer SyPi may add some.
 */
const CREDENTIAL_SCHEMA = Type.Union([
  Type.Object({
    type: Type.Literal("api_key"),
    key: Type.Optional(Type.String()),
    env: Type.Optional(Type.Record(Type.String(), Type.String())),
  }),
  Type.Object({
    type: Type.Literal("oauth"),
    refresh: Type.String(),
    access: Type.String(),
    expires: Type.Number(),
  }),
]);

/** One auth.json read: what it holds, what was usable, and what was discarded. */
interface AuthDocument {
  /** Every entry as written, so a write never drops what this version cannot read. */
  raw: Record<string, unknown>;
  credentials: AuthStorageData;
  /** Provider ids whose stored entry is not credential-shaped. */
  rejected: string[];
}

const EMPTY_AUTH_DOCUMENT: AuthDocument = { raw: {}, credentials: {}, rejected: [] };

function toCredential(value: unknown): Credential | undefined {
  // Static<CREDENTIAL_SCHEMA> loses OAuthCredential's open index signature, so
  // the validated original is what gets handed back.
  return Check(CREDENTIAL_SCHEMA, value) ? (value as Credential) : undefined;
}

/**
 * Split stored auth into usable credentials and rejected entries. Throws when
 * the document itself is unreadable, so write paths abort rather than replace a
 * file whose contents could not be interpreted.
 */
function parseAuthDocument(content: string | undefined): AuthDocument {
  if (!content) return EMPTY_AUTH_DOCUMENT;
  const parsed: unknown = JSON.parse(content);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("auth.json does not contain a JSON object of credentials");
  }
  const raw = parsed as Record<string, unknown>;
  const credentials: AuthStorageData = {};
  const rejected: string[] = [];
  for (const [providerId, value] of Object.entries(raw)) {
    const credential = toCredential(value);
    if (credential === undefined) rejected.push(providerId);
    else credentials[providerId] = credential;
  }
  return { raw, credentials, rejected };
}

export interface AuthStorageOptions {
  /**
   * Called when auth.json is present but unusable, so an empty credential list
   * is not mistaken for "never logged in". Wire to `ctx.ui.notify`.
   */
  onCorrupt?: (message: string) => void;
}

/** Raised when the active credential document cannot be trusted as a store. */
export class AuthStorageCorruptionError extends Error {
  readonly code = "auth_corrupt" as const;

  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "AuthStorageCorruptionError";
  }
}

type LockResult<T> = {
  result: T;
  next?: string;
};

const AUTH_FILE_WRITE_OPTIONS = { encoding: "utf-8", mode: 0o600 } as const;

// A shared buffer backs a synchronous, dependency-free sleep between lock tries.
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

export interface AuthStorageBackend {
  withLock<T>(fn: (current: string | undefined) => LockResult<T>): T;
  withLockAsync<T>(fn: (current: string | undefined) => Promise<LockResult<T>>): Promise<T>;
}

export class FileAuthStorageBackend implements AuthStorageBackend {
  private authPath: string;

  constructor(authPath: string = join(getAgentDir(), "auth.json")) {
    this.authPath = normalizePath(authPath);
  }

  private ensureParentDir(): void {
    const dir = dirname(this.authPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  private ensureFileExists(): void {
    if (!existsSync(this.authPath)) {
      writeFileSync(this.authPath, "{}", AUTH_FILE_WRITE_OPTIONS);
      chmodSync(this.authPath, 0o600);
    }
  }

  private acquireLockSyncWithRetry(path: string): () => void {
    const maxAttempts = 10;
    const delayMs = 20;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return lockfile.lockSync(path, { realpath: false });
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? String((error as { code?: unknown }).code)
            : undefined;
        if (code !== "ELOCKED" || attempt === maxAttempts) {
          throw error;
        }
        lastError = error;
        sleepSync(delayMs);
      }
    }

    throw (lastError as Error) ?? new Error("Failed to acquire auth storage lock");
  }

  withLock<T>(fn: (current: string | undefined) => LockResult<T>): T {
    this.ensureParentDir();
    this.ensureFileExists();

    let release: (() => void) | undefined;
    try {
      release = this.acquireLockSyncWithRetry(this.authPath);
      const current = existsSync(this.authPath) ? readFileSync(this.authPath, "utf-8") : undefined;
      const { result, next } = fn(current);
      if (next !== undefined) {
        writeFileSync(this.authPath, next, AUTH_FILE_WRITE_OPTIONS);
        chmodSync(this.authPath, 0o600);
      }
      return result;
    } finally {
      if (release) {
        release();
      }
    }
  }

  async withLockAsync<T>(fn: (current: string | undefined) => Promise<LockResult<T>>): Promise<T> {
    this.ensureParentDir();
    this.ensureFileExists();

    let release: (() => Promise<void>) | undefined;
    let lockCompromised = false;
    let lockCompromisedError: Error | undefined;
    const throwIfCompromised = () => {
      if (lockCompromised) {
        throw lockCompromisedError ?? new Error("Auth storage lock was compromised");
      }
    };

    try {
      release = await lockfile.lock(this.authPath, {
        retries: {
          retries: 10,
          factor: 2,
          minTimeout: 100,
          maxTimeout: 10000,
          randomize: true,
        },
        stale: 30000,
        onCompromised: (err) => {
          lockCompromised = true;
          lockCompromisedError = err;
        },
      });

      throwIfCompromised();
      const current = existsSync(this.authPath) ? readFileSync(this.authPath, "utf-8") : undefined;
      const { result, next } = await fn(current);
      throwIfCompromised();
      if (next !== undefined) {
        writeFileSync(this.authPath, next, AUTH_FILE_WRITE_OPTIONS);
        chmodSync(this.authPath, 0o600);
      }
      throwIfCompromised();
      return result;
    } finally {
      if (release) {
        try {
          await release();
        } catch {
          // Ignore unlock errors when lock is compromised.
        }
      }
    }
  }
}

export class InMemoryAuthStorageBackend implements AuthStorageBackend {
  private value: string | undefined;

  withLock<T>(fn: (current: string | undefined) => LockResult<T>): T {
    const { result, next } = fn(this.value);
    if (next !== undefined) {
      this.value = next;
    }
    return result;
  }

  async withLockAsync<T>(fn: (current: string | undefined) => Promise<LockResult<T>>): Promise<T> {
    const { result, next } = await fn(this.value);
    if (next !== undefined) {
      this.value = next;
    }
    return result;
  }
}

/**
 * Credential storage backed by a JSON file.
 */
export class AuthStorage implements CredentialStore {
  private data: AuthStorageData = {};
  private storage: AuthStorageBackend;
  private onCorrupt: ((message: string) => void) | undefined;

  private constructor(storage: AuthStorageBackend, options?: AuthStorageOptions) {
    this.storage = storage;
    this.onCorrupt = options?.onCorrupt;
    this.reload();
  }

  static create(authPath?: string, options?: AuthStorageOptions): AuthStorage {
    return new AuthStorage(
      new FileAuthStorageBackend(authPath ?? join(getAgentDir(), "auth.json")),
      options,
    );
  }

  static fromStorage(storage: AuthStorageBackend, options?: AuthStorageOptions): AuthStorage {
    return new AuthStorage(storage, options);
  }

  static inMemory(data: AuthStorageData = {}, options?: AuthStorageOptions): AuthStorage {
    const storage = new InMemoryAuthStorageBackend();
    storage.withLock(() => ({ result: undefined, next: JSON.stringify(data, null, 2) }));
    return AuthStorage.fromStorage(storage, options);
  }

  private reportRejected(document: AuthDocument): AuthDocument {
    if (document.rejected.length > 0) {
      this.onCorrupt?.(
        `auth.json entries are not credentials and were ignored: ${document.rejected.join(", ")}`,
      );
    }
    return document;
  }

  /**
   * Reload credentials from storage. An unreadable file leaves the last valid
   * snapshot in place and is reported rather than presented as "no credentials".
   */
  reload(): void {
    let content: string | undefined;
    try {
      this.storage.withLock((current) => {
        content = current;
        return { result: undefined };
      });
      this.data = this.reportRejected(parseAuthDocument(content)).credentials;
    } catch (error) {
      // Preserve the last valid in-memory snapshot.
      this.onCorrupt?.(
        `auth.json is unreadable (${error instanceof Error ? error.message : String(error)}) — stored credentials are unavailable until it is repaired or removed`,
      );
    }
  }

  async read(provider: string): Promise<Credential | undefined> {
    const credential = this.data[provider];
    if (credential?.type !== "api_key") return credential;
    if (credential.key === undefined) return credential;
    const key = resolveConfigValue(credential.key, credential.env);
    return key === undefined
      ? { type: "api_key", ...(credential.env === undefined ? {} : { env: credential.env }) }
      : { ...credential, key };
  }

  async modify(
    provider: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
  ): Promise<Credential | undefined> {
    return this.storage.withLockAsync(async (content) => {
      const document = this.reportRejected(parseAuthDocument(content));
      const next = await fn(document.credentials[provider]);
      if (next === undefined) {
        this.data = document.credentials;
        return { result: document.credentials[provider] };
      }

      this.data = { ...document.credentials, [provider]: next };
      return {
        result: next,
        next: JSON.stringify({ ...document.raw, [provider]: next }, null, 2),
      };
    });
  }

  async delete(provider: string): Promise<void> {
    await this.storage.withLockAsync(async (content) => {
      const document = this.reportRejected(parseAuthDocument(content));
      const remainingRaw = { ...document.raw };
      Reflect.deleteProperty(remainingRaw, provider);
      const remaining = { ...document.credentials };
      Reflect.deleteProperty(remaining, provider);
      this.data = remaining;
      return { result: undefined, next: JSON.stringify(remainingRaw, null, 2) };
    });
  }

  /** List credential metadata without resolving configured key values. */
  async list(): Promise<readonly CredentialInfo[]> {
    return Object.entries(this.data).map(([providerId, credential]) => ({
      providerId,
      type: credential.type,
    }));
  }
}

/** Store one credential only when the provider is still absent under the auth lock. */
export function writeStoredCredentialIfAbsent(
  providerId: string,
  credential: Credential,
  authPath: string = join(getAgentDir(), "auth.json"),
): Promise<boolean> {
  const storage = new FileAuthStorageBackend(authPath);
  return storage.withLockAsync(async (content) => {
    const document = parseAuthDocument(content);
    if (document.credentials[providerId] !== undefined) return { result: false };
    return {
      result: true,
      next: JSON.stringify({ ...document.raw, [providerId]: credential }, null, 2),
    };
  });
}

/**
 * One-off synchronous read of a stored credential from an auth.json file,
 * without instantiating a store or resolving configured key values.
 */
export function readStoredCredential(
  providerId: string,
  authPath: string = join(getAgentDir(), "auth.json"),
): Credential | undefined {
  try {
    return parseAuthDocument(readFileSync(normalizePath(authPath), "utf-8")).credentials[
      providerId
    ];
  } catch {
    return undefined;
  }
}
