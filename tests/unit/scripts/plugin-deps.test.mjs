import assert from "node:assert/strict";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseAllDocuments } from "yaml";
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

// A package the lockfile does not hold installs unchecked, whatever the registry serves that day.
void test("the plugin lockfile holds each package a plugin installs", () => {
  const repository = new URL("../../../", import.meta.url);
  const read = (path) => readFileSync(new URL(path, repository), "utf8");
  const lock = parseAllDocuments(read("scripts/plugin-lock/pnpm-lock.yaml")).at(-1).toJS();
  const missing = [];
  for (const entry of readdirSync(new URL("plugins/", repository), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = `plugins/${entry.name}/package.json`;
    const { dependencies, devDependencies, optionalDependencies } = JSON.parse(read(path));
    for (const [name, spec] of Object.entries({
      ...dependencies,
      ...devDependencies,
      ...optionalDependencies,
    }))
      if (!spec.startsWith("file:") && !lock.packages[`${name}@${spec}`]?.resolution.integrity)
        missing.push(`${path}: ${name} ${spec}`);
  }
  assert.deepEqual(missing, []);
});
