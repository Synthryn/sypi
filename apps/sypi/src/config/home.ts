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
