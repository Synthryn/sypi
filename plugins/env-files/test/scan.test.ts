import { afterEach, describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";
import { Scanner } from "../src/scanner.ts";
import { cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const TEMPLATE = "# app\nDATABASE_URL=\nAPI_TOKEN=\nPORT=3000\nDEBUG=false\n";
const kinds = (scan: ReturnType<Scanner["scan"]>, path: string) =>
  scan.files
    .find((file) => file.path === path)
    ?.issues.map((issue) => `${issue.kind}:${issue.key || "-"}:${issue.line}`)
    .toSorted();

describe("scanning a workspace", () => {
  it("compares an env file with its template and reports every kind of finding", () => {
    const root = project({
      ".env.example": TEMPLATE,
      ".env": "DATABASE_URL=postgres://localhost/app\nPORT=4000\nPORT=\nEXTRA=1\nBROKEN\n",
    });
    const scan = new Scanner(root).scan(DEFAULTS);
    expect(kinds(scan, ".env")).toEqual([
      "duplicate:PORT:3",
      "empty:PORT:2",
      "extra:EXTRA:4",
      "malformed:-:5",
      "missing:API_TOKEN:0",
      "missing:DEBUG:0",
    ]);
    expect(kinds(scan, ".env.example")).toEqual([]);
    expect(scan.files.find((file) => file.path === ".env")?.missing).toEqual([
      "API_TOKEN",
      "DEBUG",
    ]);
  });

  it("prefers a template named for the file over the generic one", () => {
    const root = project({
      ".env.example": "A=\n",
      ".env.production.example": "A=\nPROD_ONLY=\n",
      ".env.production": "A=1\n",
      ".env.local": "A=1\n",
    });
    const scan = new Scanner(root).scan(DEFAULTS);
    expect(kinds(scan, ".env.production")).toEqual(["missing:PROD_ONLY:0"]);
    expect(scan.files.find((file) => file.path === ".env.local")?.templatePath).toBe(
      ".env.example",
    );
  });

  it("finds files in nested folders and skips ignored ones, git-ignored files included", () => {
    const root = project({
      "apps/web/.env.sample": "A=\n",
      "apps/web/.env": "A=1\n",
      "node_modules/pkg/.env": "A=1\n",
      ".gitignore": ".env\n",
    });
    expect(new Scanner(root).scan(DEFAULTS).files.map((file) => file.path)).toEqual([
      "apps/web/.env",
      "apps/web/.env.sample",
    ]);
  });

  it("lists the file a lone template would create", () => {
    const root = project({ "svc/.env.example": "A=\nB=\n" });
    const file = new Scanner(root).scan(DEFAULTS).files.find((item) => !item.exists);
    expect(file).toMatchObject({ path: "svc/.env", exists: false, missing: ["A", "B"] });
  });

  it("flags secrets only in tracked files, and a tracked env file", () => {
    const token = ["ghp_", "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6"].join("");
    const root = project(
      {
        ".env.example": "API_TOKEN=\n",
        ".env": `API_TOKEN=${token}\n`,
        "other/.env": `API_TOKEN=${token}\n`,
      },
      [".env"],
    );
    const scan = new Scanner(root).scan(DEFAULTS);
    expect(kinds(scan, ".env")).toEqual(["secret:API_TOKEN:1", "tracked:-:0"]);
    expect(kinds(scan, "other/.env")).toEqual([]);
    const loose = new Scanner(root).scan({ ...DEFAULTS, secretsInUntracked: true });
    expect(kinds(loose, "other/.env")).toEqual(["secret:API_TOKEN:1"]);
  });

  it("flags a secret committed in the template itself", () => {
    const root = project(
      { ".env.example": ["STRIPE_KEY=sk_live_", "a1B2c3D4e5F6g7H8", "\n"].join("") },
      [".env.example"],
    );
    expect(kinds(new Scanner(root).scan(DEFAULTS), ".env.example")).toEqual([
      "secret:STRIPE_KEY:1",
    ]);
  });

  it("notes when there is no git repository", () => {
    expect(new Scanner(project({ ".env": "A=1\n" })).scan(DEFAULTS).git).toBe(false);
  });

  it("keeps values out of the result entirely, whatever reveal says", () => {
    const secret = "Zq8!vN3#rT6$yU1@wE4%";
    const root = project({ ".env": `SESSION_SECRET=${secret}\nA=${secret}\nA=${secret}\n` }, [
      ".env",
    ]);
    for (const reveal of ["none", "length", "edges"] as const) {
      const scan = new Scanner(root).scan({ ...DEFAULTS, reveal });
      expect(JSON.stringify(scan)).not.toContain(secret);
    }
  });
});

const roots = () =>
  project({
    ".env.example": "A=\nB=\n",
    ".env": "A=\nZ=1\nZ=2\nbad line\n",
  });

describe("settings change what is reported", () => {
  const found = (config: object) => kinds(new Scanner(roots()).scan(configuration(config)), ".env");

  it("each check can be turned off", () => {
    expect(found({})).toHaveLength(5);
    expect(found({ checkMissing: false })).toHaveLength(4);
    expect(found({ checkExtra: false })).toHaveLength(4);
    expect(found({ checkEmpty: false })).toHaveLength(4);
    expect(found({ checkDuplicates: false })).toHaveLength(4);
    expect(found({ checkMalformed: false })).toHaveLength(4);
  });

  it("ignoreKeys hides a key from every check", () => {
    expect(found({ ignoreKeys: ["Z", "B"] })).toEqual(["empty:A:1", "malformed:-:4"]);
  });

  it("templateSuffixes decides what a template is", () => {
    const base = project({ ".env.example": "A=\n", ".env.dist": "A=\nB=\n", ".env": "A=1\n" });
    expect(kinds(new Scanner(base).scan(DEFAULTS), ".env")).toEqual([]);
    const dist = configuration({ templateSuffixes: ["dist"] });
    expect(kinds(new Scanner(base).scan(dist), ".env")).toEqual(["missing:B:0"]);
  });

  it("ignore and maxDepth bound the walk", () => {
    const deep = project({ "a/b/c/.env": "A=1\n", "skipme/.env": "A=1\n" });
    const paths = (config: object) =>
      new Scanner(deep).scan(configuration(config)).files.map((file) => file.path);
    expect(paths({})).toEqual(["a/b/c/.env", "skipme/.env"]);
    expect(paths({ ignore: ["skipme"] })).toEqual(["a/b/c/.env"]);
    expect(paths({ maxDepth: 1 })).toEqual(["skipme/.env"]);
  });

  it("reuses a scan for scanSeconds and scans again when forced", () => {
    const dir = project({ ".env": "A=1\n" });
    let now = 0;
    const scanner = new Scanner(dir, () => now);
    const config = configuration({ scanSeconds: 10 });
    const first = scanner.scan(config);
    now = 5000;
    expect(scanner.scan(config)).toBe(first);
    expect(scanner.scan(config, true)).not.toBe(first);
    now = 20000;
    expect(scanner.scan(config)).not.toBe(first);
  });
});
