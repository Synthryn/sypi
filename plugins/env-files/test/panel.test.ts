import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, project, read } from "./helpers.ts";

afterEach(cleanup);

const SECRET = "Zq8vN3rT6yU1wE4xK9pL";
const TEMPLATE = "DATABASE_URL=\nAPI_TOKEN=\nPORT=3000\n";
const files = () => ({ ".env.example": TEMPLATE, ".env": `DATABASE_URL=${SECRET}\n` });

describe("the /env panel", () => {
  it("draws a table per file with the findings and a badge per kind", async () => {
    const view = app(project(files()));
    await view.command();
    const [table] = view.tables();
    expect(table?.columns.map((column) => column.label)).toEqual(["Key", "Finding", "Line"]);
    expect(table?.rows).toEqual([
      ["API_TOKEN", "missing", "-"],
      ["PORT", "missing", "-"],
    ]);
    expect(JSON.stringify(view.panel())).toContain("2 missing");
  });

  it("shows every key under All keys and narrows with the filter", async () => {
    const view = app(project(files()));
    await view.command();
    await view.pick("view", "all");
    expect(view.tables()[0]?.rows).toContainEqual(["DATABASE_URL", "ok", "1"]);
    await view.type("port");
    expect(view.tables()[0]?.rows.map((row) => row[0])).toEqual(["PORT"]);
    await view.type("zzz");
    expect(view.texts()).toContain("Nothing matches the filter.");
  });

  it("`/env <text>` is a filter too", async () => {
    const view = app(project({ ...files(), "web/.env": "A=1\n", "web/.env.example": "A=\nB=\n" }));
    await view.command("web");
    expect(view.tables()).toHaveLength(1);
    expect(view.tables()[0]?.rows).toEqual([["B", "missing", "-"]]);
  });

  it("says so when there are no env files", async () => {
    const view = app(project({ "readme.md": "hi" }));
    await view.command();
    expect(view.texts()[0]).toMatch(/No \.env files found/u);
  });

  it("refuses when turned off", async () => {
    const view = app(project(files()), { enabled: false });
    await expect(view.command()).rejects.toThrow(/turned off/u);
    await expect(view.check()).rejects.toThrow(/turned off/u);
  });
});

describe("masking in the panel", () => {
  const dir = () =>
    project({ ".env": `SESSION_SECRET=${SECRET}\nSESSION_SECRET=${SECRET}\n` }, [".env"]);

  it("shows no value column by default and never the value", async () => {
    const view = app(dir());
    await view.command();
    expect(view.tables()[0]?.columns).toHaveLength(3);
    expect(view.everything()).not.toContain(SECRET);
  });

  it("shows the length, or the edges of a long value, when asked", async () => {
    const length = app(dir(), { reveal: "length" });
    await length.command();
    expect(length.tables()[0]?.columns.map((column) => column.label)).toContain("Value");
    const named = length.tables()[0]?.rows.filter((row) => row[0] !== "-");
    expect(named).toHaveLength(2);
    expect(named?.every((row) => row[3] === "20 chars")).toBe(true);
    const edges = app(dir(), { reveal: "edges" });
    await edges.command();
    expect(edges.tables()[0]?.rows.filter((row) => row[0] !== "-")[0]?.[3]).toBe("Z…L (20 chars)");
    expect(edges.everything()).not.toContain(SECRET);
  });
});

describe("sync", () => {
  it("adds the missing keys with empty values and never the template's values", async () => {
    const root = project({
      ".env.example": "DATABASE_URL=postgres://user:pw@host/db\nAPI_TOKEN=abc\nPORT=3000\n",
      ".env": `DATABASE_URL=${SECRET}`,
    });
    const view = app(root);
    await view.command();
    const button = view.buttons().find((node) => node.nodeId === "sync:.env");
    expect(button?.label).toBe("Add missing keys (2) · .env");
    await view.press("sync:.env");
    expect(read(root, ".env")).toBe(`DATABASE_URL=${SECRET}\nAPI_TOKEN=\nPORT=\n`);
    expect(view.writes()).toHaveLength(1);
    expect(view.writes()[0]?.["expectedDigest"]).toMatch(/^[0-9a-f]{64}$/u);
    expect(view.texts()[0]).toBe("Added 2 keys with empty values to 1 file.");
    expect(view.buttons().some((node) => node.nodeId.startsWith("sync:"))).toBe(false);
    expect(view.everything()).not.toContain(SECRET);
  });

  it("keeps a file's line endings", async () => {
    const root = project({ ".env.example": "A=\nB=\n", ".env": "A=1\r\n" });
    const view = app(root);
    await view.command("sync .env");
    expect(read(root, ".env")).toBe("A=1\r\nB=\r\n");
  });

  it("creates the file a lone template describes, and createMissingFile can forbid it", async () => {
    const root = project({ "svc/.env.example": "A=1\nB=2\n" });
    const view = app(root);
    await view.command();
    expect(view.buttons().map((node) => node.nodeId)).toContain("sync:svc/.env");
    await view.press("sync:svc/.env");
    expect(read(root, "svc/.env")).toBe("A=\nB=\n");
    expect(view.writes()[0]?.["expectedDigest"]).toBeNull();

    const other = project({ "svc/.env.example": "A=1\n" });
    const off = app(other, { createMissingFile: false });
    await off.command();
    expect(off.buttons().some((node) => node.nodeId.startsWith("sync:"))).toBe(false);
    await off.command("sync svc/.env");
    expect(off.texts()[0]).toMatch(/createMissingFile is off/u);
    expect(off.writes()).toHaveLength(0);
  });

  it("writes nothing when the person refuses the diff", async () => {
    const root = project(files());
    const view = app(root, null, { deny: "denied" });
    await view.command();
    await view.press("sync:.env");
    expect(read(root, ".env")).toBe(`DATABASE_URL=${SECRET}\n`);
    expect(view.texts()[0]).toMatch(/\.env was not written \(workspace\.write: denied/u);
  });

  it("Add to every file writes each file and reports them", async () => {
    const root = project({
      "a/.env.example": "K=\n",
      "a/.env": "",
      "b/.env.example": "K=\nL=\n",
      "b/.env": "K=1\n",
    });
    const view = app(root);
    await view.command();
    await view.press("syncall");
    expect(read(root, "a/.env")).toBe("K=\n");
    expect(read(root, "b/.env")).toBe("K=1\nL=\n");
    expect(view.texts()[0]).toBe("Added 2 keys with empty values to 2 files.");
  });

  it("`/env sync` names unknown files and says when nothing is missing", async () => {
    const view = app(project({ ".env.example": "A=\n", ".env": "A=1\n" }));
    await view.command("sync nope");
    expect(view.texts()[0]).toMatch(/No env file nope\. Files: \.env, \.env\.example/u);
    await view.command("sync");
    expect(view.texts()[0]).toMatch(/Nothing to add/u);
    expect(view.writes()).toHaveLength(0);
  });

  it("does not offer a write for a template", async () => {
    const view = app(project({ ".env.example": "A=\n", ".env.sample": "A=\nB=\n" }));
    await view.command();
    expect(view.buttons().filter((node) => node.nodeId.startsWith("sync:"))).toHaveLength(1);
  });
});

const setup = () => project({ ".env.example": "A=\nB=\nC=\nD=\n", ".env": "Z=1\n" });
const labels = (view: ReturnType<typeof app>) => view.buttons().map((node) => node.label);

describe("settings change the panel", () => {
  it("labels, row and file limits", async () => {
    const view = app(setup(), {
      syncLabel: "Fill in",
      rescanLabel: "Again",
      openLabel: "Edit",
      rowsShown: 3,
    });
    await view.command();
    expect(labels(view)).toEqual(["Fill in (4) · .env", "Edit .env", "Edit .env.example", "Again"]);
    expect(view.tables()[1]?.rows ?? view.tables()[0]?.rows).toHaveLength(3);
    expect(view.texts().some((text) => /2 more: narrow the filter/u.test(text))).toBe(true);
  });

  it("filesShown caps the groups", async () => {
    const root = project({ "a/.env": "A=1\n", "b/.env": "A=1\n", "c/.env": "A=1\n" });
    const view = app(root, { filesShown: 1, view: "all" });
    await view.command();
    expect(view.tables()).toHaveLength(1);
    expect(view.texts().some((text) => text.startsWith("2 more files"))).toBe(true);
  });

  it("a changed setting shows at once, without waiting for the scan to expire", async () => {
    const view = app(setup(), { scanSeconds: 600 });
    await view.command();
    expect(view.tables()[0]?.rows.length).toBeGreaterThan(0);
    view.nextConfig({ scanSeconds: 600, checkMissing: false, checkExtra: false });
    await view.press("refresh");
    expect(view.tables()).toHaveLength(0);
  });
});
