/** jardopi CLI entry — install / uninstall / sync / list (PLAN Part 4, X2‴). */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installCommand } from "./install.ts";
import { listCommand } from "./list.ts";
import { resolveEnv } from "./lib.ts";
import { syncCommand } from "./sync.ts";
import { uninstallCommand } from "./uninstall.ts";

const USAGE = `jardopi — personal Pi setup manager

Usage:
  jardopi install [ext] [-y]   install ready extensions (checklist) or one extension
  jardopi uninstall [ext] [-y] remove all jardopi extensions or one extension
  jardopi sync [--no-pull]     converge this machine to the remote ready catalog
  jardopi list                 show installed vs available vs ignored
`;

export async function main(argv: readonly string[]): Promise<number> {
  const flags = new Set(argv.filter((arg) => arg.startsWith("-")));
  const positional = argv.filter((arg) => !arg.startsWith("-"));
  const command = positional[0];
  const target = positional[1];
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const env = resolveEnv(repoRoot, flags);

  try {
    switch (command) {
      case "install":
        return await installCommand(env, target);
      case "uninstall":
        return await uninstallCommand(env, target);
      case "sync":
        return await syncCommand(env, { pull: !flags.has("--no-pull") });
      case "list":
        return listCommand(env);
      case undefined:
      case "help":
        console.log(USAGE);
        return 0;
      default:
        console.error(`jardopi: unknown command "${command}"\n`);
        console.log(USAGE);
        return 1;
    }
  } catch (error) {
    console.error(
      `jardopi ${command ?? ""}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
