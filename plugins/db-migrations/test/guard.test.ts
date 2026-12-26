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
      { dir, source: "" },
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

  it("does not ask when the tool connects to the judged address", () => {
    expect(
      judge("knex", "migrations", {
        "knexfile.js": "module.exports = { connection: process.env.DATABASE_URL };",
      }),
    ).toBe("");
  });
});
