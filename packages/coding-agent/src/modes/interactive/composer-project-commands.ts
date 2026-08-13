import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface ComposerShellCommand {
  readonly command: string;
  readonly label: string;
  readonly description: string;
}

const SCRIPT_PRIORITY = ["check", "test", "lint", "format", "fmt", "build", "dev", "start"];

function readPackage(cwd: string): Readonly<Record<string, unknown>> | undefined {
  const manifestPath = join(cwd, "package.json");
  if (!existsSync(manifestPath)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  return isRecord(parsed) ? parsed : undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageManager(cwd: string, manifest: Readonly<Record<string, unknown>>): string {
  const declared = manifest["packageManager"];
  if (typeof declared === "string") {
    const name = declared.split("@")[0];
    if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") return name;
  }
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  if (existsSync(join(cwd, "bun.lock")) || existsSync(join(cwd, "bun.lockb"))) return "bun";
  return "npm";
}

function scriptCommand(manager: string, name: string): string {
  if (manager === "npm") return name === "test" ? "npm test" : `npm run ${name}`;
  if (manager === "yarn") return `yarn ${name}`;
  return `${manager} run ${name}`;
}

/** Discover package scripts without executing a package manager or creating project state. */
export function discoverComposerShellCommands(cwd: string): readonly ComposerShellCommand[] {
  const manifest = readPackage(cwd);
  if (manifest === undefined) return [];
  const rawScripts = manifest["scripts"];
  if (typeof rawScripts !== "object" || rawScripts === null || Array.isArray(rawScripts)) return [];

  const scripts = Object.entries(rawScripts)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .toSorted(([left], [right]) => {
      const leftPriority = SCRIPT_PRIORITY.indexOf(left);
      const rightPriority = SCRIPT_PRIORITY.indexOf(right);
      if (leftPriority !== -1 || rightPriority !== -1) {
        if (leftPriority === -1) return 1;
        if (rightPriority === -1) return -1;
        return leftPriority - rightPriority;
      }
      return left.localeCompare(right);
    });
  const manager = packageManager(cwd, manifest);
  return scripts.map(([name]) => ({
    command: scriptCommand(manager, name),
    label: name,
    description: `project script · ${scriptCommand(manager, name)}`,
  }));
}
