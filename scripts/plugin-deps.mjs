// The plugin typecheck (plugins/tsconfig.json) resolves each plugin's imports from that plugin's
// own node_modules. Plugins live outside the pnpm workspace, so a checkout has none until each
// plugin is installed, and code-intelligence imports the TypeScript 7 JavaScript API (a dev
// dependency of the plugin), which the root TypeScript does not provide. A full plugin install
// needs the built SyPi package tarball (also a devDependency), so only the runtime dependencies
// and the TypeScript package are installed here, which needs no build.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const TYPECHECK_PLUGINS = ["code-intelligence"];

export function preparePluginDependencies(root = ROOT, plugins = TYPECHECK_PLUGINS) {
  const prepared = [];
  for (const id of plugins) {
    const modules = join(root, "plugins", id, "node_modules");
    const existing = lstatSync(modules, { throwIfNoEntry: false });
    const isLink = existing?.isSymbolicLink() === true;
    // A real directory is the plugin's own full install, which already has these dependencies.
    if (existing && !isLink) continue;
    const { dependencies, devDependencies, optionalDependencies } = JSON.parse(
      readFileSync(join(root, "plugins", id, "package.json"), "utf8"),
    );
    const typescript = devDependencies?.typescript;
    const manifest = JSON.stringify({
      private: true,
      dependencies: typescript ? { ...dependencies, typescript } : dependencies,
      optionalDependencies,
    });
    const target = join(root, ".cache", "plugin-deps", id);
    const manifestPath = join(target, "package.json");
    const installed = join(target, "node_modules");
    const current =
      existsSync(installed) &&
      existsSync(manifestPath) &&
      readFileSync(manifestPath, "utf8") === manifest;
    if (!current) {
      mkdirSync(target, { recursive: true });
      writeFileSync(manifestPath, manifest);
      execFileSync(
        "pnpm",
        ["install", "--ignore-workspace", "--ignore-scripts", "--lockfile=false"],
        { cwd: target, stdio: ["ignore", "ignore", "inherit"] },
      );
    }
    if (!isLink) symlinkSync(installed, modules);
    prepared.push(id);
  }
  return prepared;
}
