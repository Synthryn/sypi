/**
 * sypi-mysql/db: execution paths with one driver per engine.
 *
 * Two of the five read-only layers live here, and both are easy to erase by
 * accident. On the mysql2 path:
 *
 *  - `multipleStatements: false` is set EXPLICITLY. It is already the mysql2
 *    default, but it is stated here because it is a security control, not a
 *    preference: it makes the server reject a stacked second statement. The
 *    `mysql` CLI cannot offer this (it splits `;` client-side and sends each
 *    statement separately), which is the reason this extension uses the driver.
 *    Do not remove it and do not set it true.
 *
 *  - Every query runs inside `START TRANSACTION READ ONLY` and is always rolled
 *    back. This catches DML that reached the server (error 1792). It does NOT
 *    stop DDL: DDL implicit-commits before executing, ending the transaction
 *    rather than being refused by it. DDL is stopped by gate.ts, not here. That
 *    is a known and deliberate division; it is not a bug to "fix".
 *
 * A fresh connection is used per query and always closed. No pooling: a reused
 * session could carry mutated state (`SET sql_safe_updates=0`, temp tables)
 * from one call into the next.
 */
import type { Duplex } from "node:stream";
import type { PgModule } from "pg";
import type PgCursorClass from "pg-cursor";
import type { Connection } from "./config.ts";
import { DEFAULT_ENGINE, MYSQL, POSTGRES } from "./dialect.ts";
import { type Tunnel, type TunnelAuth, liveTunnel } from "./tunnel.ts";

/** Hard ceilings the agent cannot exceed, whatever it passes in. */
export const MAX_ROW_LIMIT = 10_000;
export const MAX_TIMEOUT_MS = 120_000;
export const DEFAULT_ROW_LIMIT = 1000;
export const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * TCP connect timeout, deliberately SEPARATE from (and much shorter than) the
 * query timeout: the query cap protects a long-running SELECT, but an
 * unreachable/filtered host should fail in seconds, not freeze `/mysql` flows
 * for the full 30s query budget.
 */
export const CONNECT_TIMEOUT_MS = 5_000;
/** SSH handshake budget for the tunnelled path (auth + key exchange). */
export const SSH_READY_TIMEOUT_MS = 10_000;

export type QueryOptions = {
  readonly rowLimit?: number | undefined;
  readonly timeoutMs?: number | undefined;
  /** Cancellation: aborting destroys the connection (and any SSH tunnel), so
   * an in-flight query dies immediately instead of waiting out a timeout. */
  readonly signal?: AbortSignal | undefined;
};

export type QueryResult = {
  readonly rows: readonly unknown[];
  readonly fields: readonly string[];
  readonly ms: number;
};

/** Executes gated SQL. Injectable so tests never open a socket. `tunnel`
 * (assembled by `prepare()` from the connection's `ssh:` metadata) routes the
 * connection through the bastion instead of connecting directly. */
export type Runner = (
  conn: Connection,
  password: string,
  sql: string,
  options: QueryOptions,
  tunnel?: TunnelAuth,
) => Promise<QueryResult>;

/** Clamp a caller-supplied limit into the permitted range. */
export function clampRowLimit(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0)
    return DEFAULT_ROW_LIMIT;
  return Math.min(Math.floor(requested), MAX_ROW_LIMIT);
}

/** Clamp a caller-supplied timeout into the permitted range. */
export function clampTimeout(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0)
    return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.floor(requested), MAX_TIMEOUT_MS);
}

type Mysql2Connection = {
  query(sql: string): Promise<[unknown, unknown]>;
  execute(sql: string, values: readonly number[]): Promise<[unknown, unknown]>;
  end(): Promise<void>;
  destroy(): void;
};

type Mysql2Module = {
  createConnection(config: Record<string, unknown>): Promise<Mysql2Connection>;
};

async function loadMysql2(): Promise<Mysql2Module> {
  const mod = (await import("mysql2/promise")) as unknown as Mysql2Module & {
    default?: Mysql2Module;
  };
  return mod.default ?? mod;
}

/** Column names from a mysql2 field-packet array, best effort. */
function fieldNames(fields: unknown): string[] {
  if (!Array.isArray(fields)) return [];
  return fields.map((f) => {
    if (typeof f === "object" && f !== null && "name" in f) {
      const name = (f as { name: unknown }).name;
      return typeof name === "string" ? name : "";
    }
    return "";
  });
}

/** TLS client config for a connection's `ssl` mode. `forceTls` is the
 * secure-transport auto-retry path: TLS without CA verification (Workbench's
 * own default posture), applied only when the config pins no mode. */
export function sslConfigFor(mode: Connection["ssl"], forceTls: boolean): Record<string, unknown> {
  const effective = mode ?? (forceTls ? "required" : undefined);
  if (effective === "required") return { ssl: { rejectUnauthorized: false } };
  if (effective === "verify") return { ssl: { rejectUnauthorized: true } };
  return {};
}

/** MySQL error 3159: the server runs `require_secure_transport=ON` and
 * refused a plain-TCP connection. */
export function isSecureTransportError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { errno?: unknown; message?: unknown };
  if (e.errno === 3159) return true;
  return typeof e.message === "string" && /secure transport/i.test(e.message);
}

function cancelledError(): Error {
  return new Error("cancelled");
}

/**
 * A server that refuses plain TCP with error 3159 is retried once over TLS
 * unless the connection pins `ssl: "off"`.
 */
export const liveRunner: Runner = async (conn, password, sql, options, tunnel) => {
  try {
    return await runOnce(conn, password, sql, options, tunnel, false);
  } catch (error) {
    if (conn.ssl === undefined && isSecureTransportError(error)) {
      return await runOnce(conn, password, sql, options, tunnel, true);
    }
    throw error;
  }
};

type PgCursor = PgCursorClass;
type ParameterizedPgClient = {
  connect(): Promise<void>;
  query(text: string): Promise<unknown>;
  query(text: string, values: readonly string[]): Promise<unknown>;
  query(cursor: PgCursor): PgCursor;
  end(): Promise<void>;
};

/** Both are CJS with a non-analyzable `module.exports`, so only `default` is
 * reliably present however the file is loaded; see pg.d.ts for the types. */
async function loadPg(): Promise<PgModule> {
  return (await import("pg")).default;
}

async function loadPgCursor(): Promise<typeof PgCursorClass> {
  return (await import("pg-cursor")).default;
}

/** pg drives even a caller-supplied stream through net.Socket calls —
 * `setNoDelay`, `connect(port, host)`, then waiting on the 'connect' event
 * before it sends the startup packet. An SSH forwarded channel is a plain
 * Duplex that is already open, so those calls become no-ops and 'connect' is
 * emitted on the next tick. */
function pgTunnelStream(stream: Duplex): Duplex {
  const s = stream as Duplex & Record<"connect" | "setNoDelay" | "setKeepAlive", unknown>;
  s.setNoDelay = (): Duplex => s;
  s.setKeepAlive = (): Duplex => s;
  s.connect = (): Duplex => {
    setImmediate(() => s.emit("connect"));
    return s;
  };
  return s;
}

/** One Execute against the cursor's portal, bounded to `limit` rows. The bound
 * is applied by the SERVER (the portal suspends at `limit`), so a runaway
 * result is never produced, not merely dropped client-side. */
function readPortal(
  cursor: PgCursor,
  limit: number,
): Promise<{ rows: unknown[]; fields: string[] }> {
  return new Promise((resolve, reject) => {
    cursor.read(limit, (error, rows, result) => {
      if (error !== null && error !== undefined) reject(error);
      else resolve({ rows: rows ?? [], fields: fieldNames(result?.fields) });
    });
  });
}

/**
 * The Postgres driver. The transport layers are stated differently from MySQL:
 *
 *  - Stacked statements: pg's plain `query(text)` uses the SIMPLE protocol,
 *    which executes `;`-stacked statements — and an empty values array does
 *    NOT force the extended protocol (`requiresPreparation()` checks
 *    `values.length > 0`). The user's SQL therefore runs through a pg-cursor,
 *    which always submits Parse/Bind/Execute; the server then refuses a second
 *    statement with 42601 "cannot insert multiple commands into a prepared
 *    statement". Do not replace the cursor with `query(sql)`.
 *
 *  - Row cap: Postgres has no `sql_select_limit`, so the cap is the cursor's
 *    Execute row bound — the portal suspends at the limit server-side. This
 *    bounds what the server RETURNS, not what it computes: a sort or aggregate
 *    still does its full work before the first row, which is what
 *    `statement_timeout` is for. Per-row size is not bounded.
 *
 *  - Unlike MySQL, a READ ONLY transaction here refuses DDL as well as DML
 *    (25006), including a data-modifying CTE that parses as a select. Without
 *    it, autocommit would COMMIT each statement, so it is a hard requirement,
 *    not belt-and-braces.
 */
export const livePostgresRunner: Runner = async (conn, password, sql, options, tunnel) => {
  const pg = await loadPg();
  const Cursor = await loadPgCursor();
  const rowLimit = clampRowLimit(options.rowLimit);
  const timeoutMs = clampTimeout(options.timeoutMs);
  const signal = options.signal;
  if (signal?.aborted) throw cancelledError();

  let openTunnel: Tunnel | undefined;
  if (tunnel !== undefined) {
    openTunnel = await liveTunnel(
      tunnel,
      { host: conn.host, port: conn.port },
      SSH_READY_TIMEOUT_MS,
      signal,
    );
  }
  if (signal?.aborted) {
    openTunnel?.close();
    throw cancelledError();
  }

  const client = new pg.Client({
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password,
    // For Postgres the connection's `schema` is the database to open; omitted,
    // pg falls back to a database named after the user.
    ...(conn.schema !== undefined ? { database: conn.schema } : {}),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    ...sslConfigFor(conn.ssl, false),
    ...(openTunnel !== undefined ? { stream: pgTunnelStream(openTunnel.stream) } : {}),
  }) as ParameterizedPgClient;

  try {
    await client.connect();
  } catch (error) {
    openTunnel?.close();
    throw signal?.aborted ? cancelledError() : error;
  }

  // Cancellation: with a query active, end() destroys the socket, so the
  // in-flight read rejects immediately; the tunnel goes with it.
  const onAbort = (): void => {
    void client.end().catch(() => undefined);
    openTunnel?.close();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const started = Date.now();
  try {
    // Server-side query budget; the row cap is the cursor read below.
    await client.query("SELECT set_config('statement_timeout', $1, false)", [String(timeoutMs)]);
    await client.query("BEGIN READ ONLY");
    const cursor = client.query(new Cursor(sql));
    const result = await readPortal(cursor, rowLimit);
    await cursor.close();
    return { rows: result.rows, fields: result.fields, ms: Date.now() - started };
  } catch (error) {
    throw signal?.aborted ? cancelledError() : error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // Always roll back: nothing this extension runs may ever commit. A dead
    // socket makes both calls no-ops, so failures here are discarded.
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end().catch(() => undefined);
    openTunnel?.close();
  }
};

/**
 * One driver per engine, mirroring the dialect registry.
 *
 * Two of the five read-only layers are transport-level — refusing a stacked
 * second statement, and running inside a read-only transaction — and every
 * engine states both differently. So a connection is run by its own driver or
 * not at all, for the same reason `dialect.ts` refuses to default an unknown
 * engine: the parts that matter are the parts that differ.
 */
const RUNNERS: Readonly<Record<string, Runner>> = {
  [MYSQL.id]: liveRunner,
  [POSTGRES.id]: livePostgresRunner,
};

/** The driver for `engine`, or undefined when none is registered (refuse). */
export function runnerFor(engine: string | undefined): Runner | undefined {
  return RUNNERS[engine ?? DEFAULT_ENGINE];
}

/** Ids of every engine a driver can actually connect to, for refusal messages. */
export function drivenEngines(): string[] {
  return Object.keys(RUNNERS);
}

/** Dispatch one query to its connection's own driver. */
export const dispatchingRunner: Runner = (conn, password, sql, options, tunnel) => {
  const drive = runnerFor(conn.engine);
  if (drive === undefined) {
    return Promise.reject(
      new Error(
        `no driver for engine '${conn.engine ?? DEFAULT_ENGINE}'; connectable: ${drivenEngines().join(", ")}`,
      ),
    );
  }
  return drive(conn, password, sql, options, tunnel);
};

async function runOnce(
  conn: Connection,
  password: string,
  sql: string,
  options: QueryOptions,
  tunnel: TunnelAuth | undefined,
  forceTls: boolean,
): Promise<QueryResult> {
  const mysql = await loadMysql2();
  const rowLimit = clampRowLimit(options.rowLimit);
  const timeoutMs = clampTimeout(options.timeoutMs);
  const signal = options.signal;
  if (signal?.aborted) throw cancelledError();

  let openTunnel: Tunnel | undefined;
  if (tunnel !== undefined) {
    openTunnel = await liveTunnel(
      tunnel,
      { host: conn.host, port: conn.port },
      SSH_READY_TIMEOUT_MS,
      signal,
    );
  }
  if (signal?.aborted) {
    openTunnel?.close();
    throw cancelledError();
  }

  let connection: Mysql2Connection;
  try {
    connection = await mysql.createConnection({
      host: conn.host,
      port: conn.port,
      user: conn.user,
      password,
      // A schema-less connection selects no default database: the mysql2
      // `database` field is omitted entirely, not sent empty.
      ...(conn.schema !== undefined ? { database: conn.schema } : {}),
      // Security control, not a preference; see the file header.
      multipleStatements: false,
      connectTimeout: CONNECT_TIMEOUT_MS,
      dateStrings: true,
      ...sslConfigFor(conn.ssl, forceTls),
      // The forwarded SSH stream replaces the direct socket entirely.
      ...(openTunnel !== undefined ? { stream: openTunnel.stream } : {}),
    });
  } catch (error) {
    openTunnel?.close();
    throw signal?.aborted ? cancelledError() : error;
  }

  // Cancellation: destroying the connection rejects the in-flight query
  // immediately; the tunnel goes with it.
  const onAbort = (): void => {
    connection.destroy();
    openTunnel?.close();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const started = Date.now();
  try {
    // Caps the server applies regardless of what the SQL asks for.
    await connection.execute("SET SESSION sql_select_limit = ?", [rowLimit]);
    await connection.execute("SET SESSION max_execution_time = ?", [timeoutMs]);
    await connection.query("START TRANSACTION READ ONLY");
    const [rows, fields] = await connection.query(sql);
    return {
      rows: Array.isArray(rows) ? rows : [rows],
      fields: fieldNames(fields),
      ms: Date.now() - started,
    };
  } catch (error) {
    throw signal?.aborted ? cancelledError() : error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // Always roll back: nothing this extension runs may ever commit.
    try {
      await connection.query("ROLLBACK");
      await connection.end();
    } catch {
      connection.destroy();
    }
    openTunnel?.close();
  }
}
