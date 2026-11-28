import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, commit, project, write } from "./helpers.ts";
import { EVERY_SECRET, leaky, PLANTED } from "./fixtures.ts";

afterEach(cleanup);

const repo = (files: Record<string, string> = { "src/app.ts": leaky() }) =>
  project({ ".gitignore": "ignored/\n", ...files }, [".gitignore"]);
const allowFile = (root: string) => join(root, ".sypi/secrets-allow.json");

describe("/secrets panel", () => {
  it("shows severity, file:line, commit and mask per finding, with counts", async () => {
    const view = app(repo());
    await view.command();
    const [table] = view.tables();
    expect(table?.columns.map((c) => c.label)).toEqual(["Severity", "Where", "Commit", "Value"]);
    expect(table?.rows).toContainEqual([
      "high",
      "src/app.ts:1",
      "-",
      "AWS access key id ****** (20 chars)",
    ]);
    expect(JSON.stringify(view.panel())).toMatch(/"label":"\d+ high"/u);
  });

  it("never publishes any part of a secret, in any state of the panel", async () => {
    const root = repo();
    mkdirSync(join(root, ".sypi"));
    const view = app(root);
    await view.command();
    await view.pick("source", "history");
    await view.type("src");
    await view.type("because it is a test key", "reason");
    await view.press("allow");
    await view.press("open");
    for (const piece of EVERY_SECRET) expect(view.everything()).not.toContain(piece);
    expect(readFileSync(allowFile(root), "utf8")).not.toContain(PLANTED["aws-access-key"]);
  });

  it("opens the picked finding at its line in the editor", async () => {
    const view = app(repo({ "src/app.ts": `\n\nK=${PLANTED["github-token"]}\n` }));
    await view.command();
    await view.press("open");
    expect(view.effects.find((e) => e.kind === "workspace.open")).toMatchObject({
      path: "src/app.ts",
      line: 3,
    });
    expect(view.texts()[0]).toBe("Opened src/app.ts:3 in the editor.");
  });

  it("marks a false positive with its reason: an approved write, then the finding is gone", async () => {
    const root = repo({ "src/app.ts": `K=${PLANTED["github-token"]}\n` });
    mkdirSync(join(root, ".sypi"));
    const view = app(root);
    await view.command();
    await view.type("a documented test token", "reason");
    await view.press("allow");
    const [write1] = view.writes();
    expect(write1).toMatchObject({ kind: "workspace.write", expectedDigest: null });
    const saved = JSON.parse(readFileSync(allowFile(root), "utf8"));
    expect(saved).toMatchObject({
      version: 1,
      allow: [{ rule: "github-token", path: "src/app.ts", reason: "a documented test token" }],
    });
    expect(view.texts()[0]).toContain("Allowlisted src/app.ts");
    expect(view.texts()).toContain("No secrets found.");
    expect(JSON.stringify(view.panel())).toContain("1 allowlisted");
  });

  it("defaultReason is used when none is typed, and a second entry keeps the first", async () => {
    const root = repo({
      "a.ts": `K=${PLANTED["github-token"]}\n`,
      "b.ts": `K=${PLANTED["aws-access-key"]}\n`,
    });
    mkdirSync(join(root, ".sypi"));
    const view = app(root, { defaultReason: "reviewed by security" });
    await view.command();
    await view.press("allow");
    await view.press("allow");
    const saved = JSON.parse(readFileSync(allowFile(root), "utf8")) as {
      allow: { reason: string }[];
    };
    expect(saved.allow).toHaveLength(2);
    expect(saved.allow.map((a) => a.reason)).toEqual([
      "reviewed by security",
      "reviewed by security",
    ]);
  });

  it("allows the picked finding, not the first", async () => {
    const root = repo({
      "a.ts": `K=${PLANTED["github-token"]}\n`,
      "b.ts": `K=${PLANTED["stripe-live-key"]}\n`,
    });
    mkdirSync(join(root, ".sypi"));
    const view = app(root);
    await view.command();
    const pick = view.panel().find((n) => n.kind === "choice" && n.nodeId === "pick");
    const last = pick?.kind === "choice" ? pick.options.at(-1)?.id : undefined;
    await view.pick("pick", String(last));
    await view.press("allow");
    const saved = JSON.parse(readFileSync(allowFile(root), "utf8")) as {
      allow: { path: string }[];
    };
    expect(saved.allow).toHaveLength(1);
    expect(saved.allow[0]?.path).toBe(
      pick?.kind === "choice" && pick.options.at(-1)?.label.includes("b.ts") ? "b.ts" : "a.ts",
    );
  });

  it("tells the person to create .sypi when the host has no such folder", async () => {
    const root = repo({ "a.ts": `K=${PLANTED["github-token"]}\n` });
    const view = app(root, null, { deny: "folder-missing" });
    await view.command();
    await view.press("allow");
    expect(view.texts()[0]).toContain("create the .sypi folder");
    expect(existsSync(allowFile(root))).toBe(false);
  });

  it("refuses to overwrite an allowlist it cannot read", async () => {
    const root = repo({
      "a.ts": `K=${PLANTED["github-token"]}\n`,
      ".sypi/secrets-allow.json": "{oops",
    });
    const view = app(root);
    await view.command();
    expect(view.texts().join(" ")).toContain("is not valid JSON");
    await view.press("allow");
    expect(view.texts()[0]).toContain("Not written");
    expect(readFileSync(allowFile(root), "utf8")).toBe("{oops");
  });

  it("a denied write leaves the finding listed", async () => {
    const root = repo({ "a.ts": `K=${PLANTED["github-token"]}\n` });
    mkdirSync(join(root, ".sypi"));
    const view = app(root, null, { deny: "declined" });
    await view.command();
    await view.press("allow");
    expect(view.texts()[0]).toContain("Not written");
    expect(view.tables()[0]?.rows).toHaveLength(1);
  });

  it("history source adds commits and the Source choice switches it", async () => {
    const root = repo({ "a.ts": "x\n" });
    commit(root, "init");
    write(root, { "old.ts": `K=${PLANTED["aws-access-key"]}\n` });
    const leak = commit(root, "leak");
    write(root, { "old.ts": "gone\n" });
    commit(root, "fix");
    const view = app(root);
    await view.command();
    expect(view.tables()).toHaveLength(0);
    await view.pick("source", "history");
    expect(view.tables()[0]?.rows[0]?.[2]).toBe(leak);
    await view.pick("source", "tree");
    expect(view.tables()).toHaveLength(0);
    await view.command("history");
    expect(view.tables()).toHaveLength(1);
  });

  it("filter, rowsShown and the labels are settings that change the panel", async () => {
    const view = app(repo(), {
      rowsShown: 3,
      allowLabel: "Allow it",
      openLabel: "Go",
      rescanLabel: "Again",
    });
    await view.command();
    expect(view.tables()[0]?.rows).toHaveLength(3);
    expect(view.buttons().map((b) => b.label)).toEqual(["Go", "Allow it", "Again"]);
    await view.type("github");
    expect(view.tables()[0]?.rows).toHaveLength(1);
    await view.type("zzz");
    expect(view.texts()).toContain("Nothing matches the filter.");
    view.nextConfig({ rowsShown: 5 });
    await view.command("");
    expect(view.tables()[0]?.rows).toHaveLength(5);
  });

  it("is off when the setting says so", async () => {
    await expect(app(repo(), { enabled: false }).command()).rejects.toThrow(/turned off/u);
  });
});
