import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

function sandbox(action) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-start-")));
  try {
    return action(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const scripts = join(import.meta.dirname, "../../../scripts");

// The launcher beside a stand-in client that prints the argv it received, so forwarding is
// checked without a build.
function stubLauncher(root) {
  const launcher = join(root, "repo", "scripts");
  const client = join(root, "repo", "dist", "apps", "sypi", "src");
  mkdirSync(launcher, { recursive: true });
  mkdirSync(client, { recursive: true });
  for (const name of ["start.mjs", "sypi-home.mjs"])
    copyFileSync(join(scripts, name), join(launcher, name));
  writeFileSync(
    join(client, "main.js"),
    "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
  );
  return join(launcher, "start.mjs");
}

function runStart(root, args, launcher = join(scripts, "start.mjs")) {
  const legacy = join(root, "xdg", "sypi");
  mkdirSync(legacy, { recursive: true, mode: 0o700 });
  writeFileSync(join(legacy, "journal.sqlite"), "journal", { mode: 0o600 });
  return spawnSync(process.execPath, [launcher, ...args], {
    encoding: "utf8",
    timeout: 60_000,
    input: "",
    env: { ...process.env, SYPI_HOME: join(root, "home"), XDG_STATE_HOME: join(root, "xdg") },
  });
}

void test("--migrate-state --dry-run previews the legacy state and copies nothing", () =>
  sandbox((root) => {
    const result = runStart(root, ["--migrate-state", "--dry-run"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /copy {2}journal\.sqlite/u);
    assert.equal(existsSync(join(root, "home", "state", "journal.sqlite")), false);
  }));

void test("--migrate-state copies the legacy journal into the home", () =>
  sandbox((root) => {
    const result = runStart(root, ["--migrate-state"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(root, "home", "state", "journal.sqlite"), "utf8"), "journal");
  }));

void test("a non-interactive first run shows the preview and the command instead of copying", () =>
  sandbox((root) => {
    // An unknown option makes the client refuse immediately, so nothing is launched.
    const result = runStart(root, ["--refused-option", "x"]);
    assert.match(result.stdout, /pnpm run start -- --migrate-state/u);
    assert.equal(existsSync(join(root, "home", "state", "journal.sqlite")), false);
  }));

void test("the `--` that pnpm forwards before the options is not passed to the client", () =>
  sandbox((root) => {
    const result = runStart(
      root,
      ["--", "--state-directory", "state", "--theme", "no-such-theme"],
      stubLauncher(root),
    );
    assert.equal(result.stderr, "");
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), [
      "--state-directory",
      "state",
      "--theme",
      "no-such-theme",
    ]);
  }));

// A start-up-sized allocation burst, then the committed new space: V8 grows it to 32 MB unless
// the launching command line caps the young generation.
const YOUNG_GENERATION_PROBE = `import { getHeapSpaceStatistics } from "node:v8";
const keep = [];
for (let i = 0; i < 400000; i++) {
  keep.push({ i, s: "x" + i, a: [i, i + 1] });
  if (keep.length > 200000) keep.splice(0, 1000);
}
const space = getHeapSpaceStatistics().find((entry) => entry.space_name === "new_space");
process.stdout.write(String(space.space_size));
`;
// Two halves of 4 MB each.
const YOUNG_GENERATION_LIMIT = 8 * 1024 * 1024;

void test("the published entry's shebang caps the client's young generation", () =>
  sandbox((root) => {
    const entry = readFileSync(join(import.meta.dirname, "../../../apps/sypi/src/main.ts"), "utf8");
    const probe = join(root, "probe.mjs");
    writeFileSync(probe, `${entry.slice(0, entry.indexOf("\n"))}\n${YOUNG_GENERATION_PROBE}`, {
      mode: 0o755,
    });
    const result = spawnSync(probe, {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Number(result.stdout) <= YOUNG_GENERATION_LIMIT, result.stdout);
  }));

void test("`pnpm run start` caps the client's young generation", () =>
  sandbox((root) => {
    const launcher = stubLauncher(root);
    writeFileSync(
      join(root, "repo", "dist", "apps", "sypi", "src", "main.js"),
      YOUNG_GENERATION_PROBE,
    );
    const manifest = JSON.parse(readFileSync(join(scripts, "..", "package.json"), "utf8"));
    const [node, ...words] = manifest.scripts.start.split(" ");
    assert.equal(node, "node");
    const flags = words.slice(0, words.indexOf("scripts/start.mjs"));
    const result = spawnSync(process.execPath, [...flags, launcher], {
      encoding: "utf8",
      timeout: 60_000,
      input: "",
      env: { ...process.env, SYPI_HOME: join(root, "home"), XDG_STATE_HOME: join(root, "xdg") },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Number(result.stdout) <= YOUNG_GENERATION_LIMIT, result.stdout);
  }));
