import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuration, DEFAULTS, ignorer, type Configuration } from "../src/config.ts";
import { card, run, type Input } from "../src/report.ts";
import { redactStructured } from "../../../packages/runtime/src/redaction/structured.ts";
import { searchOf } from "../../../apps/sypi/src/features/tool-cards/structured-model.ts";
import { ADVISORIES, ghToken, makeWorkspace } from "./fixture.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});
function scan(options: Partial<Configuration> = {}, input: Input = {}, extra = {}) {
  const workspace = makeWorkspace(extra);
  cleanups.push(workspace.remove);
  return { ...workspace, report: run(workspace.root, input, { ...DEFAULTS, ...options }) };
}
const at = (report: ReturnType<typeof run>, path: string) =>
  report.findings.filter((f) => f.path === path);
const rules = (report: ReturnType<typeof run>, path: string) => at(report, path).map((f) => f.rule);

describe("secrets", () => {
  it("finds known key shapes and never copies the secret into a snippet", () => {
    const { report } = scan();
    const found = at(report, "src/server.ts").find((f) => f.rule === "github-pat");
    expect(found).toMatchObject({ severity: "critical", line: 2 });
    expect(found?.snippet).toContain("[redacted]");
    expect(JSON.stringify(report.findings)).not.toContain(ghToken);
    expect(JSON.stringify(report.findings)).not.toContain("hunter2hunter2");
  });

  it("reports .env passwords but not placeholder values", () => {
    const { report } = scan();
    expect(at(report, ".env").map((f) => f.line)).toEqual([1]);
  });

  it("flags random-looking strings only while the entropy scan is on", () => {
    expect(rules(scan().report, "config/keys.ts")).toEqual(["high-entropy-string"]);
    expect(rules(scan({ entropyScan: false }).report, "config/keys.ts")).toEqual([]);
    expect(rules(scan({ entropyThreshold: 6 }).report, "config/keys.ts")).toEqual([]);
  });
});

describe("risky code", () => {
  it("finds eval, shell strings, disabled TLS and SQL concatenation in TypeScript", () => {
    const found = at(scan().report, "src/server.ts").filter((f) => f.category === "code");
    expect(found.map((f) => [f.rule, f.line])).toEqual([
      ["js-shell-string", 4],
      ["js-eval", 5],
      ["js-tls-off", 7],
      ["js-sql-concat", 9],
    ]);
  });

  it("finds the Python, Go and shell equivalents and leaves literal_eval alone", () => {
    const { report } = scan();
    expect(rules(report, "app/main.py")).toEqual([
      "py-shell-string",
      "py-tls-off",
      "py-sql-concat",
    ]);
    expect(rules(report, "cmd/tls.go")).toEqual(["go-tls-off"]);
    expect(rules(report, "scripts/install.sh")).toEqual(["sh-curl-pipe"]);
  });

  it("gives every finding a fix and a snippet at its line", () => {
    for (const f of scan().report.findings) {
      expect(f.fix.length).toBeGreaterThan(20);
      expect(f.fix.length).toBeLessThanOrEqual(128);
      expect(f.snippet.length).toBeGreaterThan(0);
    }
  });
});

describe("what is scanned", () => {
  it("skips ignored folders, and the ignore setting decides what else is skipped", () => {
    const base = scan();
    expect(at(base.report, "node_modules/dep/index.js")).toEqual([]);
    expect(at(base.report, "src/server.ts").length).toBeGreaterThan(0);
    const wider = scan({ ignore: ["src", "*.py"] }, {}, {});
    expect(at(wider.report, "src/server.ts")).toEqual([]);
    expect(at(wider.report, "app/main.py")).toEqual([]);
    expect(at(wider.report, "node_modules/dep/index.js").length).toBe(1);
    expect(at(scan({ ignore: ["config/**"] }).report, "config/keys.ts")).toEqual([]);
  });

  it("limits the scan to a path and rejects one that leaves the workspace", () => {
    const { report, root } = scan({}, { path: "app" });
    expect([...new Set(report.findings.map((f) => f.path))]).toEqual(["app/main.py"]);
    expect(() => run(root, { path: "../" }, DEFAULTS)).toThrow(/workspace/u);
  });

  it("skips binary files and files over the size limit", () => {
    const { report } = scan(
      { maxFileBytes: 1024 },
      {},
      { "big.ts": `eval(x)\n${"// pad\n".repeat(400)}` },
    );
    expect(at(report, "big.ts")).toEqual([]);
    expect(report.scannedFiles).toBeGreaterThan(0);
  });

  it("drops findings below minSeverity and keeps the highest first", () => {
    const all = scan().report;
    const high = scan({ minSeverity: "high" }).report;
    expect(all.findings.some((f) => f.severity === "medium")).toBe(true);
    expect(high.findings.some((f) => f.severity === "medium")).toBe(false);
    const order = all.findings.map((f) =>
      ["critical", "high", "medium", "low"].indexOf(f.severity),
    );
    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });
});

describe("dependencies", () => {
  it("says an audit tool is needed, and which, when no advisory file is set", () => {
    const { report } = scan();
    expect(report.dependencies.audited).toBe(false);
    expect(report.dependencies.note).toMatch(/npm audit and pip-audit/u);
    expect(report.findings.some((f) => f.category === "dependencies")).toBe(false);
  });

  it("flags exact pins below the fixed version when an offline advisory file is set", () => {
    const workspace = makeWorkspace();
    cleanups.push(workspace.remove);
    const file = join(workspace.root, "..", `advisories-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify(ADVISORIES));
    cleanups.push(() => writeFileSync(file, ""));
    const { findings, dependencies } = run(
      workspace.root,
      {},
      { ...DEFAULTS, advisoriesFile: file },
    );
    const deps = findings.filter((f) => f.category === "dependencies");
    expect(deps.map((f) => [f.path, f.snippet, f.rule, f.line])).toEqual([
      ["package.json", "lodash@4.17.15", "GHSA-lodash", 3],
      ["requirements.txt", "django@3.0.1", "PYSEC-django", 1],
    ]);
    expect(deps[0]?.fix).toBe("Upgrade lodash to 4.17.21 or later.");
    expect(dependencies.audited).toBe(true);
    expect(dependencies.note).toMatch(/exact pins/u);
  });
});

describe("settings and the card", () => {
  it("validates settings", () => {
    expect(configuration({ minSeverity: "high" }).minSeverity).toBe("high");
    expect(() => configuration({ minSeverity: "urgent" })).toThrow(/minSeverity/u);
    expect(() => configuration({ maxFindings: 0 })).toThrow(/maxFindings/u);
    expect(() => configuration({ ignore: [""] })).toThrow(/ignore/u);
    expect(() => configuration({ nope: 1 })).toThrow(/unknown/u);
  });

  it("matches ignore patterns by name anywhere or from the root", () => {
    const ignored = ignorer(["node_modules", "*.min.js", "docs/**", "src/gen/*.ts"]);
    expect(ignored("a/node_modules/b.js")).toBe(true);
    expect(ignored("web/app.min.js")).toBe(true);
    expect(ignored("docs/x/y.md")).toBe(true);
    expect(ignored("other/docs/y.md")).toBe(false);
    expect(ignored("src/gen/a.ts")).toBe(true);
    expect(ignored("src/gen/deep/a.ts")).toBe(false);
  });

  it("draws as a search card: severity first, a fix per finding, and says how many were cut", () => {
    const full = scan().report;
    const limited = scan({ maxFindings: 3 }).report;
    const result = card(limited);
    const search = searchOf(result);
    expect(search?.hits).toHaveLength(3);
    expect(search?.truncated).toBe(true);
    expect(search?.count).toBe(full.findings.length);
    expect(search?.hits[0]?.captures.map(([key]) => key)).toEqual(["severity", "rule", "fix"]);
    expect(search?.hits[0]?.captures[0]?.[1]).toBe("critical");
    expect(search?.pattern).toMatch(/critical/u);
  });

  it("stays valid JSON after the client masks secret-named assignments in it", () => {
    const { report } = scan(
      {},
      {},
      { "odd.ts": 'eval(x); const secret = fn("a"); const token = "ghp";\n' },
    );
    const drawn = redactStructured(JSON.stringify(card(report))).value;
    const parsed = JSON.parse(drawn) as { matches: { path: string; text: string }[] };
    expect(parsed.matches.filter((m) => m.path === "odd.ts")).toHaveLength(1);
    expect(parsed.matches.find((m) => m.path === "src/server.ts")?.text).toContain("[redacted]");
  });

  it("keeps a huge result inside the host frame", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `eval(input${i}); ${"x".repeat(200)}`).join(
      "\n",
    );
    const { report } = scan({ maxFindings: 100, snippetChars: 400 }, {}, { "huge.ts": lines });
    expect(Buffer.byteLength(JSON.stringify(card(report)))).toBeLessThan(50000);
  });
});
