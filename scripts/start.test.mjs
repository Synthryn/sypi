import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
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
