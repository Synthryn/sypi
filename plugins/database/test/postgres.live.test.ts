import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, cleanup, engineOf, folder, refusal } from "./helpers.ts";

/** A real, throwaway Postgres server on a unix socket; the suite is skipped when the server programs are not installed. */
const BIN = [
  "/opt/homebrew/bin",
  "/opt/homebrew/opt/libpq/bin",
  "/usr/local/bin",
  "/usr/lib/postgresql/17/bin",
  "/usr/lib/postgresql/16/bin",
];
const find = (name: string) =>
  BIN.map((dir) => join(dir, name)).find(existsSync) ??
  spawnSync("which", [name], { encoding: "utf8" }).stdout.trim();
const programs = { initdb: find("initdb"), pg_ctl: find("pg_ctl"), psql: find("psql") };
const installed = Object.values(programs).every((path) => path !== "");

const dir = installed ? folder() : "";
const PORT = 54000 + (process.pid % 900);
const sql = (text: string) =>
  execFileSync(
    programs.psql,
    ["-X", "-q", "-h", dir, "-p", String(PORT), "-U", "sypi", "-d", "postgres", "-c", text],
    { encoding: "utf8" },
  );

beforeAll(() => {
  if (!installed) return;
  execFileSync(programs.initdb, ["-D", join(dir, "data"), "-U", "sypi", "--auth=trust"], {
    stdio: "ignore",
  });
  execFileSync(
    programs.pg_ctl,
    [
      "-D",
      join(dir, "data"),
      "-o",
      `-k ${dir} -c listen_addresses='' -p ${PORT}`,
      "-l",
      join(dir, "log"),
      "-w",
      "start",
    ],
    { stdio: "ignore" },
  );
  sql("CREATE SCHEMA reports");
  sql(`CREATE TABLE people (id serial PRIMARY KEY, name text NOT NULL, bio text, born date DEFAULT '2000-01-01');
       CREATE UNIQUE INDEX people_name ON people (name);
       CREATE TABLE pets (id serial PRIMARY KEY, owner int NOT NULL REFERENCES people(id), species text CHECK (species <> ''));
       CREATE VIEW names AS SELECT name FROM people;
       CREATE TABLE reports.monthly (month text, total numeric);
       INSERT INTO people (name, bio) SELECT 'person ' || g, CASE WHEN g % 2 = 0 THEN '' END FROM generate_series(1, 60) g;
       INSERT INTO people (name, bio) VALUES ('Quote, "Comma"', E'two\\nlines');
       INSERT INTO pets (owner, species) VALUES (1, 'cat'), (1, 'dog')`);
}, 90000);
afterAll(() => {
  if (installed)
    spawnSync(programs.pg_ctl, ["-D", join(dir, "data"), "-m", "immediate", "stop"], {
      stdio: "ignore",
    });
  cleanup();
});

const start = (settings: Record<string, unknown> = {}, connection: Record<string, unknown> = {}) =>
  app(dir, {
    psql: programs.psql,
    connections: [
      {
        id: "live",
        kind: "postgres",
        host: dir,
        port: PORT,
        user: "sypi",
        database: "postgres",
        ...connection,
      },
    ],
    ...settings,
  });

describe.skipIf(!installed)("a real Postgres", () => {
  it("lists tables with columns and estimates, the default schema bare", async () => {
    const card = await start().call("db.schema", {});
    expect(card.rows.map((row: string[]) => row.slice(0, 2))).toEqual([
      ["names", "view"],
      ["people", "table"],
      ["pets", "table"],
      ["reports.monthly", "table"],
    ]);
    expect(card.rows[1]?.[3]).toBe("id integer PK, name text, bio text, born date");
  });

  it("describes a table: types, defaults, keys, indexes, foreign keys and checks", async () => {
    const { call } = start();
    const people = await call("db.schema", { table: "people" });
    expect(people.rows).toEqual([
      ["id", "integer", "no", "nextval('people_id_seq'::regclass)", "PK"],
      ["name", "text", "no", "", ""],
      ["bio", "text", "yes", "", ""],
      ["born", "date", "yes", "'2000-01-01'::date", ""],
    ]);
    expect(people.meta.map((entry: { key: string }) => entry.key)).toEqual(
      expect.arrayContaining(["index people_name", "index people_pkey", "primary key people_pkey"]),
    );
    expect(people.meta).toContainEqual({ key: "index people_name", value: "UNIQUE btree (name)" });
    const pets = await call("db.schema", { table: "pets" });
    expect(
      pets.meta.some((entry: { value: string }) =>
        entry.value.startsWith("FOREIGN KEY (owner) REFERENCES people(id)"),
      ),
    ).toBe(true);
    expect(
      pets.meta.some((entry: { key: string }) => entry.key === "check pets_species_check"),
    ).toBe(true);
    expect(
      (await call("db.schema", { table: "reports.monthly" })).rows.map((row: string[]) => row[0]),
    ).toEqual(["month", "total"]);
  });

  it("returns rows with NULL, the empty string, quotes and newlines kept apart", async () => {
    const card = await start().call("db.query", {
      sql: "SELECT name, bio FROM people WHERE id IN (2, 3, 61) ORDER BY id",
    });
    expect(card.rows).toEqual([
      ["person 2", ""],
      ["person 3", "NULL"],
      ['Quote, "Comma"', "two↵lines"],
    ]);
  });

  it("pages through a result", async () => {
    const { call } = start();
    const sqlText = "SELECT id FROM people ORDER BY id";
    const first = await call("db.query", { sql: sqlText, limit: 25 });
    expect(first.rows).toHaveLength(25);
    expect(first.text).toContain("offset 25");
    const last = await call("db.query", { sql: sqlText, limit: 25, offset: 50 });
    expect(last.rows.flat()).toEqual(Array.from({ length: 11 }, (_, at) => String(51 + at)));
    expect(last.truncated).toBe(false);
  });

  it("refuses writes in every form, and nothing changes", async () => {
    const { call } = start();
    for (const text of [
      "DELETE FROM people",
      "SELECT 1; DELETE FROM people",
      "SELECT * INTO copy FROM people",
      "SELECT pg_terminate_backend(1)",
    ])
      expect(await refusal(call("db.query", { sql: text }))).toMatch(
        /read statements only|One statement per call/u,
      );
    expect(sql("SELECT count(*) FROM people")).toContain("61");
  });

  it("is stopped by the server's read-only transaction even if the classifier were fooled", async () => {
    const engine = engineOf(dir, {
      psql: programs.psql,
      connections: [
        { id: "live", kind: "postgres", host: dir, port: PORT, user: "sypi", database: "postgres" },
      ],
    });
    const window = { offset: 0, limit: 10, signal: undefined };
    for (const text of [
      "DELETE FROM people",
      "CREATE TABLE evil (a int)",
      "SELECT nextval('people_id_seq')",
      "UPDATE people SET name = 'x'",
    ])
      await expect(engine.read(text, window)).rejects.toThrow(/read-only transaction/u);
    // The statement cannot leave the transaction either: a second statement in the same -c is a single implicit transaction.
    await expect(engine.read("SELECT 1; COMMIT; DELETE FROM people", window)).rejects.toThrow(
      /read-only transaction/u,
    );
    expect(sql("SELECT count(*) FROM people")).toContain("61");
  });

  it("stops a statement at timeoutSeconds", async () => {
    const started = Date.now();
    const message = await refusal(
      start({ timeoutSeconds: 1 }).call("db.query", { sql: "SELECT pg_sleep(8)" }),
    );
    expect(message).toMatch(/statement timeout|ran over/u);
    expect(Date.now() - started).toBeLessThan(6000);
  });

  it("reports a bad statement as the server's message", async () => {
    expect(
      await refusal(start().call("db.query", { sql: "SELECT * FROM no_such_table" })),
    ).toContain('relation "no_such_table" does not exist');
  });

  it("db.execute changes data, counts rows and returns RETURNING rows", async () => {
    const { call } = start();
    const updated = await call("db.execute", {
      sql: "UPDATE people SET bio = 'edited' WHERE id <= 5",
    });
    expect(updated.summary).toBe("5 rows affected.");
    const inserted = await call("db.execute", {
      sql: "INSERT INTO people (name) VALUES ('new one') RETURNING id, name",
    });
    expect(inserted.rows).toEqual([["62", "new one"]]);
    expect(sql("SELECT count(*) FROM people WHERE bio = 'edited'")).toContain("5");
    await call("db.execute", { sql: "CREATE TABLE scratch (a int)" });
    expect((await call("db.schema", { filter: "scratch" })).rows).toHaveLength(1);
  });

  it("db.execute is refused on a read-only connection and fails cleanly on a constraint", async () => {
    expect(
      await refusal(
        start({}, { readOnly: true }).call("db.execute", { sql: "DELETE FROM people" }),
      ),
    ).toContain("read-only in the package settings");
    expect(
      await refusal(
        start().call("db.execute", { sql: "INSERT INTO people (name) VALUES ('person 7')" }),
      ),
    ).toContain("duplicate key");
  });
});
