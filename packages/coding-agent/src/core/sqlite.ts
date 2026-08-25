/**
 * SyPi SQLite support. Provides one SQLite handle across the supported runtimes.
 *
 * Node exposes `node:sqlite`, whose statically linked build already permits
 * loadable extensions. Bun has no `node:sqlite`, so it uses
 * `bun:sqlite`. On macOS, that module binds Apple's system library, which is
 * compiled without extension support. The remedy is a vanilla libsqlite3
 * shipped with the product and installed through `setCustomSQLite` before the
 * first connection opens; absent it, `extensions` reports false and the caller
 * degrades rather than throwing.
 *
 * Both builtins are imported through a computed specifier: a literal would make
 * each runtime's bundler try to resolve the other one's module name.
 */
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createRuntimeSqliteFactory,
  SqliteBindError,
  type SqliteDatabase as SessionSqliteDatabase,
  type SqliteDatabaseFactory as SessionSqliteFactory,
  type SqliteRunResult as SessionSqliteRunResult,
  type SqliteStatement as SessionSqliteStatement,
} from "@synthryn/sypi-storage-sqlite-node";
import { extensionStateDir } from "./state-paths.ts";

/** Everything a statement can be bound to. */
export type SqliteValue = string | number | bigint | Uint8Array | null;

export interface SqliteStatement {
  run(...params: readonly SqliteValue[]): {
    readonly changes: number | bigint;
    readonly lastInsertRowid: number | bigint;
  };
  get(...params: readonly SqliteValue[]): Record<string, unknown> | undefined;
  all(...params: readonly SqliteValue[]): Record<string, unknown>[];
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  /** One statement per call: Bun's driver ignores anything after the first. */
  exec(sql: string): void;
  loadExtension(path: string): void;
  close(): void;
}

/** Which builtin served the handle, and what it can do. */
export interface SqliteHandle {
  readonly db: SqliteDatabase;
  readonly runtime: "node" | "bun";
  /** True when `loadExtension` will work on this handle. */
  readonly extensions: boolean;
}

export interface OpenSqliteOptions {
  readonly readOnly?: boolean;
}

/** Raised when neither runtime builtin is available to open a database. */
export class SqliteUnavailableError extends Error {
  override name = "SqliteUnavailableError";
  constructor(cause: string) {
    super(`no SQLite driver in this runtime (${cause})`);
  }
}

// --- vendored native libraries -------------------------------------
// Two libraries ship beside the product: a vanilla libsqlite3 that macOS needs
// before it will load anything, and sqlite-vec's vec0. A compiled binary
// carries both as embedded blobs; a checkout reads them from the vendor tree.

const LIB_STATE_DIR = "lib";

/** Vendor tree a checkout reads, keyed by the same target names a release uses. */
function vendorLibDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "vendor", "lib", `${platform()}-${arch()}`);
}

function librarySuffix(): string {
  if (platform() === "darwin") return ".dylib";
  return platform() === "win32" ? ".dll" : ".so";
}

/** The slice of Bun's global this module reads, so no runtime type is imported. */
interface EmbeddedBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function embeddedFiles(): readonly EmbeddedBlob[] | undefined {
  if (typeof process.versions["bun"] !== "string") return undefined;
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  if (candidate === null || typeof candidate !== "object") return undefined;
  const files = (candidate as { embeddedFiles?: unknown }).embeddedFiles;
  return Array.isArray(files) ? (files as readonly EmbeddedBlob[]) : undefined;
}

/**
 * Write an embedded library into the state directory and return its path, or
 * undefined when this build embeds none. Extraction is write-once and atomic.
 * A unique temporary file is renamed over the destination, so two processes starting
 * together can both win the race without either seeing a half-written file.
 */
async function extractEmbeddedLibrary(name: string): Promise<string | undefined> {
  const files = embeddedFiles();
  if (files === undefined) return undefined;
  const prefix = `${name}-${platform()}-${arch()}`;
  const blob = files.find((file) => file.name.startsWith(prefix));
  if (blob === undefined) return undefined;

  const destination = join(extensionStateDir(LIB_STATE_DIR), name + librarySuffix());
  if (existsSync(destination)) return destination;
  const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, Buffer.from(await blob.arrayBuffer()));
    renameSync(temporary, destination);
  } catch (error) {
    rmSync(temporary, { force: true });
    if (existsSync(destination)) return destination;
    throw error;
  }
  return destination;
}

/** Embedded copy first, then the vendor tree a checkout carries. */
async function vendoredLibrary(name: string): Promise<string | undefined> {
  const embedded = await extractEmbeddedLibrary(name);
  if (embedded !== undefined) return embedded;
  const onDisk = join(vendorLibDir(), name + librarySuffix());
  return existsSync(onDisk) ? onDisk : undefined;
}

/**
 * The vanilla libsqlite3 macOS needs under Bun. Undefined everywhere else,
 * because every other runtime and platform already links a build that loads
 * extensions, and pointing at a second copy would only add a failure mode.
 */
export async function vanillaSqliteLibrary(): Promise<string | undefined> {
  if (platform() !== "darwin" || typeof process.versions["bun"] !== "string") return undefined;
  return vendoredLibrary("libsqlite3");
}

/**
 * Where sqlite-vec's `vec0` lives. The package's own resolver is consulted last
 * and its answer is checked on disk: inside a compiled binary it reports the
 * build machine's `node_modules` path, which does not exist on a user's system.
 */
export async function sqliteVecLibrary(): Promise<string | undefined> {
  const vendored = await vendoredLibrary("vec0");
  if (vendored !== undefined) return vendored;
  try {
    const mod: unknown = await import("sqlite-vec");
    const resolve = (mod as { getLoadablePath?: () => string }).getLoadablePath;
    if (typeof resolve !== "function") return undefined;
    const path = resolve();
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

// --- drivers -------------------------------------------------------

interface NodeSqliteModule {
  DatabaseSync: new (
    path: string,
    options?: { allowExtension?: boolean; readOnly?: boolean },
  ) => SqliteDatabase & { loadExtension(path: string): void };
}

interface BunStatement {
  run(...params: readonly SqliteValue[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: readonly SqliteValue[]): unknown;
  all(...params: readonly SqliteValue[]): unknown[];
}

interface BunDatabase {
  query(sql: string): BunStatement;
  run(sql: string): unknown;
  loadExtension(path: string): void;
  close(): void;
}

interface BunSqliteModule {
  Database: (new (path: string, options?: { readonly?: boolean }) => BunDatabase) & {
    setCustomSQLite(path: string): void;
  };
}

/** Bun's driver returns plain objects already; the cast records that contract. */
function asRow(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function wrapBun(db: BunDatabase): SqliteDatabase {
  return {
    prepare(sql) {
      const statement = db.query(sql);
      return {
        run: (...params) => statement.run(...params),
        get: (...params) => asRow(statement.get(...params)),
        all: (...params) =>
          statement.all(...params).flatMap((row) => {
            const parsed = asRow(row);
            return parsed === undefined ? [] : [parsed];
          }),
      };
    },
    exec(sql) {
      db.run(sql);
    },
    loadExtension: (path) => db.loadExtension(path),
    close: () => db.close(),
  };
}

/**
 * `setCustomSQLite` binds the process, not the connection, so it must run
 * before the first `new Database(...)` and only needs to run once.
 */
let customSqliteInstalled: boolean | undefined;

function installCustomSqlite(Database: BunSqliteModule["Database"], library: string): boolean {
  if (customSqliteInstalled !== undefined) return customSqliteInstalled;
  try {
    Database.setCustomSQLite(library);
    customSqliteInstalled = true;
  } catch {
    customSqliteInstalled = false;
  }
  return customSqliteInstalled;
}

async function loadModule(specifier: string): Promise<unknown> {
  return import(specifier);
}

/**
 * Open (or create) a database. `extensions` on the result says whether the
 * caller may load `vec0`; it is false rather than fatal when the platform
 * cannot, so a vector store degrades to a scan instead of refusing to start.
 */
export async function openSqlite(
  path: string,
  options: OpenSqliteOptions = {},
): Promise<SqliteHandle> {
  const failures: string[] = [];

  // Driver availability is resolved before anything is opened, so a genuine
  // open failure (a bad path, a corrupt file) propagates instead of being read
  // as "this runtime has no SQLite" and retried on the other driver.
  let nodeSqlite: NodeSqliteModule | undefined;
  try {
    nodeSqlite = (await loadModule(["node", "sqlite"].join(":"))) as NodeSqliteModule;
  } catch (error) {
    failures.push(`node:sqlite: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (nodeSqlite !== undefined) {
    return {
      db: new nodeSqlite.DatabaseSync(path, {
        allowExtension: true,
        readOnly: options.readOnly === true,
      }),
      runtime: "node",
      extensions: true,
    };
  }

  let bunSqlite: BunSqliteModule | undefined;
  try {
    bunSqlite = (await loadModule(["bun", "sqlite"].join(":"))) as BunSqliteModule;
  } catch (error) {
    failures.push(`bun:sqlite: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (bunSqlite !== undefined) {
    // macOS is the only platform whose stock library refuses extensions; on the
    // others Bun links its own build and the vendored copy is not consulted.
    const vanilla = await vanillaSqliteLibrary();
    const custom = vanilla === undefined ? false : installCustomSqlite(bunSqlite.Database, vanilla);
    return {
      db: wrapBun(
        new bunSqlite.Database(path, options.readOnly === true ? { readonly: true } : undefined),
      ),
      runtime: "bun",
      extensions: platform() !== "darwin" || custom,
    };
  }

  throw new SqliteUnavailableError(failures.join("; "));
}

export { SqliteBindError };
export type StorageDatabase = SessionSqliteDatabase;
export type StorageFactory = SessionSqliteFactory;
export type StorageRunResult = SessionSqliteRunResult;
export type StorageStatement = SessionSqliteStatement;

/**
 * The session storage backend's database seam, served by whichever runtime
 * builtin this process has. This is what carries the session store in the
 * Bun-compiled binary: the backend itself never chooses a driver, and the
 * widely used N-API binding that could have served both runtimes aborts the
 * process under Bun on its first query.
 */
export function storageSqliteFactory(): StorageFactory {
  return createRuntimeSqliteFactory(async (path) => (await openSqlite(path)).db);
}
