import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Credential, CredentialInfo, CredentialStore } from "@synthryn/sypi-ai";
import { getAgentDir } from "../config.ts";
import { normalizePath } from "../utils/paths.ts";
import { AuthStorage } from "./auth-storage.ts";

interface SqliteStatement {
  run(...values: readonly string[]): void;
  get(...values: readonly string[]): Record<string, unknown> | undefined;
  all(...values: readonly string[]): readonly Record<string, unknown>[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (path: string) => SqliteDatabase;
}

interface BunSqliteModule {
  Database: new (path: string) => BunSqliteDatabase;
}

interface BunSqliteDatabase {
  exec(sql: string): void;
  query(sql: string): SqliteStatement;
  close(): void;
}

export const PROTECTED_AUTH_DATABASE = "credentials.sqlite";

const AUTH_FILE_WRITE_OPTIONS = { encoding: "utf-8", mode: 0o600 } as const;

function credentialFromJson(value: string): Credential | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    if (typeof (parsed as Record<string, unknown>)["type"] !== "string") return undefined;
    return parsed as Credential;
  } catch {
    return undefined;
  }
}

function currentAuthDocument(path: string): Readonly<Record<string, Credential>> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const credentials: Record<string, Credential> = {};
    for (const [providerId, value] of Object.entries(parsed)) {
      const credential = credentialFromJson(JSON.stringify(value));
      if (credential !== undefined) credentials[providerId] = credential;
    }
    return credentials;
  } catch {
    return undefined;
  }
}

async function openNodeSqlite(path: string): Promise<SqliteDatabase> {
  const module = (await import(["node", "sqlite"].join(":"))) as unknown as NodeSqliteModule;
  return new module.DatabaseSync(path);
}

async function openBunSqlite(path: string): Promise<SqliteDatabase> {
  const module = (await import(["bun", "sqlite"].join(":"))) as unknown as BunSqliteModule;
  const database = new module.Database(path);
  return {
    exec: (sql) => database.exec(sql),
    prepare: (sql) => database.query(sql),
    close: () => database.close(),
  };
}

async function openProtectedSqlite(path: string): Promise<SqliteDatabase> {
  try {
    return await openNodeSqlite(path);
  } catch {
    return openBunSqlite(path);
  }
}

/** SyPi-owned local credential database. It reads only the current state root's auth.json migration source. */
export class ProtectedAuthStore implements CredentialStore {
  private operation: Promise<void> = Promise.resolve();
  private readonly database: SqliteDatabase;
  readonly path: string;
  private readonly migrationPath: string;

  private constructor(database: SqliteDatabase, path: string, migrationPath: string) {
    this.database = database;
    this.path = path;
    this.migrationPath = migrationPath;
  }

  static async open(agentDir: string = getAgentDir()): Promise<ProtectedAuthStore> {
    mkdirSync(agentDir, { recursive: true, mode: 0o700 });
    chmodSync(agentDir, 0o700);
    const path = join(agentDir, PROTECTED_AUTH_DATABASE);
    const store = new ProtectedAuthStore(
      await openProtectedSqlite(path),
      path,
      join(agentDir, "auth.json"),
    );
    chmodSync(path, 0o600);
    store.initialize();
    return store;
  }

  private initialize(): void {
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS provider_credentials (provider_id TEXT PRIMARY KEY NOT NULL, credential_json TEXT NOT NULL)",
    );
    const source = currentAuthDocument(this.migrationPath);
    if (source === undefined || Object.keys(source).length === 0) return;
    this.database.exec("BEGIN IMMEDIATE");
    let committed = false;
    try {
      const existing = this.database.prepare(
        "SELECT provider_id FROM provider_credentials WHERE provider_id = ?",
      );
      const insert = this.database.prepare(
        "INSERT INTO provider_credentials (provider_id, credential_json) VALUES (?, ?)",
      );
      for (const [providerId, credential] of Object.entries(source)) {
        if (existing.get(providerId) === undefined)
          insert.run(providerId, JSON.stringify(credential));
      }
      this.database.exec("COMMIT");
      committed = true;
      writeFileSync(this.migrationPath, "{}", AUTH_FILE_WRITE_OPTIONS);
      chmodSync(this.migrationPath, 0o600);
    } catch (error) {
      if (!committed) this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operation.then(operation, operation);
    this.operation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private readCredential(providerId: string): Credential | undefined {
    const row = this.database
      .prepare("SELECT credential_json FROM provider_credentials WHERE provider_id = ?")
      .get(providerId);
    const document = row?.["credential_json"];
    return typeof document === "string" ? credentialFromJson(document) : undefined;
  }

  async read(providerId: string): Promise<Credential | undefined> {
    return this.serialize(async () => this.readCredential(providerId));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
  ): Promise<Credential | undefined> {
    return this.serialize(async () => {
      this.database.exec("BEGIN IMMEDIATE");
      try {
        const next = await fn(this.readCredential(providerId));
        if (next === undefined) {
          this.database
            .prepare("DELETE FROM provider_credentials WHERE provider_id = ?")
            .run(providerId);
        } else {
          this.database
            .prepare(
              "INSERT INTO provider_credentials (provider_id, credential_json) VALUES (?, ?) ON CONFLICT(provider_id) DO UPDATE SET credential_json = excluded.credential_json",
            )
            .run(providerId, JSON.stringify(next));
        }
        this.database.exec("COMMIT");
        return next;
      } catch (error) {
        this.database.exec("ROLLBACK");
        throw error;
      }
    });
  }

  async delete(providerId: string): Promise<void> {
    await this.modify(providerId, async () => undefined);
  }

  async list(): Promise<readonly CredentialInfo[]> {
    return this.serialize(async () =>
      this.database
        .prepare(
          "SELECT provider_id, credential_json FROM provider_credentials ORDER BY provider_id",
        )
        .all()
        .flatMap((row) => {
          const providerId = row["provider_id"];
          const document = row["credential_json"];
          const credential =
            typeof document === "string" ? credentialFromJson(document) : undefined;
          return typeof providerId === "string" && credential !== undefined
            ? [{ providerId, type: credential.type }]
            : [];
        }),
    );
  }

  close(): void {
    this.database.close();
  }
}

/** Prefer SQLite for the current SyPi state root; explicit test and host paths stay file-backed. */
export async function createProtectedAuthStore(authPath?: string): Promise<CredentialStore> {
  const agentDir = getAgentDir();
  const defaultPath = join(agentDir, "auth.json");
  if (authPath !== undefined && normalizePath(authPath) !== normalizePath(defaultPath)) {
    return AuthStorage.create(authPath);
  }
  try {
    return await ProtectedAuthStore.open(agentDir);
  } catch (error) {
    return protectedFileFallback(defaultPath, error);
  }
}

function protectedFileFallback(authPath: string, _error: unknown): CredentialStore {
  return AuthStorage.create(authPath);
}
