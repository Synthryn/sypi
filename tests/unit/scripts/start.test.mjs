import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

function sandbox(action) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-start-")));
  try {
    return action(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runStart(root, args) {
  const legacy = join(root, "xdg", "sypi");
  mkdirSync(legacy, { recursive: true, mode: 0o700 });
  writeFileSync(join(legacy, "journal.sqlite"), "journal", { mode: 0o600 });
  return spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../../../scripts/start.mjs"), ...args],
    {
      encoding: "utf8",
      timeout: 20_000,
      input: "",
      env: { ...process.env, SYPI_HOME: join(root, "home"), XDG_STATE_HOME: join(root, "xdg") },
    },
  );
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
    const result = runStart(root, ["--", "--theme", "no-such-theme"]);
    assert.match(result.stderr, /no-such-theme/u);
    assert.doesNotMatch(result.stderr, /usage:/u);
  }));
