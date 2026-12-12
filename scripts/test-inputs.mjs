#!/usr/bin/env node
// Writes the reviewed prepared closure that `scripts/test.mjs --external-inputs` accepts for
// runtime tests: node test-inputs.mjs <out.json> [--plugins]. Run from the repository root.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// scripts/test.mjs refuses a larger closure.
const MAX_FILES = 5000;
const SOURCE = /\.(?:[cm]?js|json|d\.ts)$/u;
const ROOT_PACKAGES = ["yaml", "eventsource-parser", "tar"];
// pnpm hoists nothing, so tar's own dependencies are only reachable beside tar.
const TAR_PACKAGES = ["@isaacs/fs-minipass", "chownr", "minipass", "minizlib", "yallist"];
const PACKED_PLUGINS = ["notifications", "plan", "subagents"];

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
    for (const { id, version } of catalog.packages) {
      const plugin = resolve("plugins", id);
      const sdk = join(plugin, "node_modules/sypi");
      const dist = join(plugin, "dist");
      if (existsSync(sdk) !== existsSync(dist)) {
        throw new Error(`plugin ${id} is half-installed: it needs both node_modules/sypi and dist`);
      }
      if (existsSync(sdk)) {
        add(join(sdk, "package.json"));
        collect(join(sdk, "dist/packages/plugin-sdk/src"));
        collect(join(sdk, "dist/packages/protocol/src"));
        collect(dist);
      }
      add(join(plugin, "sypi-plugin.json"));
      add(join(plugin, "plugin-manifest.json"));
      add(resolve(".cache/catalog", `sypi-${id}-${version}.tgz`));
    }
    collect(realpathSync(resolve("plugins/code-intelligence/node_modules/typescript")));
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
