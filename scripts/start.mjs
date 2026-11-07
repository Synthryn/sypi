#!/usr/bin/env node
// `npm run start [-- <tui options>]`: launches the built TUI with a private per-user state
// directory and the directory npm was invoked from as the workspace. Explicit options win.
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = join(root, "dist", "apps", "tui", "src", "main.js");
if (!existsSync(entry)) {
  console.error("sypi start: dist is missing; run npm run build first");
  process.exit(1);
}

const args = process.argv.slice(2);
const has = (flag) => args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
const launch = [...args];
if (!has("--socket-path")) {
  if (!has("--state-directory")) {
    const state = join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "sypi");
    mkdirSync(state, { recursive: true, mode: 0o700 });
    // The runtime refuses symlinked state paths (macOS /tmp, /var); pass the physical path.
    launch.push("--state-directory", realpathSync(state));
  }
  if (!has("--workspace"))
    launch.push("--workspace", realpathSync(process.env.INIT_CWD ?? process.cwd()));
}

// Run in this process (no wrapper child): the entry starts itself when argv[1] names it.
process.argv = [process.execPath, entry, ...launch];
await import(pathToFileURL(entry).href);
