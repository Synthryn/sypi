import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCsv, parseTsv } from "../src/csv.ts";
import { app, cleanup, fakeProgram, folder, refusal } from "./helpers.ts";

afterEach(cleanup);

const NULL_MARK = "\u0001NULL\u0001";
const lines = (file: string) => readFileSync(file, "utf8").trimEnd().split("\n");
const envOf = (file: string) =>
  Object.fromEntries(
    lines(file).map((line) => [
      line.slice(0, line.indexOf("=")),
      line.slice(line.indexOf("=") + 1),
    ]),
  );

const postgres = (
  dir: string,
  body: string,
  connection: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
  secrets: Record<string, string> = {},
) =>
  app(
    dir,
    {
      psql: fakeProgram(dir, "psql", body),
      connections: [
        {
          id: "pg",
          kind: "postgres",
          host: "db.example.org",
          port: 5433,
          database: "app",
          user: "ana",
          ...connection,
        },
      ],
      ...settings,
    },
    secrets,
  );
const mysql = (dir: string, body: string, connection: Record<string, unknown> = {}) =>
  app(dir, {
    mysql: fakeProgram(dir, "mysql", body),
    connections: [
      {
        id: "my",
        kind: "mysql",
        host: "db.example.org",
        database: "app",
        user: "ana",
        ...connection,
      },
    ],
  });

describe("Postgres through psql", () => {
  it("reads inside a read-only transaction and a read-only session, with the statement as its own -c", async () => {
    const dir = folder();
    const { call } = postgres(dir, `printf 'id,name\\n1,Ada\\n2,${NULL_MARK}\\n3,""\\n'`);
    const card = await call("db.query", { sql: "SELECT id, name FROM people" });
    expect(card.rows).toEqual([
      ["1", "Ada"],
      ["2", "NULL"],
      ["3", ""],
    ]);
    const args = lines(join(dir, "psql.args"));
    expect(args).toContain("--host=db.example.org");
    expect(args).toContain("--port=5433");
    expect(args).toContain("--username=ana");
    expect(args).toContain("--dbname=app");
    expect(args).toContain("--no-password");
    const commands = args.flatMap((arg, at) => (args[at - 1] === "-c" ? [arg] : []));
    expect(commands).toEqual(["BEGIN READ ONLY", "SELECT id, name FROM people", "ROLLBACK"]);
    expect(envOf(join(dir, "psql.env"))["PGOPTIONS"]).toContain(
      "-c default_transaction_read_only=on",
    );
    expect(envOf(join(dir, "psql.env"))["PGOPTIONS"]).toContain("-c statement_timeout=30000");
  });

  it("never lets a backslash command through", async () => {
    const dir = folder();
    const { call } = postgres(dir, "exit 0");
    expect(await refusal(call("db.query", { sql: "SELECT 1 \\! touch /tmp/x" }))).toContain(
      "backslash",
    );
    expect(await refusal(call("db.execute", { sql: "SELECT 1 \\! touch /tmp/x" }))).toContain(
      "backslash",
    );
  });

  it("keeps the password out of the arguments, from a file only the owner can read", async () => {
    const dir = folder();
    const secret = join(dir, "pg.pass");
    writeFileSync(secret, "s3cret!\n");
    chmodSync(secret, 0o600);
    const { call } = postgres(dir, "printf 'a\\n1\\n'", { passwordFile: secret });
    await call("db.query", { sql: "SELECT 1" });
    expect(envOf(join(dir, "psql.env"))["PGPASSWORD"]).toBe("s3cret!");
    expect(readFileSync(join(dir, "psql.args"), "utf8")).not.toContain("s3cret");
  });

  it("takes the password the person entered in Settings from the host, and it wins over a file", async () => {
    const dir = folder();
    const file = join(dir, "pg.pass");
    writeFileSync(file, "from-file\n");
    chmodSync(file, 0o600);
    const { call } = postgres(
      dir,
      "printf 'a\n1\n'",
      { passwordSecret: true, passwordFile: file },
      {},
      { pg: "stored-1!" },
    );
    await call("db.query", { sql: "SELECT 1" });
    expect(envOf(join(dir, "psql.env"))["PGPASSWORD"]).toBe("stored-1!");
    expect(readFileSync(join(dir, "psql.args"), "utf8")).not.toContain("stored-1");
    // No value stored for the connection: the client's own lookup applies.
    const none = postgres(dir, "printf 'a\n1\n'", { passwordSecret: true }, {}, {});
    await none.call("db.query", { sql: "SELECT 1" });
    expect(envOf(join(dir, "psql.env"))["PGPASSWORD"]).toBeUndefined();
  });

  it("refuses a password file others can read", async () => {
    const dir = folder();
    const secret = join(dir, "pg.pass");
    writeFileSync(secret, "s3cret");
    chmodSync(secret, 0o644);
    const { call } = postgres(dir, "printf 'a\\n1\\n'", { passwordFile: secret });
    expect(await refusal(call("db.query", { sql: "SELECT 1" }))).toContain("chmod 600");
    expect(
      await refusal(
        postgres(dir, "exit 0", { passwordFile: join(dir, "nope") }).call("db.query", {
          sql: "SELECT 1",
        }),
      ),
    ).toContain("cannot be read");
  });

  it("passes ssl as the client's sslmode and sets none otherwise", async () => {
    const dir = folder();
    await postgres(dir, "printf 'a\\n1\\n'", { ssl: "require" }).call("db.query", {
      sql: "SELECT 1",
    });
    expect(envOf(join(dir, "psql.env"))["PGSSLMODE"]).toBe("require");
    await postgres(dir, "printf 'a\\n1\\n'").call("db.query", { sql: "SELECT 1" });
    expect(envOf(join(dir, "psql.env"))["PGSSLMODE"]).toBeUndefined();
  });

  it("does not hand the runtime's environment to psql", async () => {
    const dir = folder();
    process.env["SYPI_TEST_LEAK"] = "leaked";
    try {
      await postgres(dir, "printf 'a\\n1\\n'").call("db.query", { sql: "SELECT 1" });
    } finally {
      delete process.env["SYPI_TEST_LEAK"];
    }
    expect(envOf(join(dir, "psql.env"))["SYPI_TEST_LEAK"]).toBeUndefined();
  });

  it("writes with the approved statement only and reads the affected rows from the command tag", async () => {
    const dir = folder();
    const { call } = postgres(dir, "echo 'UPDATE 3'");
    const card = await call("db.execute", { sql: "UPDATE people SET active = true" });
    expect(card.summary).toBe("3 rows affected.");
    const args = lines(join(dir, "psql.args"));
    expect(args.filter((arg, at) => args[at - 1] === "-c")).toEqual([
      "UPDATE people SET active = true",
    ]);
    expect(args).not.toContain("-q");
    expect(envOf(join(dir, "psql.env"))["PGOPTIONS"]).not.toContain("read_only");
  });

  it("reports the server's error text and a missing client", async () => {
    const dir = folder();
    const { call } = postgres(
      dir,
      `echo 'psql: error: connection to server failed: FATAL:  password authentication failed' >&2; exit 2`,
    );
    expect(await refusal(call("db.query", { sql: "SELECT 1" }))).toBe(
      "connection to server failed: FATAL:  password authentication failed",
    );
    const gone = app(dir, {
      psql: join(dir, "no-such-psql"),
      connections: [{ id: "pg", kind: "postgres" }],
    });
    expect(await refusal(gone.call("db.query", { sql: "SELECT 1" }))).toContain("is not installed");
  });

  it("stops reading at maxOutputBytes and says so", async () => {
    const dir = folder();
    const wide = "x".repeat(90);
    const endless = `printf 'n\\n'; i=0; while [ $i -lt 5000 ]; do echo "${wide}$i"; i=$((i+1)); done`;
    const cut = await postgres(dir, endless, {}, { maxOutputBytes: 10000 }).call("db.query", {
      sql: "SELECT n FROM big",
      limit: 200,
    });
    expect(cut.rows.length).toBeGreaterThan(50);
    expect(cut.rows.length).toBeLessThan(110);
    expect(cut.truncated).toBe(true);
    expect(cut.text).toContain("maxOutputBytes");
    const enough = await postgres(dir, endless, {}, { maxOutputBytes: 10000 }).call("db.query", {
      sql: "SELECT n FROM big",
      limit: 20,
    });
    expect(enough.rows).toHaveLength(20);
    expect(enough.text).not.toContain("maxOutputBytes");
  });

  it("describes a table from the catalog rows", async () => {
    const dir = folder();
    const body = [
      `case "$*" in`,
      `  *"FROM pg_class c JOIN"*) printf 'n,r,k,t,o\\npublic,people,table,12,16385\\nstats,hits,view,-1,16390\\n' ;;`,
      `  *"FROM pg_attribute"*) printf 'o,a,t,n,d,k\\n16385,id,integer,f,"now()",PK\\n16385,name,text,t,,\\n16390,day,date,t,,\\n' ;;`,
      `  *"FROM pg_indexes"*) printf 'n,d\\npeople_pkey,CREATE UNIQUE INDEX people_pkey ON public.people USING btree (id)\\n' ;;`,
      `  *"FROM pg_constraint"*) printf 'n,t,d\\npeople_name_key,unique,UNIQUE (name)\\n' ;;`,
      `esac`,
    ].join("\n");
    const { call } = postgres(dir, body);
    const overview = await call("db.schema", {});
    expect(overview.rows).toEqual([
      ["people", "table", "12", "id integer PK, name text"],
      ["stats.hits", "view", "", "day date"],
    ]);
    const detail = await call("db.schema", { table: "people" });
    expect(detail.rows).toEqual([
      ["id", "integer", "no", "now()", "PK"],
      ["name", "text", "yes", "", ""],
    ]);
    expect(detail.meta).toContainEqual({ key: "index people_pkey", value: "UNIQUE btree (id)" });
    expect(detail.meta).toContainEqual({ key: "unique people_name_key", value: "UNIQUE (name)" });
  });
});

describe("MySQL through mysql", () => {
  it("reads in a read-only session with the password in the environment", async () => {
    const dir = folder();
    const secret = join(dir, "my.pass");
    writeFileSync(secret, "pw\n");
    chmodSync(secret, 0o600);
    const { call } = mysql(dir, `printf 'id\\tname\\n1\\tAda\\n2\\tNULL\\n3\\ta\\\\tb\\\\nc\\n'`, {
      passwordFile: secret,
    });
    const card = await call("db.query", { sql: "SELECT id, name FROM people" });
    expect(card.rows).toEqual([
      ["1", "Ada"],
      ["2", "NULL"],
      ["3", "a↵b↵c"],
    ]);
    const args = lines(join(dir, "mysql.args"));
    expect(args).toContain("--init-command=SET SESSION TRANSACTION READ ONLY");
    expect(args).toContain("--host=db.example.org");
    expect(args).toContain("--user=ana");
    expect(args.at(-1)).toBe("SELECT id, name FROM people");
    expect(envOf(join(dir, "mysql.env"))["MYSQL_PWD"]).toBe("pw");
    expect(args.join("\n")).not.toContain("pw");
  });

  it("writes without the read-only session and reports ROW_COUNT", async () => {
    const dir = folder();
    const { call } = mysql(dir, `printf 'affected\\n4\\n'`);
    const card = await call("db.execute", { sql: "DELETE FROM people WHERE old -- trailing" });
    expect(card.summary).toBe("4 rows affected.");
    const args = lines(join(dir, "mysql.args"));
    expect(args.join("\n")).not.toContain("READ ONLY");
    expect(args.join("\n")).toContain(
      "DELETE FROM people WHERE old -- trailing\n;\nSELECT ROW_COUNT()",
    );
  });

  it("applies the ssl setting as the client's ssl-mode", async () => {
    const dir = folder();
    await mysql(dir, "printf 'a\\n1\\n'", { ssl: "require" }).call("db.query", { sql: "SELECT 1" });
    expect(lines(join(dir, "mysql.args"))).toContain("--ssl-mode=REQUIRED");
  });

  it("lists tables with their columns from information_schema", async () => {
    const dir = folder();
    const body = [
      `case "$*" in`,
      `  *"information_schema.tables"*) printf 'n\\tk\\tr\\npeople\\ttable\\t7\\nv_people\\tview\\tNULL\\n' ;;`,
      `  *"information_schema.columns"*) printf 't\\tc\\ty\\tn\\td\\tk\\npeople\\tid\\tint\\t0\\t\\tPK\\npeople\\tname\\tvarchar(80)\\t1\\tNULL\\t\\n' ;;`,
      `esac`,
    ].join("\n");
    const card = await mysql(dir, body).call("db.schema", {});
    expect(card.rows).toEqual([
      ["people", "table", "7", "id int PK, name varchar(80)"],
      ["v_people", "view", "", ""],
    ]);
  });
});

describe("the result parsers", () => {
  it("reads CSV with quotes, embedded newlines and NULL", () => {
    expect(parseCsv(`a,b\r\n"x,""y""",${NULL_MARK}\n"multi\nline",\n`, NULL_MARK)).toEqual([
      ["a", "b"],
      ['x,"y"', null],
      ["multi\nline", ""],
    ]);
    expect(parseCsv("", NULL_MARK)).toEqual([]);
    expect(parseCsv("a\n1", NULL_MARK)).toEqual([["a"], ["1"]]);
  });
  it("reads batch output with its escapes", () => {
    expect(parseTsv("a\tb\nNULL\tx\\ty\\\\z\n")).toEqual([
      ["a", "b"],
      [null, "x\ty\\z"],
    ]);
  });
});
