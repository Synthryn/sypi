import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { app, fakeProgram, refusal, shop, folder, sqliteConnection } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const workspace = () => {
  const dir = folder();
  dirs.push(dir);
  return dir;
};

describe("production connections", () => {
  it("change nothing until the person confirms the named target", async () => {
    const dir = workspace();
    const h = app(dir, {
      connections: [sqliteConnection(shop(dir), { id: "shop-prod", readOnly: false })],
    });
    const sql = "DELETE FROM orders";
    expect(await refusal(h.call("db.execute", { sql }))).toContain("did not confirm");
    expect(h.dialogs).toEqual([expect.stringContaining("shop-prod")]);
    expect((await h.call("db.query", { sql: "SELECT count(*) FROM orders" })).rows).toEqual([
      ["30"],
    ]);
    h.person.confirm = true;
    expect((await h.call("db.execute", { sql })).count).toBe(30);
  });
});

const psql = (dir: string) =>
  fakeProgram(
    dir,
    "psql",
    `case "$*" in *rolsuper*) printf 'rolsuper\\nt\\n' ;; *) printf 'a\\n1\\n' ;; esac`,
  );
describe("a PostgreSQL superuser", () => {
  const postgres = (dir: string, readOnly: boolean) =>
    app(dir, {
      psql: psql(dir),
      connections: [{ id: `su-${String(readOnly)}`, kind: "postgres", database: "d", readOnly }],
    });

  it("is refused db.query on a read-only connection", async () => {
    const h = postgres(workspace(), true);
    expect(await refusal(h.call("db.query", { sql: "SELECT 1" }))).toContain("superuser");
  });

  it("is warned on a writable one", async () => {
    const h = postgres(workspace(), false);
    const card = await h.call("db.query", { sql: "SELECT 1" });
    expect(JSON.stringify(card.meta)).toContain("superuser");
  });
});
