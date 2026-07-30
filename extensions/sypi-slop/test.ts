/**
 * sypi-slop tests.
 *
 * Covers the ticket's matrix: the pure scanner (table-driven over the seeded
 * rules + bisect + artifact skipping), frontend gating, seeding + layered load
 * idempotence, the rule-validation union, the tool surface, the board fallback,
 * and a CLI smoke over the real git enumeration.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SelectListTheme } from "@synthryn/sypi-tui";
import { writeProfile } from "../../core/profile.ts";
import { createHarness } from "../../test/harness.ts";
import type { ToolResultLike } from "../../test/harness.ts";
import type { BoardItem, SlopBoardResult } from "./board.ts";
import { createSlopBoard, renderSlopDetail, SLOP_BOARD_HINT, SLOP_DETAIL_HINT } from "./board.ts";
import { detectRepoFrontend, frontendGateOpen, isFrontendFile } from "./frontend.ts";
import type { Rule } from "./rules.ts";
import {
  bundledRulesDir,
  loadRules,
  loadRulesFromDirs,
  userRulesDir,
  validateRule,
} from "./rules.ts";
import {
  buildLineStarts,
  compileRuleRegex,
  offsetToLineCol,
  scan,
  scanFile,
  shouldSkipPath,
} from "./scan.ts";
import type { Fg, ScanReport, SlopDeps } from "./index.ts";
import sypiSlop, {
  buildFixTask,
  buildSlop,
  renderReportText,
  renderSlopCard,
  runScan,
} from "./index.ts";
import { visibleWidth } from "../../core/width.ts";

/** The canonical seeded ruleset (bundled scope only). */
const BUNDLED = loadRulesFromDirs([bundledRulesDir()]).rules;
const ruleById = (id: string): Rule => {
  const rule = BUNDLED.find((candidate) => candidate.id === id);
  if (rule === undefined) throw new Error(`test: no bundled rule ${id}`);
  return rule;
};

/** Regexes whose corpus `example` is known not to match the corpus regex (a
 * documented byte-faithful corpus bug — preserved, not fixed). */
const EXAMPLE_MISMATCH_EXCEPTIONS = new Set(["placeholder-code-comments"]);

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `sypi-slop-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

/** Deps that scan a fixed in-memory file table (no fs, no git). `dirs` marks
 * which paths `isDirectory` reports true for (directory expansion tests);
 * `listDir` filters the same table by path prefix. */
function memDeps(files: Record<string, string>, dirs: readonly string[] = []): SlopDeps {
  const dirSet = new Set(dirs);
  return {
    listFiles: (): Promise<string[]> => Promise.resolve(Object.keys(files)),
    listDir: (_cwd, dir): Promise<string[]> => {
      const prefix = dir.endsWith(sep) ? dir : dir + sep;
      return Promise.resolve(Object.keys(files).filter((f) => f.startsWith(prefix)));
    },
    readFile: (path): string | undefined => files[path],
    isDirectory: (path): boolean => dirSet.has(path),
  };
}

describe("seeded ruleset", () => {
  it("ships the 59 consolidated tropes plus authored backend + commit rules", () => {
    // 59 tropes + 5 backend-smells + 5 commit-tells = 69 unique ids.
    expect(BUNDLED.length).toBe(69);
    const ids = new Set(BUNDLED.map((rule) => rule.id));
    expect(ids.size).toBe(BUNDLED.length);
    expect(ids.has("indigo-violet-gradient")).toBe(true);
    expect(ids.has("comment-restates-code")).toBe(true);
    expect(ids.has("commit-narration-preamble")).toBe(true);
  });

  it("tags exactly the ~30 CSS/frontend tropes scope:frontend, the rest any", () => {
    const frontend = BUNDLED.filter((rule) => rule.scope === "frontend");
    expect(frontend.length).toBe(30);
    // authored rules are backend/commit → never frontend
    expect(BUNDLED.filter((r) => r.id.startsWith("commit-")).every((r) => r.scope === "any")).toBe(
      true,
    );
  });

  it("agent rules carry no regex; regex/heuristic engines are consistent", () => {
    for (const rule of BUNDLED.filter((entry) => entry.engine === "agent")) {
      expect("regex" in rule, rule.id).toBe(false);
    }
    for (const rule of BUNDLED.filter((entry) => entry.engine === "regex")) {
      expect(typeof rule.regex, rule.id).toBe("string");
    }
  });
});

describe("scanner — regex tropes match their examples", () => {
  const regexRules = BUNDLED.filter(
    (rule) => rule.engine === "regex" && !EXAMPLE_MISMATCH_EXCEPTIONS.has(rule.id),
  );
  it.each(regexRules.map((rule) => [rule.id, rule] as const))(
    "%s flags its own example",
    (_id, rule) => {
      const hits = scan(rule.example, [rule]);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]?.ruleId).toBe(rule.id);
    },
  );

  it("the documented corpus-bug example still loads (regex just doesn't self-match)", () => {
    const rule = ruleById("placeholder-code-comments");
    // a fixture that DOES match the byte-faithful regex
    expect(scan("// implement here", [rule]).length).toBeGreaterThan(0);
  });

  it("does not flag obvious false positives", () => {
    expect(scan("the quick brown fox jumps", [ruleById("lorem-ipsum")]).length).toBe(0);
    expect(scan("color: #123456;", [ruleById("pure-black-on-white")]).length).toBe(0);
    expect(scan("A single em-dash — here.", [ruleById("em-dash-overuse")]).length).toBe(0);
  });
});

describe("scanner — heuristic density gates", () => {
  it("em-dash-overuse fires only on dense usage", () => {
    const rule = ruleById("em-dash-overuse");
    expect(scan("one — two — three — four", [rule]).length).toBeGreaterThan(0);
    const sparse = `a — b${" x".repeat(4000)}`;
    expect(scan(sparse, [rule]).length).toBe(0);
  });

  it("bold-everything fires on emphasis spam", () => {
    const rule = ruleById("bold-everything");
    expect(scan("**a** and **b** and **c** here", [rule]).length).toBeGreaterThan(0);
    expect(scan("just **one** bold phrase", [rule]).length).toBe(0);
  });
});

describe("scanner — bisect offset→line", () => {
  it("maps offsets to 1-based line/col across newlines", () => {
    const text = "line one\nline two\nthird line";
    const starts = buildLineStarts(text);
    expect(offsetToLineCol(starts, 0)).toEqual({ line: 1, col: 1 });
    expect(offsetToLineCol(starts, 9)).toEqual({ line: 2, col: 1 });
    expect(offsetToLineCol(starts, 18)).toEqual({ line: 3, col: 1 });
    expect(offsetToLineCol(starts, 20)).toEqual({ line: 3, col: 3 });
  });

  it("handles CRLF and a trailing newline", () => {
    const crlf = "aaa\r\nlorem ipsum here";
    const hits = scan(crlf, [ruleById("lorem-ipsum")]);
    expect(hits[0]?.line).toBe(2);
    const trailing = "lorem ipsum\n";
    expect(scan(trailing, [ruleById("lorem-ipsum")])[0]?.line).toBe(1);
  });

  it("reports the correct line for a match on a later line", () => {
    const text = "clean\nclean\nlorem ipsum dolor";
    expect(scan(text, [ruleById("lorem-ipsum")])[0]?.line).toBe(3);
  });
});

describe("scanner — artifact skipping", () => {
  it("skips node_modules / dist / build / *.min.*", () => {
    expect(shouldSkipPath("node_modules/x.js")).toBe(true);
    expect(shouldSkipPath("a.min.css")).toBe(true);
    expect(shouldSkipPath("dist/bundle.js")).toBe(true);
    expect(shouldSkipPath("build/out.js")).toBe(true);
    expect(shouldSkipPath("src/app.ts")).toBe(false);
  });

  it("scans only code + docs — data, images, and extensionless files are skipped", () => {
    // In scope: source + prose.
    for (const p of ["src/app.ts", "ui.tsx", "main.py", "lib.go", "styles.scss", "README.md"]) {
      expect(shouldSkipPath(p)).toBe(false);
    }
    // Out of scope: all JSON (incl. package.json), images, binaries, extensionless.
    for (const p of [
      "package.json",
      "src/data.json",
      "assets/logo.png",
      "photo.JPEG",
      "app.wasm",
      "Makefile",
      "LICENSE",
    ]) {
      expect(shouldSkipPath(p)).toBe(true);
    }
  });

  it("scanFile returns nothing for an artifact path", () => {
    const rule = ruleById("lorem-ipsum");
    expect(scanFile("dist/x.js", "lorem ipsum", [rule]).length).toBe(0);
    expect(scanFile("src/x.ts", "lorem ipsum", [rule]).length).toBeGreaterThan(0);
  });
});

describe("frontend gating", () => {
  it("classifies frontend files by extension", () => {
    expect(isFrontendFile("styles.css")).toBe(true);
    expect(isFrontendFile("App.tsx")).toBe(true);
    expect(isFrontendFile("server.ts")).toBe(false);
  });

  it("detects a frontend repo from package.json / tailwind / index.html", () => {
    const react = tempDir("react");
    writeFileSync(join(react, "package.json"), JSON.stringify({ dependencies: { react: "18" } }));
    expect(detectRepoFrontend(react)).toBe(true);

    const backend = tempDir("backend");
    writeFileSync(join(backend, "package.json"), JSON.stringify({ dependencies: { mysql2: "3" } }));
    expect(detectRepoFrontend(backend)).toBe(false);
  });

  it("frontendGateOpen: file OR repo signal opens the gate", () => {
    expect(frontendGateOpen("server.ts", false)).toBe(false);
    expect(frontendGateOpen("server.ts", true)).toBe(true);
    expect(frontendGateOpen("styles.css", false)).toBe(true);
  });

  it("a frontend trope is inert on a backend .ts repo, an any trope still fires", async () => {
    const cwd = tempDir("be");
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ dependencies: { mysql2: "3" } }));
    const source = 'const cls = "bg-gradient-to-r from-indigo-500 to-purple-500";\n// lorem ipsum';
    const deps = memDeps({ [join(cwd, "app.ts")]: source });
    const report = await runScan(deps, cwd, { op: "scan" });
    const flaggedIds = new Set(report.flagged.map((item) => item.ruleId));
    expect(flaggedIds.has("indigo-violet-gradient")).toBe(false); // frontend, gated out
    expect(flaggedIds.has("lorem-ipsum")).toBe(true); // any, always fires
  });

  it("the same frontend trope fires on a .css file and on a react repo", async () => {
    const cssCwd = tempDir("css");
    const cssDeps = memDeps({
      [join(cssCwd, "styles.css")]: ".x{ background:linear-gradient(#6366f1,#a855f7); }",
    });
    const cssReport = await runScan(cssDeps, cssCwd, { op: "scan" });
    expect(cssReport.flagged.some((i) => i.ruleId === "indigo-violet-gradient")).toBe(true);

    const reactCwd = tempDir("rx");
    writeFileSync(
      join(reactCwd, "package.json"),
      JSON.stringify({ dependencies: { react: "18" } }),
    );
    const reactDeps = memDeps({
      [join(reactCwd, "ui.ts")]: 'const c = "from-indigo-500 to-purple-500";',
    });
    const reactReport = await runScan(reactDeps, reactCwd, { op: "scan" });
    expect(reactReport.flagged.some((i) => i.ruleId === "indigo-violet-gradient")).toBe(true);
  });
});

describe("rule validation (discriminated union)", () => {
  const base = {
    id: "x",
    name: "X",
    category: "code",
    scope: "any",
    detect: "d",
    example: "e",
    fix: "f",
    source: "s",
  };

  it("accepts a well-formed regex / heuristic / agent rule", () => {
    expect(validateRule({ ...base, engine: "regex", regex: "a" })).toBeDefined();
    expect(validateRule({ ...base, engine: "heuristic", regex: "a" })).toBeDefined();
    expect(validateRule({ ...base, engine: "agent" })).toBeDefined();
  });

  it("rejects an agent rule that carries a regex", () => {
    expect(validateRule({ ...base, engine: "agent", regex: "a" })).toBeUndefined();
  });

  it("rejects a regex rule with no regex", () => {
    expect(validateRule({ ...base, engine: "regex" })).toBeUndefined();
  });

  it("rejects an unknown scope / engine", () => {
    expect(
      validateRule({ ...base, engine: "regex", regex: "a", scope: "backend" }),
    ).toBeUndefined();
    expect(validateRule({ ...base, engine: "magic", regex: "a" })).toBeUndefined();
  });
});

describe("seeding + layered load", () => {
  it("seeds bundled files into the user dir on first session_start, idempotently", async () => {
    const h = createHarness();
    await h.load(sypiSlop);
    await h.emit("session_start", {});
    const userDir = userRulesDir();
    expect(existsSync(join(userDir, "tropes.json"))).toBe(true);

    // hand-edit a seeded file, run again → NOT clobbered
    const edited = join(userDir, "commit-tells.json");
    writeFileSync(edited, "[]");
    await h.emit("session_start", {});
    expect(readFileSync(edited, "utf8")).toBe("[]");
  });

  it("a user file overrides a bundled id; enabled:false disables a rule", async () => {
    const h = createHarness();
    await h.load(sypiSlop);
    await h.emit("session_start", {});
    const userDir = userRulesDir();

    // override lorem-ipsum with enabled:false in the user scope
    const disabled: Rule = { ...ruleById("lorem-ipsum"), enabled: false };
    writeFileSync(join(userDir, "zz-override.json"), JSON.stringify([disabled]));

    const cwd = tempDir("ov");
    const deps = memDeps({ [join(cwd, "a.ts")]: "lorem ipsum dolor" });
    const report = await runScan(deps, cwd, { op: "scan" });
    expect(report.flagged.some((i) => i.ruleId === "lorem-ipsum")).toBe(false);
  });

  it("loads project slop rules only for trusted projects", async () => {
    const h = createHarness();
    await h.load(sypiSlop);
    await h.emit("session_start", {});

    const cwd = tempDir("proj");
    const projectDir = join(cwd, ".sypi", "slop");
    mkdirSync(projectDir, { recursive: true });
    const renamed: Rule = { ...ruleById("lorem-ipsum"), name: "PROJECT-WINS" };
    writeFileSync(join(projectDir, "over.json"), JSON.stringify([renamed]));

    const untrusted = loadRules(cwd, false);
    expect(untrusted.rules.find((r) => r.id === "lorem-ipsum")?.name).not.toBe("PROJECT-WINS");

    const trusted = loadRules(cwd, true);
    expect(trusted.rules.find((r) => r.id === "lorem-ipsum")?.name).toBe("PROJECT-WINS");
  });

  it("a malformed file is a diagnostic, not fatal; valid rules still load", () => {
    const dir = tempDir("bad");
    writeFileSync(join(dir, "broken.json"), "{ not json");
    writeFileSync(join(dir, "notarray.json"), '{"id":"x"}');
    writeFileSync(join(dir, "good.json"), JSON.stringify([{ ...validRuleLiteral() }]));
    const loaded = loadRulesFromDirs([dir]);
    expect(loaded.diagnostics.length).toBeGreaterThanOrEqual(2);
    expect(loaded.rules.some((r) => r.id === "ok-rule")).toBe(true);
  });
});

function validRuleLiteral(): Rule {
  return {
    id: "ok-rule",
    name: "ok",
    category: "code",
    engine: "regex",
    scope: "any",
    detect: "d",
    regex: "foo",
    example: "foo",
    fix: "f",
    source: "s",
  };
}

describe("tool surface", () => {
  it("registers exactly one tool (slop) and one command (/slop)", async () => {
    const h = createHarness();
    await h.load(sypiSlop);
    expect([...h.tools.keys()]).toEqual(["slop"]);
    expect([...h.commands.keys()]).toEqual(["slop"]);
  });

  it("op:scan returns BOTH flagged items and the rules with fix guidance", async () => {
    const h = createHarness();
    const cwd = h.cwd;
    const deps = memDeps({
      [join(cwd, "x.ts")]: "lorem ipsum dolor\nlet i=0; // increment i",
    });
    await h.load(buildSlop(deps));
    const result = await h.callTool("slop", { op: "scan" });
    const details = result.details as ScanReport & { op: string };
    expect(details.op).toBe("scan");
    expect(Array.isArray(details.flagged)).toBe(true);
    expect(Array.isArray(details.rules)).toBe(true);
    expect(details.flagged.some((i) => i.ruleId === "lorem-ipsum")).toBe(true);
    expect(details.rules.some((r) => r.id === "lorem-ipsum" && r.fix !== "")).toBe(true);
    // flagged items carry file:line + ruleId
    const first = details.flagged[0];
    expect(first).toBeDefined();
    expect(typeof first?.file).toBe("string");
    expect(typeof first?.line).toBe("number");
  });

  it("includes applicable agent-judgment rules as guidance (no regex, from detect/fix)", async () => {
    const h = createHarness();
    const deps = memDeps({ [join(h.cwd, "x.ts")]: "clean file" });
    await h.load(buildSlop(deps));
    const result = await h.callTool("slop", { op: "scan" });
    const details = result.details as ScanReport;
    expect(details.agentGuidance.length).toBeGreaterThan(0);
    // needless-abstraction is an authored any-scope agent rule
    expect(details.agentGuidance.some((r) => r.id === "needless-abstraction")).toBe(true);
    for (const guidance of details.agentGuidance) {
      expect(guidance.detect.length).toBeGreaterThan(0);
      expect(guidance.fix.length).toBeGreaterThan(0);
    }
  });

  it("scanning does not write, mutate, or delete any file (report-only)", async () => {
    const cwd = tempDir("ro");
    const file = join(cwd, "x.ts");
    writeFileSync(file, "lorem ipsum");
    const before = readFileSync(file, "utf8");
    const deps = memDeps({ [file]: before });
    const h = createHarness();
    await h.load(buildSlop(deps));
    await h.callTool("slop", { op: "scan" });
    expect(readFileSync(file, "utf8")).toBe(before);
    // no rule files were created in the cwd
    expect(existsSync(join(cwd, ".sypi"))).toBe(false);
  });
});

describe("paths: directory expansion", () => {
  it("a directory path expands to the files under it", async () => {
    const cwd = "/repo";
    const dir = join(cwd, "src");
    const deps = memDeps(
      {
        [join(dir, "a.ts")]: "lorem ipsum",
        [join(dir, "b.ts")]: "clean file",
        [join(cwd, "other.ts")]: "lorem ipsum", // outside the requested dir
      },
      [dir],
    );
    const report = await runScan(deps, cwd, { op: "scan", paths: ["src"] });
    expect(report.scanned).toBe(2);
    expect(report.flagged.some((i) => i.file === join(dir, "a.ts"))).toBe(true);
    expect(report.flagged.some((i) => i.file === join(cwd, "other.ts"))).toBe(false);
  });

  it("honors slop.maxDirExpansionFiles from the profile", async () => {
    createHarness();
    writeProfile({ name: "personal", slop: { maxDirExpansionFiles: 1 } });
    const cwd = "/repo";
    const dir = join(cwd, "src");
    const deps = memDeps(
      {
        [join(dir, "a.ts")]: "clean file",
        [join(dir, "b.ts")]: "clean file",
        [join(dir, "c.ts")]: "clean file",
      },
      [dir],
    );
    const report = await runScan(deps, cwd, { op: "scan", paths: ["src"] });
    expect(report.scanned).toBe(1);
    // An invalid cap falls back to the default, not to zero.
    writeProfile({ name: "personal", slop: { maxDirExpansionFiles: 0 } });
    expect((await runScan(deps, cwd, { op: "scan", paths: ["src"] })).scanned).toBe(3);
  });

  it("uses the trusted project's slop cap over the global profile", async () => {
    const cwd = tempDir("project-profile");
    const h = createHarness({ cwd });
    writeProfile({ name: "personal", slop: { maxDirExpansionFiles: 1 } });
    const dir = join(cwd, "src");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      `${JSON.stringify({ slop: { maxDirExpansionFiles: 2 } })}\n`,
    );
    const deps = memDeps(
      {
        [join(dir, "a.ts")]: "clean file",
        [join(dir, "b.ts")]: "clean file",
        [join(dir, "c.ts")]: "clean file",
      },
      [dir],
    );
    await h.load(buildSlop(deps));

    try {
      h.projectTrusted = false;
      const untrusted = await h.callTool("slop", { op: "scan", paths: ["src"] });
      expect((untrusted.details as ScanReport).scanned).toBe(1);

      h.projectTrusted = true;
      const trusted = await h.callTool("slop", { op: "scan", paths: ["src"] });
      expect((trusted.details as ScanReport).scanned).toBe(2);
    } finally {
      writeProfile({ name: "personal", slop: { maxDirExpansionFiles: 0 } });
    }
  });

  it("a file path still works unchanged", async () => {
    const cwd = "/repo";
    const deps = memDeps({ [join(cwd, "x.ts")]: "lorem ipsum" }, []);
    const report = await runScan(deps, cwd, { op: "scan", paths: ["x.ts"] });
    expect(report.scanned).toBe(1);
    expect(report.flagged.some((i) => i.file === join(cwd, "x.ts"))).toBe(true);
  });

  it("a nested directory recurses into subdirectories", async () => {
    const cwd = "/repo";
    const dir = join(cwd, "src");
    const nested = join(dir, "nested");
    const deps = memDeps(
      {
        [join(dir, "a.ts")]: "clean file",
        [join(nested, "b.ts")]: "lorem ipsum",
      },
      [dir],
    );
    const report = await runScan(deps, cwd, { op: "scan", paths: ["src"] });
    expect(report.scanned).toBe(2);
    expect(report.flagged.some((i) => i.file === join(nested, "b.ts"))).toBe(true);
  });

  it("an empty directory expands to nothing (no crash, 0 scanned)", async () => {
    const cwd = "/repo";
    const dir = join(cwd, "empty");
    const deps = memDeps({ [join(cwd, "other.ts")]: "lorem ipsum" }, [dir]);
    const report = await runScan(deps, cwd, { op: "scan", paths: ["empty"] });
    expect(report.scanned).toBe(0);
    expect(report.flagged.length).toBe(0);
  });

  it("gitignored contents are skipped (real git ls-files enumeration)", async () => {
    const repo = tempDir("gitignore-dir");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    };
    execFileSync("git", ["init", "-q"], { cwd: repo, env });
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "tracked.ts"), "lorem ipsum dolor\n");
    writeFileSync(join(repo, "src", "ignored.ts"), "lorem ipsum dolor\n");
    writeFileSync(join(repo, ".gitignore"), "src/ignored.ts\n");
    execFileSync("git", ["add", "src/tracked.ts", ".gitignore"], { cwd: repo, env });
    execFileSync("git", ["commit", "-q", "-m", "x"], { cwd: repo, env });

    const h = createHarness({ cwd: repo });
    await h.load(sypiSlop);
    const result: ToolResultLike = await h.callTool("slop", { op: "scan", paths: ["src"] });
    const details = result.details as ScanReport;
    expect(details.scanned).toBe(1);
    expect(details.flagged.some((i) => i.file.endsWith("tracked.ts"))).toBe(true);
    expect(details.flagged.some((i) => i.file.endsWith("ignored.ts"))).toBe(false);
  });
});

describe("command board", () => {
  it("opens the board in a UI context without throwing", async () => {
    const h = createHarness();
    const deps = memDeps({ [join(h.cwd, "x.ts")]: "lorem ipsum" });
    await h.load(buildSlop(deps));
    await expect(h.runCommand("slop", "")).resolves.toBeUndefined();
  });

  it("falls back to a text readout in a non-UI / subagent context", async () => {
    const h = createHarness();
    h.hasUI = false;
    h.mode = "subagent";
    const deps = memDeps({ [join(h.cwd, "x.ts")]: "lorem ipsum dolor" });
    await h.load(buildSlop(deps));
    await h.runCommand("slop", "");
    expect(h.notifications.some((n) => n.message.includes("slop:"))).toBe(true);
  });

  it("renderReportText summarizes flagged + guidance", async () => {
    const deps = memDeps({ ["/x.ts"]: "lorem ipsum" });
    const report = await runScan(deps, "/", { op: "scan" });
    const text = renderReportText(report);
    expect(text).toContain("lorem-ipsum");
    expect(text.toLowerCase()).toContain("fix");
  });
});

const fg: Fg = (color, text) => `«${color}:${text}»`;
const untag = (s: string): string => s.replace(/«[^:]*:/g, "").replace(/»/g, "");
const plain: Fg = (_color, text) => text;

type RenderCtxLike = {
  isError: boolean;
  isPartial: boolean;
  executionStarted: boolean;
  state: unknown;
};
const ctxLike = (over: Partial<RenderCtxLike>): RenderCtxLike => ({
  isError: false,
  isPartial: false,
  executionStarted: false,
  state: {},
  ...over,
});

describe("bordered tool card", () => {
  type RenderSurface = {
    renderCall: (
      a: unknown,
      t: { fg: Fg },
      c: RenderCtxLike,
    ) => { render: (w: number) => string[] };
    renderResult: (
      r: { content: unknown; details: unknown },
      o: { expanded: boolean; isPartial: boolean },
      t: { fg: Fg },
      c: RenderCtxLike,
    ) => { render: (w: number) => string[] };
  };

  /** A scan with several hits in one file, plus the deps to re-run it. */
  async function scanFixture(): Promise<{
    h: ReturnType<typeof createHarness>;
    deps: SlopDeps;
    result: ToolResultLike;
  }> {
    const h = createHarness();
    const deps = memDeps({
      [join(h.cwd, "x.ts")]: "lorem ipsum\nlorem ipsum\nlorem ipsum\nlorem ipsum",
    });
    await h.load(buildSlop(deps));
    const result = await h.callTool("slop", { op: "scan" });
    return { h, deps, result };
  }

  it("collapsed: a bordered header + footer, the full report behind ctrl+o", async () => {
    const { h, result } = await scanFixture();
    const rr = (h.tools.get("slop") as unknown as RenderSurface).renderResult;
    const comp = rr(
      { content: result.content, details: result.details },
      { expanded: false, isPartial: false },
      { fg },
      ctxLike({}),
    );
    const lines = comp.render(400);
    // success collapses to the shared card's header + footer only (identical to
    // read/grep); the flagged items live behind ctrl+o, not in a preview body.
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("╭─");
    expect(untag(lines[0] ?? "")).toContain("slop hit(s) across 1 file(s)");
    expect(untag(lines[lines.length - 1] ?? "")).toContain("ctrl+o for full output");
    // width-clamped: never overflows even when the marker fg inflates width
    for (const line of comp.render(30)) expect(visibleWidth(line)).toBeLessThanOrEqual(30);
  });

  it("renders every line within a 40-column terminal (borders never wrap)", () => {
    const lines = renderSlopCard(
      {
        text: "1 slop hit(s) across 3 file(s):\n  long report line that overflows the terminal width",
        diff: undefined,
        target: "",
        isError: false,
        expanded: false,
        durationMs: 340,
      },
      40,
      plain,
    );
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
    expect(lines[0]?.startsWith("╭─ ")).toBe(true);
    expect(lines[lines.length - 1]?.endsWith("╯")).toBe(true);
  });

  it("expanded: the full report inside the borders; returned content stays unchanged", async () => {
    const { h, deps, result } = await scanFixture();
    // What the model sees is still the complete report, byte-identical.
    const expected = renderReportText(await runScan(deps, h.cwd, { op: "scan" }));
    expect(result.content[0]?.text).toBe(expected);
    const rr = (h.tools.get("slop") as unknown as RenderSurface).renderResult;
    const comp = rr(
      { content: result.content, details: result.details },
      { expanded: true, isPartial: false },
      { fg },
      ctxLike({}),
    );
    const lines = comp.render(1000);
    expect(lines.length).toBeGreaterThan(4);
    const body = lines.map(untag).join("\n");
    expect(body).toContain("Fix guidance:");
    expect(body).toContain("x.ts:4 [lorem-ipsum]");
    // expanded → the footer border carries no ctrl+o hint
    expect(untag(lines[lines.length - 1] ?? "")).not.toContain("ctrl+o");
  });

  it("zero hits collapse to a clean header + footer", () => {
    const lines = renderSlopCard(
      {
        text: "No machine-detectable slop across 7 file(s).",
        diff: undefined,
        target: "",
        isError: false,
        expanded: false,
        durationMs: undefined,
      },
      80,
      fg,
    );
    expect(lines).toHaveLength(2);
    expect(untag(lines[0] ?? "")).toContain("no slop across 7 file(s)");
  });

  it("an error result keeps its first line inside the bordered card", () => {
    const lines = renderSlopCard(
      {
        text: "slop: boom",
        diff: undefined,
        target: "",
        isError: true,
        expanded: false,
        durationMs: undefined,
      },
      80,
      fg,
    );
    // the shared card keeps an error's first line in its body (header + body +
    // footer), the error text also colouring the header summary.
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("«error:slop: boom»");
  });

  it("shows the duration in the header when a start stamp existed", () => {
    const lines = renderSlopCard(
      {
        text: "slop: boom",
        diff: undefined,
        target: "",
        isError: true,
        expanded: false,
        durationMs: 300,
      },
      80,
      fg,
    );
    expect(untag(lines[0] ?? "")).toContain("· 0.3s");
  });

  it("renderCall: one dim line while running, none once settled", async () => {
    const h = createHarness();
    await h.load(sypiSlop);
    const rc = (h.tools.get("slop") as unknown as RenderSurface).renderCall;
    const running = rc({ op: "scan" }, { fg }, ctxLike({ isPartial: true }));
    expect(running.render(400)).toHaveLength(1);
    expect(untag(running.render(400)[0] ?? "")).toContain("slop");
    const settled = rc({ op: "scan" }, { fg }, ctxLike({ isPartial: false }));
    expect(settled.render(400)).toHaveLength(0);
  });

  it("a start stamped at renderCall flows into the settled card's duration", async () => {
    const { h, result } = await scanFixture();
    const surface = h.tools.get("slop") as unknown as RenderSurface;
    const state: Record<string, unknown> = {};
    surface.renderCall(
      { op: "scan" },
      { fg },
      ctxLike({ isPartial: true, executionStarted: true, state }),
    );
    const comp = surface.renderResult(
      { content: result.content, details: result.details },
      { expanded: false, isPartial: false },
      { fg },
      ctxLike({ state }),
    );
    expect(untag(comp.render(200)[0] ?? "")).toMatch(/· (\d+\.\ds|\d+m\d{2}s)/);
  });
});

describe("regex compilation", () => {
  it("strips inline (?m) and compiles the emoji trope", () => {
    const rule = ruleById("emoji-decoration");
    const re = compileRuleRegex("regex" in rule ? rule.regex : undefined);
    expect(re).toBeDefined();
    expect(re?.flags.includes("m")).toBe(true);
    expect(re?.flags.includes("u")).toBe(true);
  });

  it("every seeded regex/heuristic rule compiles", () => {
    for (const rule of BUNDLED) {
      if (rule.engine === "agent") continue;
      expect(compileRuleRegex(rule.regex), `rule ${rule.id}`).toBeDefined();
    }
  });
});

describe("CLI smoke — git enumeration", () => {
  it("scans tracked files via the real git call", async () => {
    const repo = tempDir("gitrepo");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    };
    execFileSync("git", ["init", "-q"], { cwd: repo, env });
    writeFileSync(join(repo, "app.ts"), "let i = 0; // increment i by one\n");
    execFileSync("git", ["add", "app.ts"], { cwd: repo, env });
    execFileSync("git", ["commit", "-q", "-m", "x"], { cwd: repo, env });

    const h = createHarness({ cwd: repo });
    await h.load(sypiSlop);
    const result: ToolResultLike = await h.callTool("slop", { op: "scan" });
    const details = result.details as ScanReport;
    expect(details.scanned).toBeGreaterThan(0);
    expect(details.flagged.some((i) => i.ruleId === "comment-restates-code")).toBe(true);
  });
});

/** Identity theme — the board renders plain strings under test. */
const BOARD_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

const ITEM_A: BoardItem = {
  file: "src/a.ts",
  line: 12,
  ruleName: "hollow-marketing",
  fix: "Delete the sentence.",
  snippet: "This robust solution seamlessly scales.",
};
const ITEM_B: BoardItem = {
  file: "src/b.ts",
  line: 3,
  ruleName: "comment-restates-code",
  fix: "Remove the comment.",
  snippet: "// increment i by one",
};
const BOARD_ITEMS: readonly BoardItem[] = [ITEM_A, ITEM_B];

describe("slop fix dispatch", () => {
  it("builds a this-session fix task listing findings + guidance", () => {
    const task = buildFixTask(BOARD_ITEMS, false);
    expect(task).toContain("with your edit tools");
    expect(task).not.toContain("agent tool");
    expect(task).toContain("src/a.ts:12 — hollow-marketing");
    expect(task).toContain("flagged: This robust solution seamlessly scales.");
    expect(task).toContain("fix: Delete the sentence.");
  });

  it("builds a subagent fix task that asks the orchestrator to spawn", () => {
    const task = buildFixTask(BOARD_ITEMS, true);
    expect(task).toContain("Spawn a background subagent (agent tool, op:spawn)");
    expect(task).toContain("src/b.ts:3 — comment-restates-code");
  });

  it("centered 'where?' picker dispatches to this session on that choice", async () => {
    const h = createHarness();
    const deps = memDeps({ [join(h.cwd, "x.ts")]: "lorem ipsum" });
    await h.load(buildSlop(deps));
    h.queueCustom({ items: BOARD_ITEMS } satisfies SlopBoardResult); // board: fix selected
    h.queueCustom("This session"); // centered where? picker (pickValue)
    await h.runCommand("slop", "");
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0]?.content).toContain("with your edit tools");
    expect(h.notifications.at(-1)?.message).toContain("dispatched 2 finding(s) to this session");
  });

  it("centered 'where?' picker dispatches to a background subagent on that choice", async () => {
    const h = createHarness();
    const deps = memDeps({ [join(h.cwd, "x.ts")]: "lorem ipsum" });
    await h.load(buildSlop(deps));
    h.queueCustom({ items: BOARD_ITEMS } satisfies SlopBoardResult);
    h.queueCustom("Background subagent");
    await h.runCommand("slop", "");
    expect(h.sentMessages[0]?.content).toContain("Spawn a background subagent");
    expect(h.notifications.at(-1)?.message).toContain("a background subagent");
  });

  it("esc on the centered 'where?' picker aborts cleanly — no message sent", async () => {
    const h = createHarness();
    const deps = memDeps({ [join(h.cwd, "x.ts")]: "lorem ipsum" });
    await h.load(buildSlop(deps));
    h.queueCustom({ items: BOARD_ITEMS } satisfies SlopBoardResult);
    h.queueCustom(undefined); // esc on the picker
    await h.runCommand("slop", "");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("renders a diff-like drill-in detail for one item", () => {
    const detail = renderSlopDetail(ITEM_A).join("\n");
    expect(detail).toContain("src/a.ts:12");
    expect(detail).toContain("rule  hollow-marketing");
    expect(detail).toContain("- This robust solution seamlessly scales.");
    expect(detail).toContain("fix   Delete the sentence.");
    expect(detail).toContain(SLOP_DETAIL_HINT);
  });
});

describe("slop board selection + drill-in", () => {
  function mount(): {
    board: ReturnType<typeof createSlopBoard>;
    outcome: () => { called: boolean; result: SlopBoardResult };
  } {
    let called = false;
    let result: SlopBoardResult;
    const board = createSlopBoard(BOARD_ITEMS, BOARD_THEME, (value) => {
      called = true;
      result = value;
    });
    return { board, outcome: () => ({ called, result }) };
  }

  it("shows the key hint and unselected rows by default", () => {
    const { board } = mount();
    const view = board.render(80).join("\n");
    expect(view).toContain(SLOP_BOARD_HINT);
    expect(view).toContain("[ ] a.ts:12");
  });

  it("space toggles the hovered row and Enter dispatches the selection", () => {
    const { board, outcome } = mount();
    board.handleInput(" ");
    const view = board.render(80).join("\n");
    expect(view).toContain("[x] a.ts:12");
    expect(view).toContain("1 selected");
    board.handleInput("\r");
    const { called, result } = outcome();
    expect(called).toBe(true);
    expect(result?.items.map((item) => item.file)).toEqual(["src/a.ts"]);
  });

  it("`a` selects all then clears all", () => {
    const { board } = mount();
    board.handleInput("a");
    expect(board.render(80).join("\n")).toContain("2 selected");
    board.handleInput("a");
    const view = board.render(80).join("\n");
    expect(view).not.toContain("selected");
    expect(view).toContain(SLOP_BOARD_HINT);
  });

  it("Enter with no selection drills into detail; Esc backs out", () => {
    const { board, outcome } = mount();
    board.handleInput("\r");
    const detail = board.render(80).join("\n");
    expect(detail).toContain("- This robust solution seamlessly scales.");
    expect(detail).toContain(SLOP_DETAIL_HINT);
    expect(outcome().called).toBe(false);
    board.handleInput("\x1b");
    expect(board.render(80).join("\n")).toContain(SLOP_BOARD_HINT);
    expect(outcome().called).toBe(false);
  });

  it("Esc with no selection dismisses the board", () => {
    const { board, outcome } = mount();
    board.handleInput("\x1b");
    const { called, result } = outcome();
    expect(called).toBe(true);
    expect(result).toBeUndefined();
  });
});
