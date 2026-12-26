import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * The single SyPi home directory (same rule as scripts/sypi-home.mjs):
 * `SYPI_HOME` when absolute, else `~/.sypi`.
 */
export function sypiHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["SYPI_HOME"];
  return override !== undefined && isAbsolute(override) ? override : join(homedir(), ".sypi");
}

/** Where imported skills are kept; always one of the composer's skill folders. */
export function importedSkillsDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return join(sypiHome(env), "skills");
}
