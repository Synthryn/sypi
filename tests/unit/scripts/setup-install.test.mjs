import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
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
import { dirname, join } from "node:path";
import test from "node:test";
import { installWorkspace } from "../../../scripts/setup.mjs";

const PIN = { revision: "a".repeat(40) };
const OLD = "b".repeat(40);

function storeDir(root, revision) {
  const dir = join(
    root,
    "node_modules",
    ".pnpm",
    `sytui@file+.cache+sytui+${revision}+packages+sytui-0.0.0.tgz_react@19.3.0`,
    "node_modules",
    "sytui",
  );
  mkdirSync(dir, { recursive: true });
  return dir;
}

function linkSytui(root, revision) {
  const link = join(root, "node_modules", "@synthryn", "sytui");
  mkdirSync(dirname(link), { recursive: true });
  rmSync(link, { force: true });
  symlinkSync(storeDir(root, revision), link);
}

// `pnpm` on PATH is a stub: `script` is its shell body, run in the checkout, and every call is
// logged so a case can tell whether setup installed at all.
function withCheckout(script, run) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-setup-install-")));
  const path = process.env.PATH;
  try {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        dependencies: { "@synthryn/sytui": "x" },
        devDependencies: { "@types/node": "x" },
      }),
    );
    mkdirSync(join(root, "node_modules", "@types", "node"), { recursive: true });
    writeFileSync(
      join(root, "pnpm-lock.yaml"),
      `"@synthryn/sytui":\n  specifier: file:./.cache/sytui/${PIN.revision}/packages/sytui-0.0.0.tgz\n`,
    );
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh\necho "$@" >> "${root}/pnpm.log"\n${script}\n`);
    chmodSync(join(bin, "pnpm"), 0o755);
    process.env.PATH = `${bin}:/bin:/usr/bin`;
    linkSytui(root, OLD);
    run(root);
  } finally {
    process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
  }
}

const RELINK = `mkdir -p node_modules/@synthryn && ln -sfn "$PWD/node_modules/.pnpm/sytui@file+.cache+sytui+${PIN.revision}+packages+sytui-0.0.0.tgz_react@19.3.0/node_modules/sytui" node_modules/@synthryn/sytui`;

void test("a stale SyTUI install is replaced, and an up-to-date one is left alone", () => {
  withCheckout(RELINK, (root) => {
    storeDir(root, PIN.revision);
    assert.equal(installWorkspace(PIN, root), true);
    assert.equal(
      realpathSync(join(root, "node_modules", "@synthryn", "sytui")).includes(PIN.revision),
      true,
    );
    process.env.PATH = "";
    assert.equal(installWorkspace(PIN, root), false);
  });
});

void test("a lockfile that changed since the last install is installed again", () => {
  withCheckout(RELINK, (root) => {
    storeDir(root, PIN.revision);
    assert.equal(installWorkspace(PIN, root), true);
    const lock = join(root, "pnpm-lock.yaml");
    writeFileSync(lock, `${readFileSync(lock, "utf8")}vite:\n  specifier: 8.3.8\n`);
    assert.equal(installWorkspace(PIN, root), true);
    assert.equal(
      readFileSync(join(root, "pnpm.log"), "utf8").split("\n").filter(Boolean).length,
      2,
    );
    assert.equal(installWorkspace(PIN, root), false);
  });
});

void test("an install that leaves the old SyTUI in place fails naming both revisions", () => {
  withCheckout("exit 0", (root) => {
    assert.throws(
      () => installWorkspace(PIN, root),
      new RegExp(`left node_modules on SyTUI ${OLD}, not the pinned ${PIN.revision}`, "u"),
    );
  });
});

void test("a failed install fails instead of leaving the old SyTUI", () => {
  withCheckout("exit 1", (root) => {
    assert.throws(
      () => installWorkspace(PIN, root),
      new RegExp(
        `install --frozen-lockfile failed.*installed: ${OLD}, pinned: ${PIN.revision}`,
        "u",
      ),
    );
  });
});

void test("a lockfile on another SyTUI is refused before installing", () => {
  withCheckout("exit 0", (root) => {
    assert.throws(
      () => installWorkspace({ revision: OLD }, root),
      new RegExp(`pnpm-lock.yaml does not use the pinned SyTUI ${OLD}`, "u"),
    );
    assert.equal(existsSync(join(root, "pnpm.log")), false);
  });
});

void test("a package hoisted by an older install is dropped, and a stranger is refused by name", () => {
  withCheckout(RELINK, (root) => {
    storeDir(root, PIN.revision);
    const modules = join(root, "node_modules");
    const vite = join(modules, ".pnpm", "vite@8.3.8", "node_modules", "vite");
    mkdirSync(vite, { recursive: true });
    symlinkSync(vite, join(modules, "vite"));
    symlinkSync(join(modules, ".pnpm", "gone@1", "node_modules", "gone"), join(modules, "gone"));
    mkdirSync(join(modules, "@acme", "own"), { recursive: true });
    assert.throws(
      () => installWorkspace(PIN, root),
      /pnpm-lock.yaml does not declare: @acme\/own; remove them/u,
    );
    assert.equal(existsSync(join(modules, "vite")), false);
    assert.equal(lstatSync(join(modules, "gone"), { throwIfNoEntry: false }), undefined);
    assert.equal(existsSync(join(modules, "@types", "node")), true);
    rmSync(join(modules, "@acme"), { recursive: true });
    symlinkSync(vite, join(modules, "vite"));
    process.env.PATH = "";
    assert.equal(installWorkspace(PIN, root), false);
    assert.equal(existsSync(join(modules, "vite")), false);
  });
});
