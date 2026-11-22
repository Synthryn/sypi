#!/usr/bin/env node
// `pnpm run start [-- <tui options>]`: launches the built TUI with a private per-user state
// directory and the directory pnpm was invoked from as the workspace. Explicit options win.
// `pnpm run start:next [-- <options>]` (`--next`) launches the new client, which applies the
// same defaults itself.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startArguments } from "./start-defaults.mjs";
import {
  applyMigration,
  describePlan,
  legacyStateDirectory,
  planMigration,
  resolveHome,
} from "./sypi-home.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const next = process.argv[2] === "--next";
const entry = next
  ? join(root, "apps", "sypi", "dist", "apps", "sypi", "src", "main.js")
  : join(root, "dist", "apps", "tui", "src", "bin.js");

// `--migrate-state` copies the legacy XDG state directory into the SyPi home (`--dry-run` only
// previews). Without it, a first run that finds legacy state shows the preview and asks.
const own = new Set(["--migrate-state", "--dry-run"]);
const forwarded = process.argv.slice(2).filter((arg) => !own.has(arg));
const explicit = process.argv.includes("--migrate-state");
const dryRun = process.argv.includes("--dry-run");
const location = { env: process.env, home: homedir() };
const sypiHome = resolveHome(location);

async function migrate() {
  const plan = planMigration({ legacy: legacyStateDirectory(location), home: sypiHome });
  if (!plan) return console.log("sypi start: no legacy state directory to migrate");
  console.log(describePlan(plan));
  if (dryRun) return;
  const report = applyMigration(plan, sypiHome);
  console.log(
    `Migrated and verified ${report.copied.length} file(s); ${report.left.length} left behind.`,
  );
}

try {
  if (explicit) {
    await migrate();
    if (dryRun || forwarded.length === 0) process.exit(0);
  } else if (!forwarded.includes("--state-directory") && !forwarded.includes("--socket-path")) {
    const plan = planMigrationQuietly();
    if (plan) {
      console.log(describePlan(plan));
      if (process.stdin.isTTY) {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question("Copy this state into the SyPi home now? [y/N] ");
        rl.close();
        if (/^y(es)?$/iu.test(answer.trim())) {
          const report = applyMigration(plan, sypiHome);
          console.log(`Migrated and verified ${report.copied.length} file(s).`);
        }
      } else console.log("Run `pnpm run start -- --migrate-state` to copy it.");
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

// The first-run prompt only applies while the home has no state; refusals show up on the explicit command.
function planMigrationQuietly() {
  try {
    return planMigration({ legacy: legacyStateDirectory(location), home: sypiHome });
  } catch {
    return undefined;
  }
}

if (!existsSync(entry)) {
  console.error("sypi start: dist is missing; run pnpm run build first");
  process.exit(1);
}

let launch;
try {
  // pnpm 12 forwards the `--` of `pnpm run start -- <options>` literally.
  const options = forwarded.filter((arg) => arg !== "--next");
  if (options[0] === "--") options.shift();
  launch = next
    ? options
    : startArguments(options, {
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
