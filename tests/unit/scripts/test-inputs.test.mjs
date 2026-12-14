import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const SCRIPT = new URL("../../../scripts/test-inputs.mjs", import.meta.url).pathname;
const TAR_STORE = "node_modules/.pnpm/tar@7.5.22/node_modules";

// Selects notifications' own tests, which read its packed archive, and a core test that
// imports reader directly and installs reader's catalog archive.
const WORKFLOW = `jobs:
  package:
    steps:
      - run: >-
          node scripts/test.mjs
          --files plugins/notifications/test/policy.test.ts
          --files tests/integration/reader.test.ts
`;

function fixture(plugins) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-test-inputs-"));
  const file = (path, content = "export {};") => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  file("node_modules/vitest/dist/index.js");
  file("node_modules/yaml/index.js");
  file("node_modules/eventsource-parser/dist/index.js");
  file("node_modules/smol-toml/dist/index.js");
  file(".forgejo/workflows/ci.yml", WORKFLOW);
  file(
    "tests/integration/reader.test.ts",
    'import { read } from "../../plugins/reader/src/read.ts";\nresolve(".cache/catalog/sypi-reader-0.1.0.tgz");',
  );
  file(
    "plugins/notifications/test/policy.test.ts",
    'resolve(import.meta.dirname, "../sypi-notifications-0.1.0.tgz");',
  );
  for (const name of ["tar", "@isaacs/fs-minipass", "chownr", "minipass", "minizlib", "yallist"])
    file(`${TAR_STORE}/${name}/index.js`);
  symlinkSync(join(root, TAR_STORE, "tar"), join(root, "node_modules/tar"), "dir");
  for (const [id, { sdk, dist }] of Object.entries(plugins)) {
    file(`plugins/${id}/sypi-plugin.json`, "{}");
    file(`plugins/${id}/plugin-manifest.json`, "{}");
    file(`.cache/catalog/sypi-${id}-0.1.0.tgz`, "archive");
    if (sdk) {
      file(`plugins/${id}/node_modules/sypi/package.json`, "{}");
      file(`plugins/${id}/node_modules/sypi/dist/packages/plugin-sdk/src/host.js`);
      file(`plugins/${id}/node_modules/sypi/dist/packages/protocol/src/rpc-envelope.js`);
    }
    if (dist) file(`plugins/${id}/dist/main.js`);
  }
  file(
    "catalog/packages.json",
    JSON.stringify({ packages: Object.keys(plugins).map((id) => ({ id, version: "0.1.0" })) }),
  );
  file("plugins/code-intelligence/node_modules/typescript/lib/typescript.js");
  file("plugins/code-intelligence/node_modules/web-tree-sitter/web-tree-sitter.js");
  file("plugins/notifications/sypi-notifications-0.1.0.tgz", "archive");
  return { root, file };
}

function run(root, ...args) {
  return spawnSync(process.execPath, [SCRIPT, join(root, "out.json"), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
  });
}

void test("records canonical tar dependencies and installed plugins only", () => {
  const { root } = fixture({
    notifications: { sdk: true, dist: true },
    reader: { sdk: true, dist: true },
    goal: { sdk: true, dist: true },
    stats: { sdk: false, dist: false },
  });
  try {
    const result = run(root, "--plugins");
    assert.equal(result.status, 0, result.stderr);
    const ids = JSON.parse(readFileSync(join(root, "out.json"), "utf8")).map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length);
    for (const name of ["tar", "@isaacs/fs-minipass", "yallist"])
      assert.ok(ids.includes(join(root, TAR_STORE, name, "index.js")), name);
    assert.ok(!ids.some((id) => id.startsWith(join(root, "node_modules/tar/"))));
    assert.ok(ids.includes(join(root, "plugins/notifications/dist/main.js")));
    assert.ok(
      ids.includes(
        join(root, "plugins/notifications/node_modules/sypi/dist/packages/plugin-sdk/src/host.js"),
      ),
    );
    assert.ok(!ids.some((id) => id.startsWith(join(root, "plugins/stats/node_modules"))));
    assert.ok(ids.includes(join(root, "node_modules/smol-toml/dist/index.js")));
    assert.ok(
      ids.includes(
        join(root, "plugins/code-intelligence/node_modules/web-tree-sitter/web-tree-sitter.js"),
      ),
    );
    const sdkOf = (id) => join(root, `plugins/${id}/node_modules/sypi/dist/packages`);
    assert.ok(ids.includes(join(sdkOf("reader"), "protocol/src/rpc-envelope.js")));
    // goal has no selected test, so only its child-process files are pinned.
    assert.ok(!ids.some((id) => id.startsWith(sdkOf("goal"))));
    assert.ok(ids.includes(join(root, "plugins/goal/dist/main.js")));
    assert.ok(ids.includes(join(root, "plugins/goal/node_modules/sypi/package.json")));
    assert.ok(ids.includes(join(root, ".cache/catalog/sypi-goal-0.1.0.tgz")));
    assert.ok(ids.includes(join(root, ".cache/catalog/sypi-stats-0.1.0.tgz")));
    assert.ok(ids.includes(join(root, "plugins/notifications/sypi-notifications-0.1.0.tgz")));

    const npmOnly = run(root);
    assert.equal(npmOnly.status, 0, npmOnly.stderr);
    const npmIds = JSON.parse(readFileSync(join(root, "out.json"), "utf8")).map(({ id }) => id);
    assert.ok(npmIds.includes(join(root, TAR_STORE, "minipass/index.js")));
    assert.ok(!npmIds.some((id) => id.includes("/plugins/")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("refuses a half-installed catalog plugin", () => {
  for (const [state, missing] of [
    [{ sdk: true, dist: false }, "dist missing"],
    [{ sdk: false, dist: true }, "SDK missing"],
  ]) {
    const { root } = fixture({ goal: state });
    try {
      const result = run(root, "--plugins");
      assert.equal(result.status, 1, missing);
      assert.match(result.stderr, /plugin goal is half-installed/u, missing);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

void test("refuses when a selected test reads a plugin archive that was not packed", () => {
  const { root } = fixture({ notifications: { sdk: true, dist: true } });
  try {
    rmSync(join(root, "plugins/notifications/sypi-notifications-0.1.0.tgz"));
    const result = run(root, "--plugins");
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /a selected test reads \S+\/plugins\/notifications\/sypi-notifications-0\.1\.0\.tgz; pack plugins\/notifications before this step/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("fails loudly over the runner's 5000-identity cap", () => {
  const { root, file } = fixture({});
  try {
    for (let index = 0; index < 5000; index++) file(`node_modules/yaml/dist/${index}.js`);
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /closure has 50\d\d files; scripts\/test\.mjs accepts at most 5000/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
