import { afterEach, describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { detect } from "../src/scan.ts";
import { cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const SQL_UP = "-- +goose Up\ncreate table t (id int);\n-- +goose Down\ndrop table t;\n";

/** What each tool's project looks like on disk, and the migrations it must list in order. */
const PROJECTS: readonly {
  id: string;
  files: Record<string, string>;
  dir: string;
  entries: string[];
}[] = [
  {
    id: "prisma",
    files: {
      "prisma/schema.prisma": 'datasource db { provider = "postgresql" }\n',
      "prisma/migrations/20240102_posts/migration.sql": "create table posts ();\n",
      "prisma/migrations/20240101_init/migration.sql": "create table users ();\n",
      "prisma/migrations/migration_lock.toml": 'provider = "postgresql"\n',
    },
    dir: "prisma/migrations",
    entries: ["20240101_init", "20240102_posts"],
  },
  {
    id: "drizzle",
    files: {
      "drizzle.config.ts": 'export default { out: "./db/drizzle", schema: "./schema.ts" };\n',
      "db/drizzle/0001_next.sql": "alter table a add b int;\n",
      "db/drizzle/0000_init.sql": "create table a ();\n",
      "db/drizzle/meta/_journal.json": "{}",
    },
    dir: "db/drizzle",
    entries: ["0000_init", "0001_next"],
  },
  {
    id: "knex",
    files: {
      "knexfile.js": "module.exports = { migrations: { directory: './db/migrate' } };\n",
      "db/migrate/20240102_b.js": "",
      "db/migrate/20240101_a.js": "",
    },
    dir: "db/migrate",
    entries: ["20240101_a", "20240102_b"],
  },
  {
    id: "typeorm",
    files: {
      "package.json": '{"dependencies":{"typeorm":"^0.3.0"}}',
      "src/data-source.ts": 'export const ds = { migrations: ["src/db/migration/*.ts"] };\n',
      "src/db/migration/1700000000001-Second.ts": "",
      "src/db/migration/1700000000000-First.ts": "",
    },
    dir: "src/db/migration",
    entries: ["1700000000000-First", "1700000000001-Second"],
  },
  {
    id: "sequelize",
    files: {
      "package.json": '{"devDependencies":{"sequelize-cli":"^6.0.0"}}',
      ".sequelizerc":
        "module.exports = { 'migrations-path': path.resolve(__dirname, 'db', 'migrations') };\n",
      "db/migrations/20240101-create-user.js": "",
    },
    dir: "db/migrations",
    entries: ["20240101-create-user"],
  },
  {
    id: "alembic",
    files: {
      "alembic.ini": "[alembic]\nscript_location = %(here)s/migrations\n",
      "migrations/versions/aaa_first.py": "revision = 'aaa111'\ndown_revision = None\n",
      "migrations/versions/zzz_second.py": "revision = 'bbb222'\ndown_revision = 'aaa111'\n",
      "migrations/versions/mmm_third.py":
        "revision: str = 'ccc333'\ndown_revision: Union[str, None] = 'bbb222'\n",
    },
    dir: "migrations/versions",
    // The chain, not the file names, gives the order.
    entries: ["aaa111", "bbb222", "ccc333"],
  },
  {
    id: "django",
    files: {
      "manage.py": "",
      "shop/migrations/__init__.py": "",
      "shop/migrations/0002_price.py": "",
      "shop/migrations/0001_initial.py": "",
      "users/migrations/0001_initial.py": "",
      "node_modules/x/migrations/0001_bad.py": "",
    },
    dir: "",
    entries: ["shop.0001_initial", "shop.0002_price", "users.0001_initial"],
  },
  {
    id: "rails",
    files: {
      Gemfile: "gem 'rails'\n",
      "db/migrate/20240102000000_add_posts.rb": "",
      "db/migrate/20240101000000_create_users.rb": "",
    },
    dir: "db/migrate",
    entries: ["20240101000000_create_users", "20240102000000_add_posts"],
  },
  {
    id: "diesel",
    files: {
      "diesel.toml": '[migrations_directory]\ndir = "migrations"\n',
      "migrations/2024-01-02-000000_posts/up.sql": "create table posts ();\n",
      "migrations/2024-01-02-000000_posts/down.sql": "drop table posts;\n",
      "migrations/2024-01-01-000000_users/up.sql": "create table users ();\n",
    },
    dir: "migrations",
    entries: ["2024-01-01-000000_users", "2024-01-02-000000_posts"],
  },
  {
    id: "sqlx",
    files: {
      "Cargo.toml": '[dependencies]\nsqlx = { version = "0.8" }\n',
      "migrations/20240101000000_users.up.sql": "create table users ();\n",
      "migrations/20240101000000_users.down.sql": "drop table users;\n",
      "migrations/20240102000000_posts.sql": "create table posts ();\n",
    },
    dir: "migrations",
    entries: ["20240101000000_users", "20240102000000_posts"],
  },
  {
    id: "flyway",
    files: {
      "flyway.conf": "flyway.locations=filesystem:sql\n",
      "sql/V2__posts.sql": "create table posts ();\n",
      "sql/V1__users.sql": "create table users ();\n",
    },
    dir: "sql",
    entries: ["V1__users", "V2__posts"],
  },
  {
    id: "goose",
    files: {
      "db/migrations/00002_posts.sql": SQL_UP,
      "db/migrations/00001_users.sql": SQL_UP,
    },
    dir: "db/migrations",
    entries: ["00001_users", "00002_posts"],
  },
  {
    id: "golang-migrate",
    files: {
      "migrations/000001_users.up.sql": "create table users ();\n",
      "migrations/000001_users.down.sql": "drop table users;\n",
      "migrations/000002_posts.up.sql": "create table posts ();\n",
      "migrations/000002_posts.down.sql": "drop table posts;\n",
    },
    dir: "migrations",
    entries: ["000001_users", "000002_posts"],
  },
];

describe("tool detection", () => {
  it.each(PROJECTS)("finds $id from its files and lists its migrations in order", (spec) => {
    const { root } = project(spec.files);
    const { chosen } = detect(root, DEFAULTS);
    expect(chosen?.kind.id).toBe(spec.id);
    expect(chosen?.det.dir).toBe(spec.dir);
    expect(chosen?.kind.entries(root, chosen.det).map((entry) => entry.id)).toEqual(spec.entries);
  });

  it("finds nothing in a project without a migration tool", () => {
    const { root } = project({ "package.json": "{}", "README.md": "" });
    expect(detect(root, DEFAULTS).chosen).toBeUndefined();
  });

  it("groups the up and down file of a migration and keeps the up one first", () => {
    const { root } = project(PROJECTS.find((one) => one.id === "golang-migrate")?.files ?? {});
    const { chosen } = detect(root, DEFAULTS);
    expect(chosen?.kind.entries(root, chosen.det)[0]?.files).toEqual([
      "migrations/000001_users.up.sql",
      "migrations/000001_users.down.sql",
    ]);
  });

  it("follows the tool and directory settings", () => {
    const { root } = project({
      ...PROJECTS[2]?.files,
      "prisma/schema.prisma": "",
      "custom/20240301_c.js": "",
    });
    expect(detect(root, DEFAULTS).chosen?.kind.id).toBe("prisma");
    expect(detect(root, DEFAULTS).others).toEqual(["Knex"]);
    const knex = detect(root, { ...DEFAULTS, tool: "knex", directory: "custom" });
    expect(knex.chosen?.kind.id).toBe("knex");
    expect(knex.chosen?.kind.entries(root, knex.chosen.det).map((entry) => entry.id)).toEqual([
      "20240301_c",
    ]);
  });
});
