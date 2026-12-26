import { afterAll, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { judgeTarget, productionReason } from "../src/guard.ts";
import { cleanup, project } from "./helpers.ts";

afterAll(cleanup);
const config = configuration({});
const LOCAL = "postgres://u:pw@localhost/app";

describe("the address", () => {
  it.each([
    "postgres:///app?host=db.corp",
    "postgres://localhost/app?hostaddr=10.0.0.5",
    "postgres://localhost:5432,db.corp:5432/app",
    "postgres:///app?host=localhost,db.corp",
    "host=db.corp dbname=app",
    "postgres://localhost/acmeprod",
  ])("is production: %s", (url) => {
    expect(productionReason(url, config)).not.toBe("");
  });

  it.each([LOCAL, "postgres:///app?host=/var/run/postgresql", "file:./dev.db"])(
    "is not: %s",
    (url) => expect(productionReason(url, config)).toBe(""),
  );
});

describe("a tool's own settings", () => {
  const judge = (kind: string, dir: string, files: Record<string, string>) =>
    judgeTarget(
      project(files).root,
      kind,
      { dir, source: "data-source.ts" },
      { url: LOCAL, source: ".env" },
      config,
    );

  it.each([
    ["knex", "migrations", { "knexfile.js": "module.exports = { connection: 'x' };" }],
    ["alembic", "m/versions", { "alembic.ini": "[alembic]\nsqlalchemy.url = %(DB)s\n" }],
    [
      "alembic",
      "m/versions",
      { "alembic.ini": "[alembic]\nsqlalchemy.url = postgresql://db.corp/app\n" },
    ],
    ["rails", "db/migrate", { "config/database.yml": "production:\n  host: db.corp\n" }],
    [
      "prisma",
      "prisma/migrations",
      {
        "prisma/schema.prisma":
          'datasource db {\n url = env("DATABASE_URL")\n directUrl = env("DIRECT_URL")\n}\n',
      },
    ],
  ])("asks for %s when the target differs or is unknown", (kind, dir, files) => {
    expect(judge(kind, dir, files)).not.toBe("");
  });

  const SETTINGS = "import os\nSECRET = os.environ['SECRET_KEY']\n";

  it.each<[string, string, Record<string, string>]>([
    [
      "sequelize, whose development host is remote",
      "migrations",
      {
        "config/config.json":
          '{"development":{"host":"db.corp"},"production":{"use_env_variable":"DATABASE_URL"}}',
      },
    ],
    [
      "sequelize, whose settings .sequelizerc moves",
      "migrations",
      {
        "config/config.json": '{"production":{"use_env_variable":"DATABASE_URL"}}',
        ".sequelizerc": "module.exports = { 'config': path.resolve('db', 'settings.js') };",
      },
    ],
    [
      "drizzle, which prefers another variable",
      "drizzle",
      {
        "drizzle.config.ts":
          "export default { dbCredentials: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL } };",
      },
    ],
    [
      "drizzle, with a computed address",
      "drizzle",
      {
        "drizzle.config.ts":
          "const a = process.env.DATABASE_URL;\nexport default { dbCredentials: { url: pick(a) } };",
      },
    ],
    [
      "django, which names the variable only in a comment",
      "app/migrations",
      {
        "site/settings.py": `${SETTINGS}DATABASES = {'default': {'HOST': 'db.corp'}}  # was os.environ['DATABASE_URL']\n`,
      },
    ],
    [
      "alembic, whose env.py sets a literal address",
      "m/versions",
      {
        "m/env.py":
          'old = os.environ["DATABASE_URL"]\nconfig.set_main_option("sqlalchemy.url", "postgresql://db.corp/app")\n',
      },
    ],
    [
      "knex, with a shorthand connection",
      "migrations",
      {
        "knexfile.js":
          "const { connection } = load();\nmodule.exports = { development: { connection }, production: { connection: process.env.DATABASE_URL } };",
      },
    ],
    [
      "typeorm, with a host from another variable",
      "migrations",
      {
        "data-source.ts":
          "new DataSource({ host: process.env.DB_HOST, url: process.env.DATABASE_URL });",
      },
    ],
    [
      "rails, which prefers another variable",
      "db/migrate",
      {
        "config/database.yml":
          'development:\n  url: <%= ENV["DIRECT_URL"] || ENV["DATABASE_URL"] %>\n',
      },
    ],
    [
      "rails, with a host from another variable",
      "db/migrate",
      {
        "config/database.yml":
          'development:\n  host: <%= ENV["DB_HOST"] %>\nproduction:\n  url: <%= ENV["DATABASE_URL"] %>\n',
      },
    ],
  ])("asks for %s", (name, dir, files) => {
    expect(judge(name.split(/[ ,]/u)[0] ?? "", dir, files)).not.toBe("");
  });

  it.each<[string, string, Record<string, string>]>([
    [
      "knex",
      "migrations",
      {
        "knexfile.js":
          "module.exports = {\n  development: { connection: { host: '127.0.0.1' } },\n  production: { connection: process.env.DATABASE_URL },\n};",
      },
    ],
    [
      "sequelize",
      "migrations",
      {
        "config/config.json":
          '{"development":{"host":"localhost"},"production":{"use_env_variable":"DATABASE_URL"}}',
      },
    ],
    [
      "drizzle",
      "drizzle",
      {
        "drizzle.config.ts":
          'import { defineConfig } from "drizzle-kit";\nexport default defineConfig({ schema: "./src/**/*.ts", dbCredentials: { url: process.env.DATABASE_URL! } });',
      },
    ],
    [
      "django",
      "app/migrations",
      {
        "site/settings.py": `${SETTINGS}DATABASES = {\n    'default': dj_database_url.parse(os.environ['DATABASE_URL']),\n}\nSTATIC_URL = 'https://cdn.corp/'\n`,
      },
    ],
    [
      "alembic",
      "m/versions",
      {
        "alembic.ini": "[alembic]\nsqlalchemy.url = driver://user:pass@localhost/dbname\n",
        "m/env.py":
          'config.set_main_option("sqlalchemy.url", os.environ["DATABASE_URL"])\nurl = config.get_main_option("sqlalchemy.url")\ncontext.configure(\n    url=url,\n)\n',
      },
    ],
    [
      "rails",
      "db/migrate",
      { "config/database.yml": 'production:\n  url: <%= ENV["DATABASE_URL"] %>\n' },
    ],
  ])("does not ask when %s connects to the judged address", (kind, dir, files) => {
    expect(judge(kind, dir, files)).toBe("");
  });
});
