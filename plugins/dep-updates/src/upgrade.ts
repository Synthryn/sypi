import type { EcosystemScan } from "./scan.ts";
import { Refusal } from "./jobs.ts";
import type { Outdated } from "./parse.ts";

const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+~-]*$/u;
const NAME = /^[@A-Za-z0-9][\w@./+~-]*$/u;

/** The version an upgrade moves to: `latest`, `wanted` (what the manifest allows) or an exact version. */
export function targetVersion(item: Outdated, to: string): string {
  const version = to === "latest" ? item.latest : to === "wanted" ? item.wanted || item.latest : to;
  if (!VERSION.test(version)) throw new Refusal(`"${to}" is not a version.`);
  return version;
}

/**
 * The command that moves one package to `version`, in the package manager the scan used. A name from the
 * scan is checked once more: it ends up as one argument of a real command.
 */
export function upgradeArgv(
  scan: EcosystemScan,
  item: Outdated,
  version: string,
  wanted: boolean,
): string[] {
  if (!NAME.test(item.name)) throw new Refusal(`"${item.name}" is not a package name.`);
  const at = `${item.name}@${version}`;
  const dev = item.kind === "dev";
  switch (scan.id) {
    case "node":
      return scan.manager === "npm"
        ? ["npm", "install", ...(dev ? ["-D"] : []), at]
        : [scan.manager, "add", ...(dev ? ["-D"] : []), at];
    case "cargo":
      // `cargo update` moves Cargo.lock within the manifest's range; a newer major needs the manifest edited.
      return wanted
        ? ["cargo", "update", "-p", item.name]
        : ["cargo", "add", ...(dev ? ["--dev"] : item.kind === "build" ? ["--build"] : []), at];
    case "python":
      return [...scan.command, "install", `${item.name}==${version}`];
    case "go":
      return ["go", "get", at];
  }
}
