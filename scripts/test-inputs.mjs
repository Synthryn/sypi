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
const WORKFLOW = ".forgejo/workflows/ci.yml";
const PLUGIN_TEST = /--files plugins\/([a-z0-9-]+)\//gu;
const SELECTED_TEST = /--files ((?:tests|apps|packages|plugins)\/\S+)/gu;
const PLUGIN_IMPORT = /["'](?:\.\.\/)+plugins\/([a-z0-9-]+)\//gu;
// A plugin's own pack output; catalog archives under .cache/catalog are pinned for every plugin.
const PLUGIN_ARCHIVE =
  /(?<!\.cache\/catalog\/)sypi-([a-z0-9-]+)-(?:\d[\w.-]*|\$\{version\(\)\})\.tgz/gu;

// Plugins that the workflow's selected tests load in the test process: those with their own
// tests selected, and those a selected test imports directly. Every other plugin runs its
// SDK copy only in its own child process, outside the import guard, so walking every plugin's
// copy would overflow the cap. A selected test that reaches another plugin's copy is refused
// by the guard by name, which is how a stale derivation shows up. `packed` holds the plugins
// whose packed archive a selected test reads; the workflow must pack them before this runs.
function selectedPlugins() {
  const workflow = readFileSync(WORKFLOW, "utf8");
  const inProcess = new Set([...workflow.matchAll(PLUGIN_TEST)].map((match) => match[1]));
  const packed = new Set();
  for (const [, file] of workflow.matchAll(SELECTED_TEST)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(PLUGIN_IMPORT)) inProcess.add(match[1]);
    for (const match of source.matchAll(PLUGIN_ARCHIVE)) packed.add(match[1]);
  }
  return { inProcess, packed };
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

  if (withPlugins) {
    const catalog = JSON.parse(readFileSync("catalog/packages.json", "utf8"));
    const { inProcess, packed } = selectedPlugins();
    const versions = new Map(catalog.packages.map((entry) => [entry.id, entry.version]));
    for (const { id, version } of catalog.packages) {
      const plugin = resolve("plugins", id);
      const sdk = join(plugin, "node_modules/@synthryn/sypi");
      const dist = join(plugin, "dist");
      if (existsSync(sdk) !== existsSync(dist)) {
        throw new Error(
          `plugin ${id} is half-installed: it needs both node_modules/@synthryn/sypi and dist`,
        );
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
    const typescript = realpathSync(resolve("plugins/code-intelligence/node_modules/typescript"));
    collect(typescript);
    // The native compiler of this platform sits beside it and is an executable, not a source file.
    const native = join(dirname(typescript), "@typescript");
    if (existsSync(native))
      for (const { name } of readdirSync(native, { withFileTypes: true })) {
        const platform = join(native, name);
        collect(platform);
        if (existsSync(join(platform, "lib", "tsc"))) add(join(platform, "lib", "tsc"));
      }
    collect(realpathSync(resolve("plugins/code-intelligence/node_modules/web-tree-sitter")));
    add(resolve("catalog/packages.json"));
    for (const id of packed) {
      const archive = resolve("plugins", id, `sypi-${id}-${versions.get(id)}.tgz`);
      if (!existsSync(archive)) {
        throw new Error(`a selected test reads ${archive}; pack plugins/${id} before this step`);
      }
      add(archive);
    }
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
