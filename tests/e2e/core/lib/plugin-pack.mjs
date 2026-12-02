// The product reviews the single .tgz inside a plugin folder; it is gitignored and goes stale when the source changes.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const checked = new Set();

function newest(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(0, ...readdirSync(path).map((name) => newest(join(path, name))));
}

/** Rebuild and pack a plugin folder once per run when its archive is missing or older than its sources. */
export function ensurePacked(dir) {
  if (checked.has(dir)) return;
  checked.add(dir);
  const archive = readdirSync(dir).find((name) => name.endsWith(".tgz"));
  const sources = ["src", "sypi-plugin.json", "package.json"].map((name) => join(dir, name));
  const stale =
    !archive || newest(join(dir, archive)) < Math.max(...sources.filter(existsSync).map(newest));
  if (!stale) return;
  try {
    execFileSync("pnpm", ["run", "build"], { cwd: dir, stdio: "pipe" });
    execFileSync("pnpm", ["run", "pack"], { cwd: dir, stdio: "pipe" });
  } catch (error) {
    throw new Error(
      `plugin archive in ${dir} is stale or missing and rebuilding failed; run: (cd ${dir} && pnpm run build && pnpm run pack)\n${error.stderr ?? error.message}`,
      { cause: error },
    );
  }
}
