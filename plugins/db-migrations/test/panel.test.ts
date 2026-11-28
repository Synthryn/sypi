import { afterEach, describe, expect, it } from "vitest";
import { interactionsOf } from "../src/nodes.ts";
import { cleanup, closeAll, KNEX_FILES, start } from "./helpers.ts";

afterEach(cleanup);
afterEach(closeAll);

const codes = (box: ReturnType<typeof start>) =>
  box.nodes().flatMap((node) => (node.kind === "code" ? [node.text] : []));
const ids = (box: ReturnType<typeof start>) =>
  box.buttons().map((button) => `${button.nodeId} | ${button.label}`);

describe("/migrate panel", () => {
  it("shows the tool, the counts, every migration with its state and the first pending one's SQL", async () => {
    const box = start();
    await box.command();
    expect(box.chips()).toEqual(["Knex/neutral", "applied 2/success", "pending 1/warning"]);
    expect(box.table()).toEqual([
      ["1", "20240101_create_users", "applied"],
      ["2", "20240102_add_posts", "applied"],
      ["3", "20240103_add_idx", "pending"],
    ]);
    expect(codes(box)).toEqual(["exports.up = (k) => k.raw('create index idx on posts (id)');\n"]);
    expect(box.texts()).toContain("20240103_add_idx");
  });

  it("declares exactly the interaction kinds its tree uses", async () => {
    const box = start();
    await box.command();
    expect(interactionsOf(box.latest()).toSorted()).toEqual(
      ["badges", "button", "choice", "code", "group", "input", "table", "text"].toSorted(),
    );
  });

  it("shows the text of the migration the person picks", async () => {
    const box = start();
    await box.command();
    await box.choose("select", "20240101_create_users");
    expect(codes(box)[0]).toContain("createTable('users'");
    expect(box.nodes().find((node) => node.kind === "choice")).toMatchObject({
      selectedId: "20240101_create_users",
    });
  });

  it("offers apply when something is pending, rollback when something is applied, and puts the command in the message box", async () => {
    const box = start();
    await box.command();
    expect(ids(box)).toContain("client:insert:/migrate apply | Apply pending (1)");
    expect(ids(box)).toContain("client:insert:/migrate rollback | Roll back one");
    await box.call("migrations.apply", { action: "apply" });
    await box.press("refresh");
    expect(ids(box).some((one) => one.includes("/migrate apply"))).toBe(false);
  });

  it("creates a migration from the typed name: the button appears once the name is valid", async () => {
    const box = start();
    await box.command();
    expect(ids(box).some((one) => one.includes("/migrate create"))).toBe(false);
    await box.type("name", "add users table");
    expect(ids(box)).toContain("client:insert:/migrate create add_users_table | Create migration");
    expect(box.nodes().find((node) => node.kind === "input")).toMatchObject({
      value: "add users table",
    });
    await box.type("name", "no/slash");
    expect(ids(box).some((one) => one.includes("/migrate create"))).toBe(false);
  });

  it("explains what the tool cannot do instead of offering a button", async () => {
    const box = start(
      {},
      {
        "prisma/schema.prisma": "",
        "prisma/migrations/20240101_a/migration.sql": "create table a ();\n",
      },
    );
    await box.command();
    expect(box.texts().join("\n")).toContain("Prisma Migrate has no way to undo a migration");
    expect(ids(box).some((one) => one.includes("/migrate rollback"))).toBe(false);
    const flyway = start({}, { "flyway.conf": "", "sql/V1__a.sql": "create table a ();\n" });
    await flyway.command();
    expect(flyway.texts().join("\n")).toContain("Flyway has no generator");
    expect(flyway.nodes().some((node) => node.kind === "input")).toBe(false);
  });

  it("shows both files of a migration with up and down", async () => {
    const box = start(
      {},
      {
        "diesel.toml": "",
        "migrations/2024-01-01-000000_users/up.sql": "create table users ();\n",
        "migrations/2024-01-01-000000_users/down.sql": "drop table users;\n",
      },
    );
    await box.command();
    expect(codes(box)).toEqual(["create table users ();\n", "drop table users;\n"]);
    expect(box.nodes().flatMap((node) => (node.kind === "code" ? [node.language] : []))).toEqual([
      "sql",
      "sql",
    ]);
  });

  it("warns on a production-looking database", async () => {
    const box = start(
      {},
      { ...KNEX_FILES, ".env": "DATABASE_URL=postgres://u:pw@prod-db.internal.example.com/x\n" },
    );
    await box.command();
    expect(box.chips()).toContain("production/danger");
    expect(box.texts().join("\n")).toContain("need --confirm-production");
    expect(box.texts().join("\n")).not.toContain("pw@");
  });

  it("pages through a long list from the newest page, and Older and Newer move it", async () => {
    const files: Record<string, string> = { "knexfile.js": "" };
    for (let n = 1; n <= 5; n++) files[`migrations/2024010${n}_m${n}.js`] = `// ${n}\n`;
    const box = start({ rowsShown: 2 }, files);
    await box.command();
    expect(box.table().map((row) => row[1])).toEqual(["20240104_m4", "20240105_m5"]);
    expect(box.buttons().map((button) => button.label)).toContain("Older");
    expect(box.buttons().map((button) => button.label)).not.toContain("Newer");
    await box.press("prev");
    expect(box.table().map((row) => row[1])).toEqual(["20240102_m2", "20240103_m3"]);
    await box.press("prev");
    await box.press("prev");
    expect(box.table().map((row) => row[1])).toEqual(["20240101_m1", "20240102_m2"]);
    expect(box.buttons().map((button) => button.label)).not.toContain("Older");
    await box.press("next");
    expect(box.table().map((row) => row[1])).toEqual(["20240103_m3", "20240104_m4"]);
  });

  it("follows the labels, tones and row settings", async () => {
    const box = start({
      applyLabel: "Migrate now",
      rollbackLabel: "Undo",
      createLabel: "New",
      appliedTone: "info",
      pendingTone: "danger",
      rowsShown: 1,
    });
    await box.command();
    expect(box.chips()).toEqual(["Knex/neutral", "applied 2/info", "pending 1/danger"]);
    expect(ids(box)).toContain("client:insert:/migrate apply | Migrate now (1)");
    expect(ids(box)).toContain("client:insert:/migrate rollback | Undo");
    expect(box.table()).toHaveLength(1);
    await box.type("name", "x");
    expect(ids(box)).toContain("client:insert:/migrate create x | New");
  });

  it("cuts the shown text to previewBytes", async () => {
    const box = start(
      { previewBytes: 200 },
      {
        ...KNEX_FILES,
        "migrations/20240103_add_idx.js": `// ${"x".repeat(900)}\n`,
      },
    );
    await box.command();
    expect(codes(box)[0]?.length).toBe(200);
  });

  it("says when there is no tool, and does nothing when switched off", async () => {
    const none = start({}, { "README.md": "" });
    await none.command();
    expect(none.texts().join("\n")).toContain("No migration tool found");
    expect(none.table()).toEqual([]);
    none.nextConfig({ enabled: false });
    await expect(none.command()).rejects.toThrow("turned off");
  });
});

describe("/migrate command", () => {
  it("hands apply, rollback and create to migrations.apply as a run of its own", async () => {
    const box = start();
    await box.command("apply");
    await box.command("rollback --confirm-production");
    await box.command("create add users");
    const delegated = box.effects.filter((effect) => effect["kind"] === "child.delegate");
    expect(delegated.map((effect) => [effect["tool"], effect["input"]])).toEqual([
      ["migrations.apply", { action: "apply" }],
      ["migrations.apply", { action: "rollback", confirmProduction: true }],
      ["migrations.apply", { action: "create", name: "add users" }],
    ]);
    expect(box.texts()[0]).toContain("Migration create started: approve it");
  });

  it("rejects what it does not understand", async () => {
    const box = start();
    await expect(box.command("drop")).rejects.toThrow("Use /migrate");
    await expect(box.command("create")).rejects.toThrow("Use /migrate");
    await expect(box.command("apply now")).rejects.toThrow("Use /migrate");
  });
});
