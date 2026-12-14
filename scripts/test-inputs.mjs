#!/usr/bin/env node
// Writes the reviewed prepared closure that `scripts/test.mjs --external-inputs` accepts for
// runtime tests: node test-inputs.mjs <out.json> [--plugins]. Run from the repository root.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// scripts/test.mjs refuses a larger closure.
const MAX_FILES = 5000;
const SOURCE = /\.(?:[cm]?js|json|d\.ts)$/u;
const ROOT_PACKAGES = ["yaml", "eventsource-parser", "tar", "smol-toml"];
// pnpm hoists nothing, so tar's own dependencies are only reachable beside tar.
const TAR_PACKAGES = ["@isaacs/fs-minipass", "chownr", "minipass", "minizlib", "yallist"];
const PACKED_PLUGINS = ["notifications", "plan", "subagents"];
const WORKFLOW = ".forgejo/workflows/ci.yml";
const PLUGIN_TEST = /--files plugins\/([a-z0-9-]+)\//gu;
const OTHER_TEST = /--files ((?:tests|apps|packages)\/\S+)/gu;
const PLUGIN_IMPORT = /["'](?:\.\.\/)+plugins\/([a-z0-9-]+)\//gu;

// Plugins that the workflow's selected tests load in the test process: those with their own
// tests selected, and those a selected core test imports directly. Every other plugin runs its
// SDK copy only in its own child process, outside the import guard, so walking every plugin's
// copy would overflow the cap. A selected test that reaches another plugin's copy is refused
// by the guard by name, which is how a stale derivation shows up.
function inProcessPlugins() {
  const workflow = readFileSync(WORKFLOW, "utf8");
  const ids = new Set([...workflow.matchAll(PLUGIN_TEST)].map((match) => match[1]));
  for (const [, file] of workflow.matchAll(OTHER_TEST))
    for (const match of readFileSync(file, "utf8").matchAll(PLUGIN_IMPORT)) ids.add(match[1]);
  return ids;
}

const args = process.argv.slice(2);
const out = args.find((arg) => !arg.startsWith("--"));
const withPlugins = args.includes("--plugins");
if (!out || args.some((arg) => arg.startsWith("--") && arg !== "--plugins")) {
  process.stderr.write("usage: node scripts/test-inputs.mjs <out.json> [--plugins]\n");
  process.exit(2);
}

try {
  const files = new Set();
  const add = (path) => files.add(realpathSync(path));
  const collect = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (entry.isFile() && SOURCE.test(entry.name)) add(path);
    }
  };

  add(resolve("node_modules/vitest/dist/index.js"));
  for (const name of ROOT_PACKAGES) collect(realpathSync(resolve("node_modules", name)));
  const tarModules = dirname(realpathSync(resolve("node_modules/tar")));
  for (const name of TAR_PACKAGES) collect(realpathSync(join(tarModules, name)));

  if (withPlugins) {
    const catalog = JSON.parse(readFileSync("catalog/packages.json", "utf8"));
    const inProcess = inProcessPlugins();
    for (const { id, version } of catalog.packages) {
      const plugin = resolve("plugins", id);
      const sdk = join(plugin, "node_modules/sypi");
      const dist = join(plugin, "dist");
      if (existsSync(sdk) !== existsSync(dist)) {
        throw new Error(`plugin ${id} is half-installed: it needs both node_modules/sypi and dist`);
      }
      if (existsSync(sdk)) {
        add(join(sdk, "package.json"));
        if (inProcess.has(id)) {
          collect(join(sdk, "dist/packages/plugin-sdk/src"));
          collect(join(sdk, "dist/packages/protocol/src"));
        }
        collect(dist);
      }
      add(join(plugin, "sypi-plugin.json"));
      add(join(plugin, "plugin-manifest.json"));
      add(resolve(".cache/catalog", `sypi-${id}-${version}.tgz`));
    }
    collect(realpathSync(resolve("plugins/code-intelligence/node_modules/typescript")));
    collect(realpathSync(resolve("plugins/code-intelligence/node_modules/web-tree-sitter")));
    add(resolve("catalog/packages.json"));
    for (const id of PACKED_PLUGINS) add(resolve("plugins", id, `sypi-${id}-0.1.0.tgz`));
  }

  if (files.size > MAX_FILES) {
    throw new Error(
      `closure has ${files.size} files; scripts/test.mjs accepts at most ${MAX_FILES}`,
    );
  }
  const inputs = [...files]
    .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((id) => ({
      id,
      sha256: createHash("sha256").update(readFileSync(id)).digest("hex"),
    }));
  writeFileSync(out, JSON.stringify(inputs));
} catch (error) {
  process.stderr.write(`test-inputs: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
