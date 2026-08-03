/**
 * Point an installed harness at this checkout, so an extension edit is live at
 * the next session instead of after a push. The host records a local source as
 * a path and resolves the extension list from it at load time — nothing is
 * copied, so there is no second step to remember and nothing to keep in sync.
 *
 * Usage: `npm run dev:install`, and `npm run dev:install -- --remove` to undo.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostCommand } from "../packages/coding-agent/src/core/paths.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSIONS_PACKAGE = join(ROOT, "extensions");

function main(): void {
  const remove = process.argv.includes("--remove");
  const host = hostCommand();
  const verb = remove ? "remove" : "install";
  const result = spawnSync(host, [verb, EXTENSIONS_PACKAGE], { stdio: "inherit" });

  if (result.error !== undefined && (result.error as NodeJS.ErrnoException).code === "ENOENT") {
    console.error(`dev: no ${host} on PATH - install the harness first, then re-run this`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`dev: ${host} ${verb} exited ${result.status ?? "on a signal"}`);
    process.exit(result.status ?? 1);
  }
  console.log(
    remove
      ? `dev: removed ${EXTENSIONS_PACKAGE} - the harness is back on whatever else it has installed`
      : `dev: ${host} now loads extensions from ${EXTENSIONS_PACKAGE} - edit, restart a session, see the edit`,
  );
}

main();
