import { chmodSync, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

function nodePtySpawnHelper(): string | undefined {
  if (process.platform === "win32") return undefined;
  const packageRoot = join(dirname(require.resolve("node-pty")), "..");
  const candidates = [
    join(packageRoot, "build", "Release", "spawn-helper"),
    join(packageRoot, "build", "Debug", "spawn-helper"),
    join(packageRoot, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

export function ensurePtyHelperExecutable(helperPath = nodePtySpawnHelper()): void {
  if (helperPath === undefined) return;
  const mode = statSync(helperPath).mode;
  if ((mode & 0o100) === 0) chmodSync(helperPath, mode | 0o100);
}
