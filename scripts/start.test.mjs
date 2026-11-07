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

void test("defaults to a private state directory under XDG_STATE_HOME and the invoking directory", () =>
  sandbox((root) => {
    const launch = startArguments(["--ui", "full"], {
      env: { XDG_STATE_HOME: join(root, "xdg"), INIT_CWD: root },
      home: join(root, "home"),
      cwd: "/nonexistent",
    });
    assert.deepEqual(launch, [
      "--ui",
      "full",
      "--state-directory",
      join(root, "xdg", "sypi"),
      "--workspace",
      root,
    ]);
  }));

void test("an empty or relative XDG_STATE_HOME is ignored", () =>
  sandbox((root) => {
    for (const xdg of ["", "relative/state"]) {
      const launch = startArguments([], {
        env: { XDG_STATE_HOME: xdg, INIT_CWD: root },
        home: root,
        cwd: root,
      });
      assert.equal(launch[1], join(root, ".local", "state", "sypi"));
    }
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
