import assert from "node:assert/strict";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { preparePluginDependencies } from "../../../scripts/plugin-deps.mjs";

const PLUGIN = {
  name: "@synthryn/sypi-fixture",
  optionalDependencies: { "web-tree-sitter": "0.25.10" },
  devDependencies: {
    "@synthryn/sypi": "file:../../.cache/package/synthryn-sypi-0.5.0.tgz",
    typescript: "7.1.2",
  },
};
const INSTALLED_MANIFEST = JSON.stringify({
  private: true,
  dependencies: { typescript: PLUGIN.devDependencies.typescript },
  optionalDependencies: PLUGIN.optionalDependencies,
});

function withCheckout(run) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-plugin-deps-")));
  const path = process.env.PATH;
  try {
    mkdirSync(join(root, "plugins", "fixture"), { recursive: true });
    writeFileSync(join(root, "plugins", "fixture", "package.json"), JSON.stringify(PLUGIN));
    // Any install attempt fails: these cases must be served without running the package manager.
    process.env.PATH = "";
    run(root);
  } finally {
    process.env.PATH = path;
    rmSync(root, { recursive: true, force: true });
  }
}

function seedInstall(root, manifest) {
  const target = join(root, ".cache", "plugin-deps", "fixture");
  mkdirSync(join(target, "node_modules", "typescript"), { recursive: true });
  writeFileSync(join(target, "package.json"), manifest);
  return join(target, "node_modules");
}

void test("a plugin's own full install is left alone", () => {
  withCheckout((root) => {
    const modules = join(root, "plugins", "fixture", "node_modules");
    mkdirSync(modules);
    assert.deepEqual(preparePluginDependencies(root, ["fixture"]), []);
    assert.equal(lstatSync(modules).isDirectory(), true);
  });
});

void test("an unchanged dependency install is linked again without reinstalling", () => {
  withCheckout((root) => {
    const installed = seedInstall(root, INSTALLED_MANIFEST);
    assert.deepEqual(preparePluginDependencies(root, ["fixture"]), ["fixture"]);
    const modules = join(root, "plugins", "fixture", "node_modules");
    assert.equal(readlinkSync(modules), installed);
    assert.deepEqual(preparePluginDependencies(root, ["fixture"]), ["fixture"]);
    assert.equal(readlinkSync(modules), installed);
  });
});

void test("changed plugin dependencies are reinstalled and never sent the devDependencies", () => {
  withCheckout((root) => {
    const installed = seedInstall(root, JSON.stringify({ private: true, dependencies: {} }));
    symlinkSync(installed, join(root, "plugins", "fixture", "node_modules"));
    assert.throws(() => preparePluginDependencies(root, ["fixture"]), /ENOENT/u);
    const written = JSON.parse(
      readFileSync(join(root, ".cache", "plugin-deps", "fixture", "package.json"), "utf8"),
    );
    assert.deepEqual(written, JSON.parse(INSTALLED_MANIFEST));
  });
});
