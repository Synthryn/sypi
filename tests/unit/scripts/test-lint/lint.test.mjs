import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const directory = join(root, "scripts/test-lint");
const fixtures = join(root, "tests/fixtures/test-lint");
function fixture(t, name, suffix = ".test.ts") {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-test-lint-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const file = join(temporary, `fixture${suffix}`);
  copyFileSync(join(fixtures, `${name}.txt`), file);
  return file;
}
function run(args) {
  const result = spawnSync(process.execPath, [join(directory, "run.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}
function count(output, rule) {
  return output.split("\n").filter((line) => line.includes(`test-quality(${rule}) `)).length;
}

void test("blocks real AST findings and ignores a parent warning policy flag", (t) => {
  const file = fixture(t, "positive");
  const result = run([file, "--deny-warnings"]);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(count(result.stdout, "constant-assertion"), 6);
  assert.equal(count(result.stdout, "source-spelling"), 4);
  assert.equal(count(result.stdout, "vacuous-universal"), 5);
  assert.match(result.stdout, /:5 test-quality\(constant-assertion\)/);
  assert.match(result.stdout, /1 files, 15 findings/);
  const required = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/oxlint/bin/oxlint"),
      "--config",
      join(directory, "config.json"),
      "--disable-nested-config",
      "--deny-warnings",
      "--format",
      "json",
      file,
    ],
    { cwd: root, encoding: "utf8", timeout: 60_000 },
  );
  assert.ifError(required.error);
  assert.equal(required.status, 1, required.stderr);
  assert.equal(JSON.parse(required.stdout).diagnostics.length, 15);
  assert.equal(JSON.parse(required.stdout).number_of_files, 1);
});

void test("preserves near misses, established observations, and justified contracts", (t) => {
  for (const suffix of [".test.mjs", ".test.tsx", ".native-test.ts", ".native-test.mjs"]) {
    const result = run([fixture(t, "negative", suffix)]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /1 files, 0 findings/);
  }
  for (const suffix of [".test.mjs", ".test.tsx", ".native-test.ts", ".native-test.mjs"]) {
    const result = run([fixture(t, "positive", suffix)]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /1 files, 15 findings/);
    assert.equal(count(result.stdout, "constant-assertion"), 6);
    assert.equal(count(result.stdout, "source-spelling"), 4);
    assert.equal(count(result.stdout, "vacuous-universal"), 5);
  }
});

void test("respects assertion aliases, test scopes, and configured helper semantics", (t) => {
  const file = fixture(t, "scope");
  const config = JSON.parse(readFileSync(join(directory, "config.json"), "utf8"));
  config.jsPlugins = [join(directory, "plugin.mjs")];
  for (const rule of Object.keys(config.rules))
    config.rules[rule] = [
      "warn",
      {
        assertionFunctionNames: ["verifyItem"],
        nonEmptyAssertionFunctionNames: ["requireObservations"],
      },
    ];
  const path = join(dirname(file), "config.json");
  writeFileSync(path, JSON.stringify(config));
  const result = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/oxlint/bin/oxlint"),
      "--config",
      path,
      "--disable-nested-config",
      "--format",
      "json",
      file,
    ],
    { cwd: root, encoding: "utf8", timeout: 60_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const diagnostics = JSON.parse(result.stdout).diagnostics;
  assert.deepEqual(
    diagnostics.map((diagnostic) => diagnostic.code).toSorted((a, b) => a.localeCompare(b)),
    [
      ...Array(4).fill("test-quality(constant-assertion)"),
      ...Array(2).fill("test-quality(source-spelling)"),
      ...Array(4).fill("test-quality(vacuous-universal)"),
    ].toSorted((a, b) => a.localeCompare(b)),
  );
});

void test("syntax and missing-input failures remain blocking and visible", (t) => {
  const result = run([fixture(t, "syntax-error", ".test.mjs")]);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /Expected.*(?:token|identifier|expression)/i);
  const missing = run([join(directory, "missing.test.ts")]);
  assert.notEqual(missing.status, 0);
  assert.match(
    missing.stdout + missing.stderr,
    /No files found to lint\. Please check your paths and ignore patterns\./,
  );
  const partial = run([fixture(t, "negative"), join(directory, "missing.test.ts")]);
  assert.notEqual(partial.status, 0);
  assert.match(partial.stdout, /1 files, 0 findings/);
  assert.match(partial.stderr, /Oxlint linted 1 files; requested 2/);
});

const snippetCases = [
  ["Object.values universal", "expect(Object.values(x).every(f)).toBe(true)", "vacuous-universal"],
  ["call universal", "expect(fn().every(f)).toBeTruthy()", "vacuous-universal"],
  ["filtered universal", "expect(xs.filter(f).every(g)).toEqual(true)", "vacuous-universal"],
  ["strict universal", "expect(xs.every(f)).toStrictEqual(true)", "vacuous-universal"],
  ["optional universal", "expect(saved?.effects.every(f)).toBe(true)", "vacuous-universal"],
  ["entries loop", "for (const [k,v] of Object.entries(x)) assert.ok(v)", "vacuous-universal"],
  ["equal universal", "assert.equal(xs.every(f), true)", "vacuous-universal"],
  ["strictEqual universal", "strictEqual(xs.every(f), true)", "vacuous-universal"],
  [
    "spread may be empty",
    "const xs = [...items]; expect(xs.every(f)).toBe(true)",
    "vacuous-universal",
  ],
  ["empty table", "const xs = []; expect(xs.every(f)).toBe(true)", "vacuous-universal"],
  [
    "zero from",
    "const xs = Array.from({length: 0}); expect(xs.every(f)).toBe(true)",
    "vacuous-universal",
  ],
  [
    "map of a fixed expectation proves the source",
    'const xs = fn(); expect(xs.map(f)).toEqual(["a"]); expect(xs.every(g)).toBe(true)',
  ],
  [
    "sorted map length proves the source",
    "const xs = fn(); expect(xs.map(f).toSorted()).toHaveLength(2); expect(xs.every(g)).toBe(true)",
  ],
  [
    "map of an empty expectation proves nothing",
    "const xs = fn(); expect(xs.map(f)).toEqual([]); expect(xs.every(g)).toBe(true)",
    "vacuous-universal",
  ],
  [
    "filter does not keep the length",
    'const xs = fn(); expect(xs.filter(f)).toEqual(["a"]); expect(xs.every(g)).toBe(true)',
    "vacuous-universal",
  ],
  [
    "equal to an empty expectation proves nothing",
    "const xs = fn(); expect(xs).toEqual([]); for (const x of xs) expect(x).toBe(1)",
    "vacuous-universal",
  ],
  [
    "equal to a fixed expectation proves the source",
    'const xs = fn(); expect(xs).toEqual(["a"]); for (const x of xs) expect(x).toBe(1)',
  ],
  ["positive size", "expect(m.size).toBe(2); for (const [k] of m) assert.ok(k)"],
  ["zero size", "expect(m.size).toBe(0); for (const [k] of m) assert.ok(k)", "vacuous-universal"],
  ["spread with a literal", 'const xs = [...items, "a"]; expect(xs.every(f)).toBe(true)'],
  ["fixed entries", 'for (const [at, x] of ["a", "b"].entries()) assert.ok(x)'],
  [
    "entries of a spread",
    "for (const [at, x] of [...items].entries()) assert.ok(x)",
    "vacuous-universal",
  ],
  ["literal truthy", "expect(true).toBeTruthy()", "constant-assertion"],
  ["literal falsy", "expect(false).toBeFalsy()", "constant-assertion"],
  ["literal defined", "expect(1).toBeDefined()", "constant-assertion"],
  ["literal undefined", "expect(null).toBeUndefined()", "constant-assertion"],
  ["literal null", "expect(null).toBeNull()", "constant-assertion"],
  ["notEqual literals", "assert.notEqual(1, 2)", "constant-assertion"],
  ["soft negated", "expect.soft(true).not.toBe(false)", "constant-assertion"],
  ["resolves", "expect(true).resolves.toBeTruthy()", "constant-assertion"],
  ["rejects", "expect(true).rejects.toBeTruthy()", "constant-assertion"],
  [
    "relative URL",
    'const s = readFileSync(new URL("./application.ts", import.meta.url)); expect(s).not.toContain("old")',
    "source-spelling",
  ],
  ["relative path", 'expect(readFileSync("./application.ts")).toMatch(/old/)', "source-spelling"],
  [
    "template path",
    "expect(readFileSync(`${root}/packages/x/src/a.ts`)).toMatch(/old/)",
    "source-spelling",
  ],
  [
    "joined path",
    'assert.doesNotMatch(readFileSync(path.join(root, "packages", "x", "src", "a.ts")), /old/)',
    "source-spelling",
  ],
  [
    "resolved path",
    'expect(readFileSync(path.resolve(root, "packages", "x", "src", "a.ts"))).notMatch(/old/)',
    "source-spelling",
  ],
  [
    "dirname root",
    'expect(readFileSync(join(__dirname, "application.ts"))).toMatch(/old/)',
    "source-spelling",
  ],
  [
    "import URL directory",
    'expect(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/application.ts"))).toMatch(/old/)',
    "source-spelling",
  ],
  [
    "file URL path",
    'expect(readFileSync(fileURLToPath(new URL("./application.ts", import.meta.url)))).toMatch(/old/)',
    "source-spelling",
  ],
  [
    "temporary named root",
    'const root = mkdtempSync(join(tmpdir(), "sypi-")); expect(readFileSync(join(root, "packages/x/src/a.ts"))).toMatch(/old/)',
  ],
  [
    "temporary directory root",
    'const repoRoot = tmpdir(); expect(readFileSync(resolve(repoRoot, "packages/x/src/a.ts"))).toMatch(/old/)',
  ],
  [
    "temporary URL template",
    'const root = mkdtempSync("sypi-"); expect(readFileSync(`${root}/packages/x/src/a.ts`)).toMatch(/old/)',
  ],
  ...["values", "keys", "entries"].flatMap((method) => [
    [
      `established object ${method}`,
      `expect(obj).toEqual({a,b,c}); for (const item of Object.${method}(obj)) assert.ok(item)`,
    ],
    [
      `empty object ${method}`,
      `expect(obj).toEqual({}); for (const item of Object.${method}(obj)) assert.ok(item)`,
      "vacuous-universal",
    ],
    [
      `negated object ${method}`,
      `expect(obj).not.toEqual({a}); for (const item of Object.${method}(obj)) assert.ok(item)`,
      "vacuous-universal",
    ],
  ]),
  [
    "wrong rule",
    "// test-lint-allow source-spelling: unrelated\nexpect(true).toBe(true)",
    "constant-assertion",
  ],
  [
    "empty reason",
    "// test-lint-allow constant-assertion:   \nexpect(true).toBe(true)",
    "constant-assertion",
  ],
  [
    "non adjacent",
    "// test-lint-allow constant-assertion: reason\n\nexpect(true).toBe(true)",
    "constant-assertion",
  ],
  [
    "trailing comment",
    "doWork(); // test-lint-allow constant-assertion: reason\nexpect(true).toBe(true)",
    "constant-assertion",
  ],
  ["fixed table", "const xs = [1]; expect(xs.every(f)).toBe(true)"],
  ["const table", "const xs = [1] as const; for (const x of xs) assert.ok(x)"],
  ["satisfies table", "const xs = [1] satisfies number[]; expect(xs.every(f)).toBe(true)"],
  ["asserted table", "const xs = <number[]>[1]; expect(xs.every(f)).toBe(true)"],
  ["from table", "const xs = Array.from({length: 2}); expect(xs.every(f)).toBe(true)"],
  [
    "scope table",
    "const xs = [1]; { const xs = fn(); expect(xs).not.toHaveLength(0); expect(xs.every(f)).toBe(true) }",
  ],
  ["negated length", "expect(xs.length).not.toBe(0); expect(xs.every(f)).toBe(true)"],
  ["negated every", "expect(xs.every(f)).not.toBe(true)"],
  ["equal dynamic", "equal(true, isReady())"],
  ["strictEqual dynamic", "assert.strictEqual(true, isReady())"],
  ["equal false", "equal(xs.every(f), false)"],
  ["strict false", "assert.equal(xs.every(f), false)"],
  [
    "temporary workspace",
    'expect(readFileSync(path.join(tmpDir, "packages", "x", "src", "a.ts"))).toMatch(/old/)',
  ],
  ["non source relative", 'expect(readFileSync("./schema.json")).toContain("name")'],
  ["generated source", 'expect(readFileSync("./generated/a.ts")).toContain("name")'],
];
for (const [label, code, rule] of snippetCases) {
  void test(label, (t) => {
    const temporary = mkdtempSync(join(tmpdir(), "sypi-test-lint-"));
    t.after(() => rmSync(temporary, { recursive: true, force: true }));
    const fixtureDirectory = join(temporary, "packages/sample/src");
    mkdirSync(fixtureDirectory, { recursive: true });
    const file = join(fixtureDirectory, "review.test.ts");
    writeFileSync(
      file,
      `import assert, {equal, strictEqual, ok} from "node:assert/strict";
import {readFileSync} from "node:fs";
test("contract", () => {
${code}; });`,
    );
    const result = run([file]);
    assert.equal(result.status, rule ? 1 : 0, result.stderr);
    assert.match(result.stdout, new RegExp(`1 files, ${rule ? 1 : 0} findings`));
    if (rule) assert.equal(count(result.stdout, rule), 1, result.stdout);
  });
}

void test("invalid rule options and throwing plugins stay blocking through the wrapper", (t) => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-test-lint-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const directoryCopy = join(temporary, "scripts/test-lint");
  mkdirSync(directoryCopy, { recursive: true });
  copyFileSync(join(directory, "run.mjs"), join(directoryCopy, "run.mjs"));
  symlinkSync(join(root, "node_modules"), join(temporary, "node_modules"), "dir");
  const file = join(temporary, "sample.test.ts");
  writeFileSync(file, 'test("contract", () => expect(true).toBe(true));');
  const config = JSON.parse(readFileSync(join(directory, "config.json"), "utf8"));
  config.jsPlugins = [join(directory, "plugin.mjs")];
  config.rules["test-quality/vacuous-universal"] = ["warn", { unknownOption: true }];
  writeFileSync(join(directoryCopy, "config.json"), JSON.stringify(config));
  const invoke = () =>
    spawnSync(process.execPath, [join(directoryCopy, "run.mjs"), file], {
      encoding: "utf8",
      timeout: 60_000,
    });
  const invalid = invoke();
  assert.ifError(invalid.error);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stdout + invalid.stderr, /unknownOption/);
  const plugin = join(directoryCopy, "throw.mjs");
  writeFileSync(
    plugin,
    `export default {meta: {name: "broken"}, rules: {
    explode: {meta: {schema: []}, create() {throw new Error("SyPi fixture plugin exploded");}}
  }};`,
  );
  config.jsPlugins = [plugin];
  config.rules = { "broken/explode": "warn" };
  writeFileSync(join(directoryCopy, "config.json"), JSON.stringify(config));
  const thrown = invoke();
  assert.ifError(thrown.error);
  assert.notEqual(thrown.status, 0);
  assert.match(thrown.stdout + thrown.stderr, /SyPi fixture plugin exploded/);
});

void test("default discovery respects Git ignores and skips dot directories", (t) => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-test-lint-discovery-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const tooling = join(temporary, "scripts/test-lint");
  mkdirSync(tooling, { recursive: true });
  for (const file of ["run.mjs", "plugin.mjs", "config.json"])
    copyFileSync(join(directory, file), join(tooling, file));
  symlinkSync(join(root, "node_modules"), join(temporary, "node_modules"), "dir");
  const git = (args) => {
    const result = spawnSync("git", args, { cwd: temporary, encoding: "utf8", timeout: 60_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  };
  git(["init", "--quiet"]);
  writeFileSync(join(temporary, ".gitignore"), "ignored/\nnode_modules/\n");
  writeFileSync(join(temporary, "tracked.test.ts"), "expect(true).toBe(true);");
  git(["add", "tracked.test.ts"]);
  writeFileSync(join(temporary, "untracked.native-test.mjs"), "expect(false).toBe(false);");
  for (const path of ["ignored", ".scratch", "fixtures", "dist"]) {
    mkdirSync(join(temporary, path));
    writeFileSync(join(temporary, path, "broken.test.ts"), "const = ;");
  }
  const result = spawnSync(process.execPath, [join(tooling, "run.mjs")], {
    cwd: temporary,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /2 files, 2 findings/);
  assert.match(result.stdout, /tracked\.test\.ts:1 test-quality\(constant-assertion\)/);
  assert.match(result.stdout, /untracked\.native-test\.mjs:1 test-quality\(constant-assertion\)/);
});

// Each line is one case; lines ending in "// hit" must be reported, all others must not.
const timingCases = {
  "no-real-sleep": `import { setTimeout as delay, scheduler } from "node:timers/promises";
await new Promise((done) => setTimeout(done, 10)); // hit
const sleep = (ms) => new Promise((done) => setTimeout(done, ms)); // hit
await new Promise((done) => setTimeout(() => done("late"), 5)); // hit
await delay(20); // hit always
await scheduler.wait(20); // hit always
const pause = promisify(setTimeout); await pause(20); // hit always
await new Promise((done) => setTimeout(done, 0));
await new Promise((done) => setImmediate(done));
await new Promise((done, fail) => { setTimeout(fail, 10); emitter.once("end", done); });
await delay(0);
// test-lint-allow no-real-sleep: the child process only signals by deadline.
await delay(20);`,
  "no-timeout-override": `import { it, test, describe, beforeAll, vi } from "vitest";
it("a", async () => {}, 5000); // hit
test("b", { timeout: 5000 }, async () => {}); // hit
describe("c", () => {}, SLOW); // hit
beforeAll(async () => {}, 90_000); // hit
it.each(table)("d %s", run, 5000); // hit
const live = enabled ? it : it.skip;
live("e", () => {}, 5000); // hit
vi.setConfig({ testTimeout: 5000 }); // hit
it("f", function () { this.timeout(5000); }); // hit
it("g", async () => spawnSync("x", [], { timeout: 5000 }));
it.each([1, 2])("h %s", () => {});
fit(text, 600);
// test-lint-allow no-timeout-override: compiles a real release binary.
it("i", async () => {}, 5000);`,
  "no-wall-clock-assertion": `const started = performance.now();
const elapsed = performance.now() - started;
expect(elapsed).toBeLessThan(500); // hit
assert.ok(Date.now() - started < 500); // hit
const waits = []; waits.push(Date.now() - started);
expect(Math.max(...waits)).toBeLessThan(500); // hit
expect(process.hrtime(started)[0]).toBe(0); // hit
expect(record.at).toBeGreaterThanOrEqual(Date.now() - 1000);
expect(record.deadline).toBeGreaterThan(performance.now());
expect(waits.length).toBe(1);`,
};
for (const [rule, code] of Object.entries(timingCases)) {
  void test(`${rule} reports the fragile lines only`, (t) => {
    const temporary = mkdtempSync(join(tmpdir(), "sypi-test-lint-"));
    t.after(() => rmSync(temporary, { recursive: true, force: true }));
    const file = join(temporary, "timing.test.mjs");
    writeFileSync(file, code);
    const marked = (mark) =>
      code.split("\n").flatMap((line, at) => (mark.test(line) ? [at + 1] : []));
    const reported = () =>
      [...run([file]).stdout.matchAll(new RegExp(`:(\\d+) test-quality\\(${rule}\\)`, "g"))]
        .map((match) => Number(match[1]))
        .toSorted((a, b) => a - b);
    assert.deepEqual(reported(), marked(/\/\/ hit( always)?$/));
    if (rule === "no-timeout-override") return;
    writeFileSync(file, `${code}\nvi.useFakeTimers();`);
    assert.deepEqual(reported(), marked(/\/\/ hit always$/));
  });
}
