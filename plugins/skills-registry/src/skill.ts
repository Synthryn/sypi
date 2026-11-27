import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Mirrors the runtime's skill-name rule: lowercase letters/digits joined by single hyphens.
const NAME = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;
export const isSkillName = (value: unknown): value is string =>
  typeof value === "string" &&
  Array.from(value).length >= 1 &&
  Array.from(value).length <= 64 &&
  value === value.toLowerCase() &&
  NAME.test(value);

export const MAX_FILES = 64;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_PACKAGE_BYTES = 1024 * 1024;
const MAX_DEPTH = 3;
const MAX_SKILLS = 200;
const SKIPPED = new Set([".git", "node_modules", ".DS_Store"]);

export interface PackageFile {
  /** Forward-slash path relative to the skill folder. */
  readonly path: string;
  readonly bytes: Buffer;
}
export interface SkillPackage {
  readonly name: string;
  readonly description: string;
  readonly files: readonly PackageFile[];
  readonly bytes: number;
  /** `sha256:` over every file path and content, so any change to the package changes it. */
  readonly digest: string;
}
export interface Problem {
  readonly where: string;
  readonly reason: string;
}

export function digestOf(files: readonly PackageFile[]): string {
  const hash = createHash("sha256");
  for (const file of files.toSorted((a, b) => (a.path < b.path ? -1 : 1)))
    hash.update(`${file.path}\0${createHash("sha256").update(file.bytes).digest("hex")}\n`);
  return `sha256:${hash.digest("hex")}`;
}

/** A file path that stays inside the skill folder. */
export function safeRelative(path: string): boolean {
  return (
    path !== "" &&
    path.length <= 240 &&
    !path.includes("\0") &&
    !path.includes("\\") &&
    !path.startsWith("/") &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git")
  );
}

/** The top-level `key: value` pairs of a SKILL.md header; handles quotes and `>`/`|` blocks. */
export function frontmatter(text: string): Record<string, string> | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text);
  if (!match?.[1]) return undefined;
  const out: Record<string, string> = {};
  const lines = match[1].split(/\r?\n/u);
  for (let index = 0; index < lines.length; index++) {
    const pair = /^([A-Za-z][\w-]*):[ \t]*(.*)$/u.exec(lines[index] ?? "");
    if (!pair?.[1]) continue;
    let value = (pair[2] ?? "").trim();
    if (/^[>|][+-]?$/u.test(value)) {
      const block: string[] = [];
      while (index + 1 < lines.length && /^(?:\s|$)/u.test(lines[index + 1] ?? "")) {
        block.push((lines[++index] ?? "").trim());
      }
      value = block.join(value.startsWith(">") ? " " : "\n").trim();
    } else if (value.startsWith('"') && value.endsWith('"') && value.length > 1) {
      try {
        value = String(JSON.parse(value));
      } catch {
        value = value.slice(1, -1);
      }
    } else value = value.replace(/^'([\s\S]*)'$/u, "$1");
    out[pair[1]] = value;
  }
  return out;
}

export type Collected =
  | { readonly ok: true; readonly pkg: SkillPackage }
  | { readonly ok: false; readonly reason: string };

function walk(root: string, directory: string, files: PackageFile[]): string | undefined {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
    const info = lstatSync(join(root, path));
    if (info.isSymbolicLink()) return `${path} is a symbolic link`;
    if (info.isDirectory()) {
      const problem = walk(root, path, files);
      if (problem) return problem;
    } else if (info.isFile()) {
      if (!safeRelative(path)) return `${path} is not a safe file name`;
      if (info.size > MAX_FILE_BYTES) return `${path} is larger than ${MAX_FILE_BYTES / 1024} KiB`;
      if (files.length >= MAX_FILES) return `more than ${MAX_FILES} files`;
      files.push({ path, bytes: readFileSync(join(root, path)) });
    } else return `${path} is not a regular file`;
  }
  return undefined;
}

/** Reads one skill folder; refuses links, oversized or unsafe files and a header the runtime would reject. */
export function collect(directory: string): Collected {
  const files: PackageFile[] = [];
  let problem: string | undefined;
  try {
    problem = walk(directory, "", files);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  if (problem) return { ok: false, reason: problem };
  return build(files);
}

/** Validates a set of files (from disk or drafted by the model) as one skill package. */
export function build(input: readonly PackageFile[]): Collected {
  const files = input.toSorted((a, b) => (a.path < b.path ? -1 : 1));
  const manifest = files.find((file) => file.path === "SKILL.md");
  if (!manifest) return { ok: false, reason: "there is no SKILL.md" };
  const bytes = files.reduce((sum, file) => sum + file.bytes.length, 0);
  if (bytes > MAX_PACKAGE_BYTES)
    return { ok: false, reason: `the package is larger than ${MAX_PACKAGE_BYTES / 1024} KiB` };
  const header = frontmatter(manifest.bytes.toString("utf8"));
  const name = header?.["name"];
  const description = header?.["description"];
  if (!isSkillName(name))
    return { ok: false, reason: "SKILL.md needs a lowercase hyphenated `name` in its header" };
  if (!description || Array.from(description).length > 1024)
    return { ok: false, reason: "SKILL.md needs a `description` of at most 1024 characters" };
  return { ok: true, pkg: { name, description, files, bytes, digest: digestOf(files) } };
}

/** Finds skill folders under `root` (the root itself, or up to three levels down). */
export function discover(root: string): { skills: SkillPackage[]; problems: Problem[] } {
  const skills: SkillPackage[] = [];
  const problems: Problem[] = [];
  const visit = (directory: string, label: string, depth: number) => {
    if (skills.length + problems.length >= MAX_SKILLS) return;
    const here = lstatSafe(join(directory, "SKILL.md"));
    if (here?.isFile()) {
      const collected = collect(directory);
      if (collected.ok) skills.push(collected.pkg);
      else problems.push({ where: label || ".", reason: collected.reason });
      return;
    }
    if (depth >= MAX_DEPTH) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })
      .filter((item) => item.isDirectory() && !SKIPPED.has(item.name) && !item.name.startsWith("."))
      .toSorted((a, b) => (a.name < b.name ? -1 : 1)))
      visit(join(directory, entry.name), label ? `${label}/${entry.name}` : entry.name, depth + 1);
  };
  visit(root, "", 0);
  return { skills, problems };
}

function lstatSafe(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

export const isText = (bytes: Buffer): boolean => !bytes.includes(0);
