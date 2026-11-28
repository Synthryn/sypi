import { describe, expect, it } from "vitest";
import type { Entry } from "../src/files.ts";
import { PARSERS } from "../src/parse.ts";

const entries = (...ids: string[]): Entry[] => ids.map((id) => ({ id, name: id, files: [] }));
/** The states a parser found, as `id:state` in the order it said them. */
const states = (
  parser: (text: string, list: readonly Entry[]) => { id: string; state: string }[],
  text: string,
  list: Entry[],
) => parser(text, list).map((mark) => `${mark.id}:${mark.state}`);

describe("status outputs", () => {
  it("prisma: pending ones are listed, an up-to-date schema is all applied", () => {
    const list = entries("20240101_init", "20240102_posts", "20240103_idx");
    const pending = `Prisma schema loaded from prisma/schema.prisma
Datasource "db": PostgreSQL database "app", schema "public" at "localhost:5432"

3 migrations found in prisma/migrations

Following migration have not yet been applied:
20240103_idx

To apply migrations in development run prisma migrate dev.
To apply migrations in production run prisma migrate deploy.
`;
    expect(states(PARSERS.prisma, pending, list)).toEqual([
      "20240101_init:applied",
      "20240102_posts:applied",
      "20240103_idx:pending",
    ]);
    expect(states(PARSERS.prisma, "Database schema is up to date!\n", list)).toEqual([
      "20240101_init:applied",
      "20240102_posts:applied",
      "20240103_idx:applied",
    ]);
    expect(states(PARSERS.prisma, "Error: P1001: Can't reach database server\n", list)).toEqual([]);
  });

  it("knex: completed and pending sections", () => {
    const text =
      "Using environment: development\nFound 1 Completed Migration file/files.\n20240101_a.js\nFound 1 Pending Migration file/files.\n20240102_b.js\n";
    expect(states(PARSERS.knex, text, entries("20240101_a", "20240102_b"))).toEqual([
      "20240101_a:applied",
      "20240102_b:pending",
    ]);
  });

  it("typeorm and diesel: [X] and [ ] boxes, with or without a counter", () => {
    const list = entries("1700000000000-First", "1700000000001-Second");
    expect(
      states(
        PARSERS.typeorm,
        "query: SELECT * FROM migrations\n [X] 1 First1700000000000\n [ ] Second1700000000001\n",
        list,
      ),
    ).toEqual(["1700000000000-First:applied", "1700000000001-Second:pending"]);
    expect(
      states(
        PARSERS.diesel,
        "Migrations:\n  [X] 2024-01-01-000000_users\n  [ ] 2024-01-02-000000_posts\n",
        entries("2024-01-01-000000_users", "2024-01-02-000000_posts"),
      ),
    ).toEqual(["2024-01-01-000000_users:applied", "2024-01-02-000000_posts:pending"]);
  });

  it("sequelize and rails: up and down lines", () => {
    expect(
      states(
        PARSERS.sequelize,
        "Loaded configuration file\nup 20240101-create-user.js\ndown 20240102-add-post.js\n",
        entries("20240101-create-user", "20240102-add-post"),
      ),
    ).toEqual(["20240101-create-user:applied", "20240102-add-post:pending"]);
    const rails = `
Status   Migration ID    Migration Name
--------------------------------------------------
  up     20240101000000  Create users
 down    20240102000000  Add posts
`;
    expect(
      states(
        PARSERS.rails,
        rails,
        entries("20240101000000_create_users", "20240102000000_add_posts"),
      ),
    ).toEqual(["20240101000000_create_users:applied", "20240102000000_add_posts:pending"]);
  });

  it("alembic: the current revision and everything older is applied, newer is pending", () => {
    const history = `bbb222 -> ccc333 (head), third
aaa111 -> bbb222 (current), second
<base> -> aaa111, first
`;
    expect(states(PARSERS.alembic, history, entries("aaa111", "bbb222", "ccc333"))).toEqual([
      "aaa111:applied",
      "bbb222:applied",
      "ccc333:pending",
    ]);
    // Nothing marked current: nothing has run.
    expect(
      states(
        PARSERS.alembic,
        "aaa111 -> bbb222 (head), second\n<base> -> aaa111, first\n",
        entries("aaa111", "bbb222"),
      ),
    ).toEqual(["aaa111:pending", "bbb222:pending"]);
  });

  it("django: the plan keeps its order and boxes", () => {
    const plan = "[X]  shop.0001_initial\n[X]  users.0001_initial\n[ ]  shop.0002_price\n";
    expect(
      states(
        PARSERS.django,
        plan,
        entries("shop.0001_initial", "shop.0002_price", "users.0001_initial"),
      ),
    ).toEqual([
      "shop.0001_initial:applied",
      "users.0001_initial:applied",
      "shop.0002_price:pending",
    ]);
  });

  it("goose: dated rows are applied, Pending rows are not", () => {
    const text = `2024/03/01 10:00:00     Applied At                  Migration
2024/03/01 10:00:00     =======================================
2024/03/01 10:00:00     Mon Jan  1 10:00:00 2024 -- 00001_users.sql
2024/03/01 10:00:00     Pending                  -- 00002_posts.sql
`;
    expect(states(PARSERS.goose, text, entries("00001_users", "00002_posts"))).toEqual([
      "00001_users:applied",
      "00002_posts:pending",
    ]);
  });

  it("golang-migrate: the version printed is the newest applied; a dirty one failed", () => {
    const list = entries("000001_users", "000002_posts", "000003_idx");
    expect(states(PARSERS["golang-migrate"], "2\n", list)).toEqual([
      "000001_users:applied",
      "000002_posts:applied",
      "000003_idx:pending",
    ]);
    expect(states(PARSERS["golang-migrate"], "2 (dirty)\n", list)[1]).toBe("000002_posts:failed");
    expect(states(PARSERS["golang-migrate"], "error: no migration\n", list)).toEqual([
      "000001_users:pending",
      "000002_posts:pending",
      "000003_idx:pending",
    ]);
  });

  it("sqlx: installed and pending by version", () => {
    expect(
      states(
        PARSERS.sqlx,
        "20240101000000/installed users\n20240102000000/pending posts\n",
        entries("20240101000000_users", "20240102000000_posts"),
      ),
    ).toEqual(["20240101000000_users:applied", "20240102000000_posts:pending"]);
  });

  it("flyway: the info table's version and state cells", () => {
    const table = `+-----------+---------+-------------+------+---------------------+---------+----------+
| Category  | Version | Description | Type | Installed On        | State   | Undoable |
+-----------+---------+-------------+------+---------------------+---------+----------+
| Versioned | 1       | users       | SQL  | 2024-01-01 10:00:00 | Success | No       |
| Versioned | 2       | posts       | SQL  |                     | Pending | No       |
+-----------+---------+-------------+------+---------------------+---------+----------+`;
    expect(states(PARSERS.flyway, table, entries("V1__users", "V2__posts"))).toEqual([
      "V1__users:applied",
      "V2__posts:pending",
    ]);
  });
});
