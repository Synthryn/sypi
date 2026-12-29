// Plugins live outside the pnpm workspace, so the plugin typecheck finds no node_modules in a fresh
// checkout. A full plugin install needs the built SyPi tarball, so only the runtime dependencies and
// the plugin's own TypeScript (code-intelligence imports the TypeScript 7 API) are installed here.

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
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

// `pnpm` is a `.cmd` file on Windows, which only a shell starts. A shell quotes nothing, so every
// argument is this repo's own and holds no path or space: folders go in `cwd`.
export const needsShell = (command) => command === "pnpm" && process.platform === "win32";
export const pnpm = (args, options) =>
  execFileSync("pnpm", args, { ...options, shell: needsShell("pnpm") });

export const TYPECHECK_PLUGINS = ["code-intelligence"];

// Every plugin installs from the one lockfile in scripts/plugin-lock, so a package listed there whose
// contents changed after it was recorded is refused. The install is not frozen, so a package the
// lock lacks is still installed: a plugin names only some of the listed packages, and the host
// archive, which differs with each build, brings dependencies of its own. Returns the arguments for
// pnpm.
export function pluginInstall(cwd) {
  copyFileSync(join(ROOT, "scripts", "plugin-lock", "pnpm-lock.yaml"), join(cwd, "pnpm-lock.yaml"));
  return ["install", "--ignore-workspace", "--ignore-scripts", "--no-frozen-lockfile"];
}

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
      pnpm(pluginInstall(target), { cwd: target, stdio: ["ignore", "ignore", "inherit"] });
    }
    // A junction needs no privilege on Windows; other systems ignore the type.
    if (!isLink) symlinkSync(installed, modules, "junction");
    prepared.push(id);
  }
  return prepared;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ids = process.argv.slice(2);
  if (ids.length === 0) throw new Error("usage: node scripts/plugin-deps.mjs <plugin id>...");
  for (const id of ids) {
    const cwd = join(ROOT, "plugins", id);
    pnpm(pluginInstall(cwd), { cwd, stdio: "inherit" });
  }
}
