#!/usr/bin/env node
// Everything the plugin application tests read: the built SyPi package, the official catalog
// archives, and the archive next to each plugin. Run `pnpm run setup` first.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pnpm } from "./plugin-deps.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: "inherit" });
const catalog = JSON.parse(readFileSync(join(root, "catalog/packages.json"), "utf8"));

run(process.execPath, ["scripts/build.mjs"]);
// Installs and builds every plugin against that package. --stale: a package under edit is listed, not fatal.
run(process.execPath, ["scripts/catalog.mjs", "--stale"]);
for (const { id } of catalog.packages)
  pnpm(["run", "pack"], { cwd: join(root, "plugins", id), stdio: "inherit" });
