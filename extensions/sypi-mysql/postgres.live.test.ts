/**
 * Postgres driver against a REAL server. Skipped (visibly, as a skipped suite
 * in the run summary) unless SYPI_PG_LIVE=1, because CI has no Postgres and
 * the suite must stay hermetic without one. To run it:
 *
 *   docker run -d --name sypi-pg -e POSTGRES_PASSWORD=sypi-test-pw \
 *     -e POSTGRES_USER=sypi -e POSTGRES_DB=sypidb -p 5432:5432 postgres:17-alpine
 *   SYPI_PG_LIVE=1 npx vitest run extensions/sypi-mysql/postgres.live.test.ts
 *
 * Every SQL payload below that attacks the transport would already be refused
 * by gate.ts; running it here, straight into the driver, is the point — these
 * tests prove the TRANSPORT backstops hold on the wire, not just the parser.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection } from "./config.ts";
import type { QueryOptions, QueryResult } from "./db.ts";
import { livePostgresRunner } from "./db.ts";

const LIVE = process.env["SYPI_PG_LIVE"] === "1";
const HOST = "127.0.0.1";
const PORT = Number(process.env["SYPI_PG_PORT"] ?? 5432);
const USER = "sypi";
const PASSWORD = "sypi-test-pw";
const DATABASE = "sypidb";
const TABLE = "sypi_live_orders";
const SEED_ROWS = 5000;

const CONN: Connection = {
  engine: "postgres",
  host: HOST,
  port: PORT,
  user: USER,
  schema: DATABASE,
};

function run(sql: string, options: QueryOptions = {}): Promise<QueryResult> {
  return livePostgresRunner(CONN, PASSWORD, sql, options);
}

/** Count via the driver itself — a read, so the read-only path can serve it. */
async function countRows(where = ""): Promise<number> {
  const r = await run(`SELECT count(*)::int AS n FROM ${TABLE} ${where}`);
  const first = r.rows[0] as { n?: unknown } | undefined;
  return typeof first?.n === "number" ? first.n : -1;
}

describe.skipIf(!LIVE)("postgres driver against a live server (SYPI_PG_LIVE=1)", () => {
  // Seeding needs a writable session, so it uses pg directly (dynamically:
  // with the suite skipped, pg may not be installed at collection time).
  let admin: { query(sql: string): Promise<unknown>; end(): Promise<void> };

  beforeAll(async () => {
    const pg = (await import("pg")).default;
    const client = new pg.Client({
      host: HOST,
      port: PORT,
      user: USER,
      password: PASSWORD,
      database: DATABASE,
    });
    await client.connect();
    admin = client;
    await admin.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await admin.query(`CREATE TABLE ${TABLE} (id serial PRIMARY KEY, note text)`);
    await admin.query(
      `INSERT INTO ${TABLE} (note) SELECT 'row ' || g FROM generate_series(1, ${SEED_ROWS}) g`,
    );
  });

  afterAll(async () => {
    await admin.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await admin.end();
  });

  it("runs a plain SELECT and returns rows with field names", async () => {
    const r = await run(`SELECT id, note FROM ${TABLE} ORDER BY id LIMIT 5`);
    expect(r.rows).toHaveLength(5);
    expect(r.fields).toEqual(["id", "note"]);
    expect(r.rows[0]).toMatchObject({ id: 1, note: "row 1" });
  });

  it("runs SHOW, which has no FETCH-able cursor form", async () => {
    const r = await run("SHOW server_version");
    expect(r.rows).toHaveLength(1);
    expect(r.fields).toEqual(["server_version"]);
  });

  it("caps a large result at the requested row limit, server-side", async () => {
    const r = await run(`SELECT * FROM ${TABLE}`, { rowLimit: 100 });
    expect(r.rows).toHaveLength(100);
  });

  it("caps an unbounded query at the default row limit", async () => {
    const r = await run(`SELECT * FROM ${TABLE}`);
    expect(r.rows).toHaveLength(1000);
  });

  it("refuses INSERT, UPDATE and DELETE inside the read-only transaction", async () => {
    for (const sql of [
      `INSERT INTO ${TABLE} (note) VALUES ('intruder')`,
      `UPDATE ${TABLE} SET note = 'clobbered' WHERE id = 1`,
      `DELETE FROM ${TABLE} WHERE id = 1`,
    ]) {
      await expect(run(sql), sql).rejects.toThrow(/read-only transaction/);
    }
    expect(await countRows()).toBe(SEED_ROWS);
    expect(await countRows("WHERE note IN ('intruder', 'clobbered')")).toBe(0);
  });

  it("refuses DDL inside the read-only transaction, unlike MySQL", async () => {
    await expect(run("CREATE TABLE sypi_live_ddl (id int)")).rejects.toThrow(
      /read-only transaction/,
    );
    await expect(run(`DROP TABLE ${TABLE}`)).rejects.toThrow(/read-only transaction/);
    expect(await countRows()).toBe(SEED_ROWS);
  });

  it("refuses a data-modifying CTE, which parses as a plain select", async () => {
    const sql = `WITH d AS (UPDATE ${TABLE} SET note = 'cte' WHERE id = 1 RETURNING *) SELECT * FROM d`;
    await expect(run(sql)).rejects.toThrow(/read-only transaction/);
    expect(await countRows("WHERE note = 'cte'")).toBe(0);
  });

  it("never executes the second of two stacked statements", async () => {
    await expect(run(`SELECT 1; DELETE FROM ${TABLE}`)).rejects.toThrow(/multiple commands/);
    expect(await countRows()).toBe(SEED_ROWS);
  });

  it("refuses the backslash payload as two statements, at the protocol level", async () => {
    // Under the simple protocol this executes the DELETE (the backslash is
    // data, so the quote after it closes the string). The cursor's extended
    // protocol makes the server itself see and refuse both statements.
    await expect(run(`SELECT 'a\\' ; DELETE FROM ${TABLE} --'`)).rejects.toThrow(
      /multiple commands/,
    );
    expect(await countRows()).toBe(SEED_ROWS);
  });

  it("treats a dollar-quoted payload as one harmless literal", async () => {
    // One statement whose LITERAL contains "; DELETE ...": the server never
    // sees a second statement. The gate still refuses it upstream because the
    // literal scanner cannot pair dollar quotes; this pins the transport half.
    const r = await run(`SELECT $$ ; DELETE FROM ${TABLE} $$ AS x`);
    expect(r.rows).toHaveLength(1);
    expect(await countRows()).toBe(SEED_ROWS);
  });

  it("enforces the query timeout server-side via statement_timeout", async () => {
    await expect(run("SELECT pg_sleep(5)", { timeoutMs: 300 })).rejects.toThrow(
      /statement timeout/,
    );
  });

  it("aborts an in-flight query when the signal fires", async () => {
    const controller = new AbortController();
    const pending = run("SELECT pg_sleep(5)", { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expect(pending).rejects.toThrow("cancelled");
  });

  it("connects without a schema by falling back to pg's default database", async () => {
    // No `database` is sent; pg then opens a database named after the user,
    // which this server does not have — the point is that the failure is the
    // server's named refusal, proving the field was genuinely omitted.
    const bare: Connection = { engine: "postgres", host: HOST, port: PORT, user: USER };
    await expect(livePostgresRunner(bare, PASSWORD, "SELECT 1", {})).rejects.toThrow(
      /database "sypi" does not exist/,
    );
  });
});
