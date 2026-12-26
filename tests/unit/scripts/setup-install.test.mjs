import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installWorkspace, useLocalSytui } from "../../../scripts/setup.mjs";

// `pnpm` on PATH is a stub: `script` is its shell body, run in the checkout, and every call is
// logged so a case can tell how setup installed.
function withCheckout(script, run) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-setup-install-")));
  const path = process.env.PATH;
  try {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        dependencies: { "@synthryn/sytui": "1.0.0" },
        devDependencies: { "@types/node": "x" },
      }),
    );
    mkdirSync(join(root, "node_modules", "@types", "node"), { recursive: true });
    const installed = join(root, "node_modules", ".pnpm", "sytui@1.0.0", "node_modules", "sytui");
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, "index.js"), "published");
    mkdirSync(join(root, "node_modules", "@synthryn"));
    symlinkSync(installed, join(root, "node_modules", "@synthryn", "sytui"));
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh\necho "$@" >> "${root}/pnpm.log"\n${script}\n`);
    chmodSync(join(bin, "pnpm"), 0o755);
    process.env.PATH = `${bin}:/bin:/usr/bin`;
    run(root, installed);
  } finally {
    process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
  }
}

function localBundle(root) {
  const source = join(root, "source", "package");
  const bundle = join(root, "bundle");
  mkdirSync(source, { recursive: true });
  mkdirSync(join(bundle, "packages"), { recursive: true });
  writeFileSync(join(source, "index.js"), "local");
  execFileSync("tar", [
    "-czf",
    join(bundle, "packages", "sytui-1.0.0.tgz"),
    "-C",
    join(root, "source"),
    "package",
  ]);
  return bundle;
}

const installs = (root) => readFileSync(join(root, "pnpm.log"), "utf8").trim().split("\n");

void test("a local build replaces the installed SyTUI until the next plain install", () => {
  const restore = `d=node_modules/.pnpm/sytui@1.0.0/node_modules/sytui; [ -d $d ] || { mkdir $d; printf published > $d/index.js; }`;
  withCheckout(restore, (root, installed) => {
    const shared = join(root, "global-store-copy");
    linkSync(join(installed, "index.js"), shared);

    useLocalSytui(localBundle(root), root);
    assert.equal(readFileSync(join(installed, "index.js"), "utf8"), "local");
    assert.equal(readFileSync(shared, "utf8"), "published", "a hard-linked file was written to");

    installWorkspace(root);
    installWorkspace(root);
    assert.equal(readFileSync(join(installed, "index.js"), "utf8"), "published");
    assert.deepEqual(installs(root), [
      "install --frozen-lockfile --ignore-scripts --force",
      "install --frozen-lockfile --ignore-scripts",
    ]);
  });
});

void test("a local build with its own binary is not shadowed by the published platform package", () => {
  withCheckout("exit 0", (root, installed) => {
    const native = join(
      root,
      "node_modules/.pnpm/@synthryn+sytui-darwin-arm64@1.0.0/node_modules/@synthryn/sytui-darwin-arm64",
    );
    mkdirSync(native, { recursive: true });
    writeFileSync(join(native, "package.json"), "{}");

    useLocalSytui(localBundle(root), root);
    assert.equal(
      existsSync(native),
      true,
      "a build without a binary still needs the published one",
    );

    mkdirSync(join(root, "source", "package", "dist", "native"), { recursive: true });
    useLocalSytui(localBundle(root), root);
    assert.equal(existsSync(native), false);
    assert.equal(existsSync(join(installed, "dist", "native")), true);
  });
});

void test("a SyTUI linked from outside the pnpm store is never deleted", () => {
  withCheckout("exit 0", (root) => {
    const checkout = join(root, "checkout");
    mkdirSync(checkout);
    writeFileSync(join(checkout, "index.js"), "mine");
    const link = join(root, "node_modules", "@synthryn", "sytui");
    rmSync(link);
    symlinkSync(checkout, link);
    assert.throws(() => useLocalSytui(localBundle(root), root), /outside node_modules\/\.pnpm/u);
    assert.equal(readFileSync(join(checkout, "index.js"), "utf8"), "mine");
  });
});

void test("a failed install fails setup", () => {
  withCheckout("exit 1", (root) => {
    assert.throws(() => installWorkspace(root), /pnpm install --frozen-lockfile/u);
  });
});

void test("a package hoisted by an older install is dropped, and a stranger is refused by name", () => {
  withCheckout("exit 0", (root) => {
    const modules = join(root, "node_modules");
    const vite = join(modules, ".pnpm", "vite@8.3.8", "node_modules", "vite");
    mkdirSync(vite, { recursive: true });
    symlinkSync(vite, join(modules, "vite"));
    symlinkSync(join(modules, ".pnpm", "gone@1", "node_modules", "gone"), join(modules, "gone"));
    mkdirSync(join(modules, "@acme", "own"), { recursive: true });
    assert.throws(
      () => installWorkspace(root),
      /pnpm-lock.yaml does not declare: @acme\/own; remove them/u,
    );
    assert.equal(existsSync(join(modules, "vite")), false);
    assert.equal(lstatSync(join(modules, "gone"), { throwIfNoEntry: false }), undefined);
    assert.equal(existsSync(join(modules, "@types", "node")), true);
  });
});
