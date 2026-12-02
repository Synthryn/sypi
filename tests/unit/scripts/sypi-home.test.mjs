import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  applyMigration,
  describePlan,
  ensureHome,
  HOME_DIRECTORIES,
  legacyStateDirectory,
  planMigration,
} from "../../../scripts/sypi-home.mjs";

const byName = (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

function sandbox(action) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-home-")));
  try {
    return action(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const mode = (path) => statSync(path).mode & 0o777;

function legacyFixture(root) {
  const legacy = legacyStateDirectory({ env: {}, home: root });
  mkdirSync(join(legacy, "sessions"), { recursive: true, mode: 0o700 });
  writeFileSync(join(legacy, "journal.sqlite"), Buffer.from([0, 1, 2, 250, 251, 7]), {
    mode: 0o600,
  });
  writeFileSync(join(legacy, "sessions", "a.json"), "{}\n", { mode: 0o600 });
  writeFileSync(join(legacy, "runtime.sock.lock"), JSON.stringify({ pid: 2 ** 22 + 1 }));
  writeFileSync(join(legacy, "runtime-user.token"), "stale", { mode: 0o600 });
  return legacy;
}

void test("a fresh home is created with private modes", () =>
  sandbox((root) => {
    const home = join(root, "h");
    ensureHome(home);
    for (const name of ["", ...HOME_DIRECTORIES]) assert.equal(mode(join(home, name)), 0o700);
  }));

void test("a normal start with no legacy directory plans nothing", () =>
  sandbox((root) => {
    assert.equal(
      planMigration({
        legacy: legacyStateDirectory({ env: {}, home: root }),
        home: join(root, "h"),
      }),
      undefined,
    );
  }));

void test("the preview lists paths and writes nothing", () =>
  sandbox((root) => {
    const legacy = legacyFixture(root);
    const home = join(root, "h");
    const plan = planMigration({ legacy, home });
    const text = describePlan(plan);
    assert.match(text, /copy  journal\.sqlite/u);
    assert.match(text, /copy  sessions\/a\.json/u);
    assert.match(text, /left  runtime\.sock\.lock/u);
    assert.throws(() => readdirSync(home), /ENOENT/u);
  }));

void test("copy and verify yields identical bytes and leaves the old directory untouched", () =>
  sandbox((root) => {
    const legacy = legacyFixture(root);
    const before = readdirSync(legacy, { recursive: true }).toSorted(byName);
    const home = join(root, "h");
    const report = applyMigration(planMigration({ legacy, home }), home);
    assert.deepEqual(
      readFileSync(join(home, "state", "journal.sqlite")),
      readFileSync(join(legacy, "journal.sqlite")),
    );
    assert.equal(mode(join(home, "state", "journal.sqlite")), 0o600);
    assert.deepEqual(readdirSync(legacy, { recursive: true }).toSorted(byName), before);
    assert.deepEqual(
      report.left.map((entry) => entry.path),
      ["runtime-user.token", "runtime.sock.lock"],
    );
    assert.throws(() => planMigration({ legacy, home }), /already migrated/u);
  }));

void test("a live old runtime lock refuses the migration", () =>
  sandbox((root) => {
    const legacy = legacyFixture(root);
    writeFileSync(join(legacy, "runtime.sock.lock"), JSON.stringify({ pid: process.pid }));
    chmodSync(join(legacy, "runtime.sock.lock"), 0o600);
    assert.throws(() => planMigration({ legacy, home: join(root, "h") }), /still owns/u);
  }));
