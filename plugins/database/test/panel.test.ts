import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, type Harness, folder, shop, sqliteConnection } from "./helpers.ts";

afterEach(cleanup);
const start = (settings: Record<string, unknown> = {}) => {
  const dir = folder();
  const file = shop(dir);
  const other = shop(dir, "other.db");
  const harness = app(dir, {
    connections: [sqliteConnection(file), { ...sqliteConnection(other), id: "other" }],
    ...settings,
  });
  return { ...harness, dir };
};
const tablesOf = (h: Harness) =>
  h
    .labels()
    .filter((label) => label.includes("·") && !label.startsWith("●") && !label.startsWith("○"));

describe("/db", () => {
  it("with several connections asks which one, until a default is set", async () => {
    const h = start();
    await h.command();
    expect(h.labels().slice(0, 2)).toEqual(["○ shop (sqlite)", "○ other (sqlite)"]);
    expect(h.texts().join("\n")).toContain("Name a connection: shop, other");
    expect(h.panels.at(-1)?.required.toSorted()).toEqual(["button", "group", "input", "text"]);
    const chosen = start({ defaultConnection: "other" });
    await chosen.command();
    expect(chosen.labels()).toContain("● other (sqlite)");
    expect(chosen.buttons().filter((id) => id.startsWith("table:"))).toHaveLength(3);
  });

  it("with a single connection shows its tables with kinds", async () => {
    const dir = folder();
    const h = app(dir, { connections: [sqliteConnection(shop(dir))] });
    await h.command();
    expect(h.buttons()).toEqual(["table:0", "table:1", "table:2", "refresh"]);
    expect(h.labels().slice(0, 3)).toEqual([
      "big_orders  ·  view",
      "customers  ·  table",
      "orders  ·  table",
    ]);
  });

  it("opens a table: its columns, keys and a preview of rows", async () => {
    const dir = folder();
    const h = app(dir, { connections: [sqliteConnection(shop(dir))], previewRows: 2 });
    await h.command();
    await h.press("table:1");
    const text = h.texts().join("\n");
    expect(text).toContain("4 columns");
    expect(text).toContain("id INTEGER PK");
    expect(text).toContain("index customers_email: UNIQUE (email)");
    expect(text).toContain("ada@example.com");
    expect(text).toContain("bob@example.com");
    expect(text).not.toContain("cy@example.com");
    expect(text).toContain("NULL");
  });

  it("previewRows and nullText change what is drawn", async () => {
    const dir = folder();
    const file = shop(dir);
    const h = app(dir, { connections: [sqliteConnection(file)], previewRows: 3, nullText: "—" });
    await h.command();
    await h.press("table:1");
    const text = h.texts().join("\n");
    expect(text).toContain("cy@example.com");
    expect(text).toContain("—");
    expect(text).not.toContain("NULL");
  });

  it("runs a typed read-only query and pages it", async () => {
    const dir = folder();
    const h = app(dir, { connections: [sqliteConnection(shop(dir))], panelRows: 4 });
    await h.command();
    await h.type("sql", "SELECT id, total FROM orders ORDER BY id");
    expect(h.labels()).toContain("Next rows");
    expect(h.labels()).not.toContain("Previous rows");
    expect(h.texts().join("\n")).toContain("40");
    expect(h.texts().join("\n")).not.toContain("50");
    await h.press("page:next");
    expect(h.texts().join("\n")).toContain("50");
    expect(h.labels()).toContain("Previous rows");
    await h.press("page:prev");
    expect(h.labels()).not.toContain("Previous rows");
  });

  it("shows the refusal for a statement that is not a read, and leaves the data", async () => {
    const dir = folder();
    const h = app(dir, { connections: [sqliteConnection(shop(dir))] });
    await h.command();
    await h.type("sql", "DELETE FROM customers");
    expect(h.texts().join("\n")).toContain("db.query runs read statements only");
    await h.type("sql", "SELECT count(*) AS n FROM customers");
    expect(h.texts().join("\n")).toContain("3");
  });

  it("tablesShown limits the list and says how many are left", async () => {
    const dir = folder();
    const h = app(dir, { connections: [sqliteConnection(shop(dir))], tablesShown: 2 });
    await h.command();
    expect(h.buttons().filter((id) => id.startsWith("table:"))).toHaveLength(2);
    expect(h.texts().join("\n")).toContain("1 more");
  });

  it("switches connection with its button and with /db <id>", async () => {
    const h = start();
    await h.command("shop");
    await h.press("table:1");
    expect(h.texts().join("\n")).toContain("ada@example.com");
    await h.command("other");
    expect(h.labels()).toContain("● other (sqlite)");
    expect(h.texts().join("\n")).not.toContain("ada@example.com");
    await h.press("use:shop");
    expect(h.labels()).toContain("● shop (sqlite)");
  });

  it("runs /db followed by a read statement", async () => {
    const h = start();
    await h.command("shop");
    await h.command("SELECT email FROM customers WHERE id = 3");
    expect(h.texts().join("\n")).toContain("cy@example.com");
  });

  it("Refresh picks up a table created since", async () => {
    const h = start();
    await h.command("shop");
    expect(tablesOf(h)).toHaveLength(3);
    await h.call("db.execute", { connection: "shop", sql: "CREATE TABLE late (a)" });
    await h.press("refresh");
    expect(tablesOf(h)).toHaveLength(4);
  });

  it("says what to do when no database is set up or a table list is empty", async () => {
    const dir = folder();
    const none = app(dir, null);
    await none.command();
    expect(none.texts().join("\n")).toContain("No database is connected");
    const broken = app(dir, { connections: [{ id: "x", kind: "sqlite", path: "missing.db" }] });
    await broken.command();
    expect(broken.texts().join("\n")).toContain("does not exist");
  });

  it("answers an action that is gone without failing", async () => {
    const h = start();
    await h.command("shop");
    const done = await h.press("nonsense");
    expect(done).toEqual({ status: "That action is no longer available." });
  });
});
