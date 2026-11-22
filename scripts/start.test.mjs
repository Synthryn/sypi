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
import { startArguments } from "./start-defaults.mjs";

function sandbox(action) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-start-")));
  try {
    return action(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void test("defaults to a private state directory in the SyPi home and the invoking directory", () =>
  sandbox((root) => {
    const launch = startArguments(["--ui", "full"], {
      env: { INIT_CWD: root },
      home: join(root, "home"),
      cwd: "/nonexistent",
    });
    assert.deepEqual(launch, [
      "--ui",
      "full",
      "--state-directory",
      join(root, "home", ".sypi", "state"),
      "--workspace",
      root,
    ]);
  }));

void test("SYPI_HOME overrides the home; a relative value is ignored", () =>
  sandbox((root) => {
    const override = startArguments([], {
      env: { SYPI_HOME: join(root, "custom"), INIT_CWD: root },
      home: root,
      cwd: root,
    });
    assert.equal(override[1], join(root, "custom", "state"));
    const relative = startArguments([], {
      env: { SYPI_HOME: "relative", INIT_CWD: root },
      home: root,
      cwd: root,
    });
    assert.equal(relative[1], join(root, ".sypi", "state"));
  }));

void test("explicit options and attach mode are not defaulted", () =>
  sandbox((root) => {
    const env = { INIT_CWD: join(root, "gone") };
    const explicit = ["--state-directory", "s", "--workspace=w"];
    assert.deepEqual(startArguments(explicit, { env, home: root, cwd: root }), explicit);
    const attach = ["--socket-path", "x", "--user-credential", "y"];
    assert.deepEqual(startArguments(attach, { env, home: root, cwd: root }), attach);
  }));

void test("a deleted INIT_CWD is reported instead of crashing", () =>
  sandbox((root) => {
    assert.throws(
      () =>
        startArguments(["--state-directory", "s"], {
          env: { INIT_CWD: join(root, "gone") },
          home: root,
          cwd: root,
        }),
      /no longer exists/u,
    );
  }));

function runStart(root, args) {
  const legacy = join(root, "xdg", "sypi");
  mkdirSync(legacy, { recursive: true, mode: 0o700 });
  writeFileSync(join(legacy, "journal.sqlite"), "journal", { mode: 0o600 });
  return spawnSync(process.execPath, [join(import.meta.dirname, "start.mjs"), ...args], {
    encoding: "utf8",
    timeout: 20_000,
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
    const result = runStart(root, ["--next", "--refused-option", "x"]);
    assert.match(result.stdout, /pnpm run start -- --migrate-state/u);
    assert.equal(existsSync(join(root, "home", "state", "journal.sqlite")), false);
  }));

void test("the `--` that pnpm forwards before the options is not passed to the client", () =>
  sandbox((root) => {
    const result = runStart(root, ["--next", "--", "--theme", "no-such-theme"]);
    assert.match(result.stderr, /no-such-theme/u);
    assert.doesNotMatch(result.stderr, /usage:/u);
  }));
