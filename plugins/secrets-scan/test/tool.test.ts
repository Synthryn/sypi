import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { app, cleanup, commit, project, write } from "./helpers.ts";
import { EVERY_SECRET, leaky, PLANTED } from "./fixtures.ts";

afterEach(cleanup);

const repo = (files: Record<string, string> = { "src/app.ts": leaky() }) =>
  project({ ".gitignore": "ignored/\n", ...files }, [".gitignore"]);

describe("secrets.scan", () => {
  it("lists severity, rule, file, line and a mask for every planted secret", async () => {
    const out = await app(repo()).scan();
    expect(out.columns).toEqual(["severity", "rule", "file", "line", "commit", "value"]);
    expect(out.count).toBe(8);
    expect(out.rows[0]?.[0]).toBe("high");
    expect(out.rows).toContainEqual([
      "high",
      "aws-access-key",
      "src/app.ts",
      "1",
      "-",
      "AWS access key id ****** (20 chars)",
    ]);
  });

  it("never returns any part of a secret, whatever the settings", async () => {
    for (const config of [
      null,
      { showLength: false },
      { minSeverity: "high" },
      { toolRows: 100 },
    ]) {
      const view = app(repo(), config);
      const out = JSON.stringify([
        await view.scan(),
        await view.scan({ source: "history" }),
        await view.scan({ severity: "low", file: "app" }),
      ]);
      for (const piece of EVERY_SECRET) expect(out).not.toContain(piece);
    }
  });

  it("respects .gitignore and skips lock files, but reads untracked files", async () => {
    const root = repo({
      "ignored/leak.ts": leaky(),
      "pnpm-lock.yaml": leaky(),
      "src/new.ts": `K=${PLANTED["github-token"]}`,
    });
    const files = new Set((await app(root).scan({ limit: 100 })).rows.map((row) => row[2]));
    expect(files).toEqual(new Set(["src/new.ts"]));
  });

  it("works outside git, skipping the ignore folders", async () => {
    const root = project({ "src/a.ts": leaky(), "node_modules/x/b.ts": leaky() });
    const files = new Set((await app(root).scan({ limit: 100 })).rows.map((row) => row[2]));
    expect(files).toEqual(new Set(["src/a.ts"]));
    expect((await app(root).scan({ source: "history" })).summary).toMatch(/not a git repository/u);
  });

  it("history finds a secret that was removed, with its commit, and historyCommits bounds it", async () => {
    const root = repo({ "src/app.ts": "const a = 1;\n" });
    commit(root, "init");
    write(root, { "src/old.ts": `K=${PLANTED["aws-access-key"]}\n` });
    const leak = commit(root, "add key");
    write(root, { "src/old.ts": "K=process.env.K\n" });
    commit(root, "remove key");
    const view = app(root);
    expect((await view.scan()).count).toBe(0);
    const past = await view.scan({ source: "history" });
    expect(past.rows).toEqual([
      ["high", "aws-access-key", "src/old.ts", "1", leak, "AWS access key id ****** (20 chars)"],
    ]);
    const short = app(root, { historyCommits: 1 });
    expect((await short.scan({ source: "history" })).count).toBe(0);
  });

  it("the tree's finding beats the same secret in history", async () => {
    const root = repo({ "src/app.ts": `K=${PLANTED["aws-access-key"]}\n` });
    commit(root, "add key");
    const out = await app(root).scan({ source: "history" });
    expect(out.rows.map((row) => row[4])).toEqual(["-"]);
  });

  it("filters by file and severity, and limit and toolRows cap the rows", async () => {
    const view = app(repo({ "a.ts": leaky(), "b.ts": `K=${PLANTED["stripe-live-key"]}` }));
    expect((await view.scan({ file: "b.ts" })).count).toBe(1);
    expect((await view.scan({ severity: "high", limit: 3 })).rows).toHaveLength(3);
    expect((await view.scan({ severity: "high", limit: 3 })).truncated).toBe(true);
    expect((await app(repo(), { toolRows: 5 }).scan({ limit: 100 })).rows).toHaveLength(5);
  });

  it("hides what the allowlist names and counts it", async () => {
    const root = repo();
    mkdirSync(join(root, ".sypi"));
    const first = await app(root).scan({ limit: 100 });
    expect(first.count).toBe(8);
    const view = app(root);
    await view.command();
    await view.press("allow");
    const next = await app(root).scan({ limit: 100 });
    expect(next.count).toBe(7);
    expect(next.summary).toContain("1 allowlisted");
  });

  it("is read-only and refuses input it does not know", async () => {
    const view = app(repo());
    await view.scan();
    expect(view.effects).toHaveLength(0);
    await expect(view.scan({ source: "all" })).rejects.toThrow(/source must be/u);
    await expect(view.scan({ severity: "x" })).rejects.toThrow(/severity must be/u);
    await expect(view.scan({ file: 3 })).rejects.toThrow(/file must be text/u);
    await expect(view.scan({ other: 1 })).rejects.toThrow(/Invalid input/u);
    await expect(view.scan({ limit: 0 })).rejects.toThrow(/limit/u);
  });

  it("is off when the setting says so", async () => {
    await expect(app(repo(), { enabled: false }).scan()).rejects.toThrow(/turned off/u);
  });
});

describe("configuration", () => {
  it("accepts a valid object and refuses unknown or out-of-range settings", () => {
    expect(configuration({ source: "history", rowsShown: 5 }).rowsShown).toBe(5);
    expect(() => configuration({ nope: 1 })).toThrow(/unknown nope/u);
    expect(() => configuration({ source: "all" })).toThrow(/source must be one of/u);
    expect(() => configuration({ rowsShown: 1.5 })).toThrow(/whole number/u);
    expect(() => configuration({ allowLabel: "" })).toThrow(/allowLabel/u);
    expect(() => configuration([])).toThrow(/expected an object/u);
  });
});
