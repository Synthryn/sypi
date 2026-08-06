/**
 * ext-create — scaffold a minimal sypi extension package from the official
 * template.
 *
 * Usage:
 *   npm run ext:create -- <name> [target]
 *   npx tsx scripts/ext-create.ts <name> [target]
 *
 * Copies packages/coding-agent/examples/extensions/ext-template into
 * ./<name>/ (or <target>), replaces the {{name}} and {{command}} placeholders,
 * validates the package name, and prints next steps.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE_DIR = join(
  ROOT,
  "packages",
  "coding-agent",
  "examples",
  "extensions",
  "ext-template",
);

const MAX_NAME_LENGTH = 214;
const RESERVED_NAMES = new Set(["node_modules", "favicon.ico"]);
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u;

export interface ScaffoldReport {
  name: string;
  command: string;
  target: string;
  files: string[];
}

/** Validate a package name. Returns an error message, or undefined when valid. */
export function validateExtensionName(name: string): string | undefined {
  if (name.length === 0) return "name is empty";
  if (name.length > MAX_NAME_LENGTH) {
    return `name is longer than ${MAX_NAME_LENGTH} characters`;
  }
  if (name.includes("@") || name.includes("/")) {
    return "scoped names are not supported — use an unscoped lowercase name";
  }
  if (name.startsWith(".") || name.startsWith("_")) {
    return 'name must not start with "." or "_"';
  }
  if (RESERVED_NAMES.has(name)) return `"${name}" is a reserved npm name`;
  if (!NAME_PATTERN.test(name)) {
    return "name must be lowercase and contain only letters, digits, hyphens, dots, and underscores";
  }
  return undefined;
}

function toCommandStem(value: string): string {
  return value.replace(/[^a-z0-9]+/gu, "_").replace(/^_+|_+$/gu, "");
}

/** Derive the slash command name from the package name. */
export function commandNameFromPackage(name: string): string {
  const command = toCommandStem(name.replace(/^sypi-/u, "")) || toCommandStem(name);
  return /^[a-z]/u.test(command) ? command : `ext_${command}`;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

/** Copy the template into `target`, replacing the {{name}} and {{command}} placeholders. */
export function scaffoldExtension(name: string, target: string): ScaffoldReport {
  const problem = validateExtensionName(name);
  if (problem !== undefined) throw new Error(`invalid extension name: ${problem}`);
  if (!existsSync(TEMPLATE_DIR)) throw new Error(`template not found: ${TEMPLATE_DIR}`);
  if (existsSync(target) && readdirSync(target).length > 0) {
    throw new Error(`target directory is not empty: ${target}`);
  }
  mkdirSync(target, { recursive: true });
  const command = commandNameFromPackage(name);
  const files: string[] = [];
  for (const source of walk(TEMPLATE_DIR)) {
    const relPath = relative(TEMPLATE_DIR, source);
    const destination = join(target, relPath);
    mkdirSync(dirname(destination), { recursive: true });
    const content = readFileSync(source, "utf8")
      .replaceAll("{{name}}", name)
      .replaceAll("{{command}}", command);
    writeFileSync(destination, content);
    // The install script ships executable so a scaffolded package can be
    // installed straight from a clone with ./install.sh.
    if (relPath === "install.sh") chmodSync(destination, 0o755);
    files.push(relPath);
  }
  return { name, command, target, files };
}

function usage(): string {
  return [
    "usage: tsx scripts/ext-create.ts <name> [target]",
    "",
    "Scaffold a minimal sypi extension package into ./<name>/ (or <target>).",
    "",
    "  <name>    npm package name — lowercase, unscoped, valid npm naming rules",
    "  <target>  destination directory (default: ./<name>)",
    "",
  ].join("\n");
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage());
    process.exit(0);
  }
  const name = args[0] ?? "";
  if (name === "") {
    console.error(usage());
    process.exit(1);
  }
  const problem = validateExtensionName(name);
  if (problem !== undefined) {
    console.error(`ext: cannot scaffold "${name}" — ${problem}`);
    process.exit(1);
  }
  const target = args[1] === undefined ? resolve(name) : resolve(args[1]);
  let report: ScaffoldReport;
  try {
    report = scaffoldExtension(name, target);
  } catch (error) {
    console.error(`ext: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  console.log(`ext: created ${report.target}`);
  for (const file of report.files.toSorted()) {
    console.log(`ext:   ${join(report.target, file)}`);
  }
  console.log("ext: next steps");
  console.log(`  cd ${report.target}`);
  console.log("  npm install");
  console.log("  sypi --extension ./index.ts");
  console.log("  publish guide: https://jardo5.github.io/sypi/reference/authoring-extensions/");
}

if (import.meta.main) {
  main();
}
