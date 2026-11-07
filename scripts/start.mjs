#!/usr/bin/env node
// `npm run start [-- <tui options>]`: launches the built TUI with a private per-user state
// directory and the directory npm was invoked from as the workspace. Explicit options win.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startArguments } from "./start-defaults.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = join(root, "dist", "apps", "tui", "src", "bin.js");
if (!existsSync(entry)) {
  console.error("sypi start: dist is missing; run npm run build first");
  process.exit(1);
}

let launch;
try {
  launch = startArguments(process.argv.slice(2), {
    env: process.env,
    home: homedir(),
    cwd: process.cwd(),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

// Run in this process (no wrapper child): the entry starts itself when argv[1] names it.
process.argv = [process.execPath, entry, ...launch];
await import(pathToFileURL(entry).href);
