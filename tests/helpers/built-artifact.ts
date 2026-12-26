import { existsSync } from "node:fs";

/** The path of a built archive a plugin test installs, or one line that says how to build it. */
export function builtArtifact(path: string): string {
  if (!existsSync(path))
    throw new Error(`${path} is missing: run \`pnpm run prepare:plugin-tests\``);
  return path;
}
