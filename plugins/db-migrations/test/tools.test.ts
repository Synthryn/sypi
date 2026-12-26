import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, closeAll, KNEX_FILES, project, start, track, app } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);
afterEach(closeAll);

const PROD = {
  ...KNEX_FILES,
  ".env": "DATABASE_URL=postgres://app:secret-pw@db.example.com:5432/shop\n",
};
const calls = (log: string) =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("migrate:list"));

describe("migrations.status", () => {
  it("lists the migrations in order with the state the tool reports", async () => {
    const box = start();
    const result = await box.call("migrations.status", {});
    expect(result["tool"]).toBe("Knex");
    expect(result["rows"]).toEqual([
      ["20240101_create_users", "applied"],
      ["20240102_add_posts", "applied"],
      ["20240103_add_idx", "pending"],
    ]);
    expect([result["applied"], result["pending"]]).toEqual([2, 1]);
    expect(result["summary"]).toContain("Knex: 3 migrations, 2 applied, 1 pending");
  });

  it("says so when no tool is found, and when the tool is not installed", async () => {
    const none = track(app(project({ "README.md": "" }).root));
    expect((await none.call("migrations.status", {}))["summary"]).toContain(
      "No migration tool found",
    );
    const { root } = project(KNEX_FILES);
    const missing = track(app(root, { path: [] }));
    const result = await missing.call("migrations.status", {});
    expect((result["rows"] as string[][]).map((row) => row[1])).toEqual([
      "unknown",
      "unknown",
      "unknown",
    ]);
    expect((result["notes"] as string[]).join(" ")).toContain("knex is not installed here");
  });

  it("reuses a scan for cacheSeconds, and refresh scans again", async () => {
    const box = start({ cacheSeconds: 600 });
    await box.call("migrations.status", {});
    await box.call("migrations.status", {});
    expect(readFileSync(box.log, "utf8").split("\n").filter(Boolean)).toHaveLength(1);
    await box.call("migrations.status", { refresh: true });
    expect(readFileSync(box.log, "utf8").split("\n").filter(Boolean)).toHaveLength(2);
  });

  it("keeps the database address out of the notes when the tool fails", async () => {
    const failing = `#!/bin/sh\necho "cannot reach $DATABASE_URL" >&2; exit 1\n`;
    const box = start({}, KNEX_FILES, failing);
    const result = await box.call("migrations.status", {});
    const notes = (result["notes"] as string[]).join(" ");
    expect(notes).toContain("cannot reach [redacted]");
    expect(notes).not.toContain("secret-pw");
  });

  it("follows toolRows and the enabled setting", async () => {
    const box = start({ toolRows: 2 });
    const result = await box.call("migrations.status", {});
    expect((result["rows"] as string[][]).map((row) => row[0])).toEqual([
      "20240102_add_posts",
      "20240103_add_idx",
    ]);
    expect(result["truncated"]).toBe(true);
    box.nextConfig({ path: [box.bin], enabled: false });
    await expect(box.call("migrations.status", {})).rejects.toThrow("turned off");
  });
});

describe("migrations.apply", () => {
  it("applies the pending migrations as a job, shows its output and sees the new state", async () => {
    const box = start();
    const result = await box.call("migrations.apply", { action: "apply" });
    expect(result["status"]).toBe("exited");
    expect(result["exitCode"]).toBe(0);
    expect(result["command"]).toBe("knex migrate:latest");
    expect(String(result["output"])).toContain("Batch 2 run: 1 migrations");
    // The address the tool printed is hidden.
    expect(String(result["output"])).toContain("connecting to [redacted]");
    expect(String(result["output"])).not.toContain("secret-pw");
    expect(calls(box.log)).toEqual(["migrate:latest"]);
    const after = await box.call("migrations.status", {});
    expect(after["pending"]).toBe(0);
    // Nothing is pending now: another apply does not run.
    const again = await box.call("migrations.apply", { action: "apply" });
    expect([again["refused"], again["text"]]).toEqual([
      true,
      "Nothing is pending: every migration is applied.",
    ]);
    expect(calls(box.log)).toEqual(["migrate:latest"]);
  });

  it("rolls back one and creates a named migration", async () => {
    const box = start();
    expect((await box.call("migrations.apply", { action: "rollback" }))["status"]).toBe("exited");
    const created = await box.call("migrations.apply", {
      action: "create",
      name: "add users table",
    });
    expect(String(created["output"])).toContain("Created Migration: add_users_table");
    expect(calls(box.log)).toEqual(["migrate:rollback", "migrate:make add_users_table"]);
  });

  it("refuses what the tool cannot do, a bad name and bad input, running nothing", async () => {
    const prisma = start(
      {},
      { "prisma/schema.prisma": "", "prisma/migrations/20240101_a/migration.sql": "" },
    );
    const rollback = await prisma.call("migrations.apply", { action: "rollback" });
    expect([rollback["refused"], rollback["text"]]).toEqual([
      true,
      "Prisma Migrate has no way to undo a migration (it has no down migrations).",
    ]);
    const box = start();
    const bad = await box.call("migrations.apply", { action: "create", name: "x; rm -rf /" });
    expect(String(bad["text"])).toContain("A migration name is 1 to 60");
    expect((await box.call("migrations.apply", { action: "create" }))["refused"]).toBe(true);
    expect((await box.call("migrations.apply", { action: "drop" }))["refused"]).toBe(true);
    expect((await box.call("migrations.apply", { action: "apply", extra: 1 }))["refused"]).toBe(
      true,
    );
    expect(calls(box.log)).toEqual([]);
  });

  it("refuses apply and rollback on a production-looking database unless confirmed", async () => {
    const box = start({}, PROD);
    const refused = await box.call("migrations.apply", { action: "apply" });
    expect(refused["refused"]).toBe(true);
    expect(String(refused["text"])).toContain(
      "looks like production (the host db.example.com is not this machine)",
    );
    expect(String(refused["text"])).not.toContain("secret-pw");
    expect((await box.call("migrations.apply", { action: "rollback" }))["refused"]).toBe(true);
    expect(calls(box.log)).toEqual([]);
    expect(box.asks[0]).toContain("db.example.com");
    // A flag from the model cannot stand in for the user's answer.
    const flagged = await box.call("migrations.apply", {
      action: "apply",
      confirmProduction: true,
    });
    expect(flagged["refused"]).toBe(true);
    box.answer.yes = true;
    const confirmed = await box.call("migrations.apply", { action: "apply" });
    expect(confirmed["status"]).toBe("exited");
    expect(calls(box.log)).toEqual(["migrate:latest"]);
  });

  it("does not ask for confirmation to create a migration, and follows the guard settings", async () => {
    const box = start({}, PROD);
    expect((await box.call("migrations.apply", { action: "create", name: "x" }))["status"]).toBe(
      "exited",
    );
    const off = start({ guard: "off" }, PROD);
    expect((await off.call("migrations.apply", { action: "apply" }))["status"]).toBe("exited");
    const local = start({}, KNEX_FILES);
    expect((await local.call("migrations.apply", { action: "apply" }))["status"]).toBe("exited");
    const patterns = start({ productionPatterns: ["app_dev"] }, KNEX_FILES);
    expect(
      String((await patterns.call("migrations.apply", { action: "apply" }))["text"]),
    ).toContain('the address contains "app_dev"');
    const lenient = start({ remoteIsProduction: false }, PROD);
    expect((await lenient.call("migrations.apply", { action: "apply" }))["status"]).toBe("exited");
  });

  it("reads the address from the configured env files and variable", async () => {
    const files = {
      ...KNEX_FILES,
      ".env": "DATABASE_URL=postgres://localhost/dev\n",
      "config/prod.env": "export DB='postgres://db.example.com/x' # note\n",
    };
    const box = start({ envFiles: ["config/prod.env"], urlVariable: "DB" }, files);
    const refused = await box.call("migrations.apply", { action: "apply" });
    expect(String(refused["text"])).toContain("db.example.com");
  });

  it("an env file that exists but cannot be read stops the run instead of skipping the production check", async () => {
    const { ".env": _unused, ...rest } = PROD;
    const box = start({}, { ...rest, ".env/unreadable-as-a-file": "" });
    await expect(box.call("migrations.apply", { action: "apply" })).rejects.toThrow(
      ".env cannot be read",
    );
    expect(existsSync(box.log)).toBe(false);
  });

  it("registers the run in the host's Jobs tray and reports its output and end", async () => {
    const box = start();
    await box.call("migrations.apply", { action: "apply" });
    expect(box.effects.find((effect) => effect["kind"] === "job.register")).toMatchObject({
      jobId: "mg1",
      stoppable: true,
    });
    await eventually(() =>
      expect(box.reports.some((report) => report.status === "exited")).toBe(true),
    );
    const output = box.reports.map((report) => report.append ?? "").join("");
    expect(output).toContain("Batch 2 run");
    expect(output).not.toContain("secret-pw");
    expect(box.reports.at(-1)).toMatchObject({ jobId: "mg1", status: "exited", exitCode: 0 });
  });

  it("does not register a job when hostJobs is off", async () => {
    const box = start({ hostJobs: false });
    await box.call("migrations.apply", { action: "apply" });
    expect(box.effects.some((effect) => effect["kind"] === "job.register")).toBe(false);
  });

  it("keeps running past waitSeconds in the background and refuses a second run meanwhile", async () => {
    const slow = fakeSlow();
    const box = start({ waitSeconds: 1 }, KNEX_FILES, slow);
    const first = await box.call("migrations.apply", { action: "apply" }, 3000);
    expect(first["status"]).toBe("running");
    const second = await box.call("migrations.apply", { action: "apply" });
    expect(String(second["text"])).toContain("already running (mg1)");
    box.consumer.stopFromHost("mg1");
    await eventually(() => expect(box.consumer.jobs.get("mg1")?.status === "stopped").toBe(true));
  });

  it("reports a missing tool as a failed job", async () => {
    const { root } = project(KNEX_FILES);
    const box = track(app(root, { path: [] }));
    const result = await box.call("migrations.apply", { action: "apply" });
    expect(result["status"]).toBe("failed");
    expect(String(result["output"])).toContain("knex: command not found");
  });
});

/** A knex whose migrate:latest takes long enough to still be running when the call stops waiting. */
const fakeSlow = () => `#!/bin/sh
case "$1" in
  migrate:list) printf 'Found 1 Pending Migration file/files.\\n20240103_add_idx.js\\n' ;;
  *) sleep 30 ;;
esac
`;
