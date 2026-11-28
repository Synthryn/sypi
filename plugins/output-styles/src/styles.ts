import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { BUILT_IN, type Style } from "./builtin.ts";
import { STYLE_NAME, type Configuration } from "./config.ts";

export const MAX_FILES = 64;
export const MAX_BYTES = 64 * 1024;
/** A request instruction is at most 8192 characters including the heading. */
export const MAX_BODY = 6000;

export interface Catalog {
  readonly styles: readonly Style[];
  /** Files that were skipped, with the reason. */
  readonly problems: readonly string[];
}

/** `---` frontmatter with `key: value` lines; anything else in it is ignored. */
export function parse(file: string, raw: string): Style | string {
  let body = raw.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  const meta: Record<string, string> = {};
  const head = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/u.exec(body);
  if (head) {
    body = body.slice(head[0].length);
    for (const line of (head[1] as string).split("\n")) {
      const at = line.indexOf(":");
      if (at > 0)
        meta[line.slice(0, at).trim().toLowerCase()] = line
          .slice(at + 1)
          .trim()
          .replace(/^(["'])(.*)\1$/u, "$2");
    }
  }
  const name = (meta["name"] ?? basename(file, ".md")).toLowerCase();
  if (!STYLE_NAME.test(name)) return `${file}: "${name}" is not a style name`;
  const text = body.trim();
  if (text === "") return `${file}: no instructions`;
  if (text.length > MAX_BODY) return `${file}: instructions are over ${MAX_BODY} characters`;
  return {
    name,
    description: (meta["description"] ?? "").slice(0, 200) || "A style from your styles folder.",
    body: text,
    source: "file",
  };
}

/** Built-ins (minus hidden ones) with the user's files on top; a file replaces a built-in of its name. */
export function loadStyles(config: Configuration, fallbackFolder: string): Catalog {
  const folder = config.stylesFolder ?? fallbackFolder;
  const byName = new Map<string, Style>();
  for (const style of BUILT_IN)
    if (style.name === "default" || !config.hiddenStyles.includes(style.name))
      byName.set(style.name, style);
  const problems: string[] = [];
  if (existsSync(folder)) {
    let files: string[] = [];
    try {
      files = readdirSync(folder)
        .filter((file) => file.endsWith(".md"))
        .toSorted();
    } catch (error) {
      problems.push(`${folder}: ${String(error).slice(0, 120)}`);
    }
    if (files.length > MAX_FILES) problems.push(`only the first ${MAX_FILES} style files are read`);
    for (const file of files.slice(0, MAX_FILES)) {
      const path = join(folder, file);
      try {
        if (statSync(path).size > MAX_BYTES) {
          problems.push(`${file}: over ${MAX_BYTES / 1024} KB`);
          continue;
        }
        const style = parse(file, readFileSync(path, "utf8"));
        if (typeof style === "string") problems.push(style);
        else byName.set(style.name, style);
      } catch (error) {
        problems.push(`${file}: ${String(error).slice(0, 120)}`);
      }
    }
  }
  return { styles: [...byName.values()], problems };
}

/** The first `lines` non-empty lines of a style's instructions. */
export function preview(style: Style, lines: number): string {
  if (style.body === "") return "(adds nothing)";
  const all = style.body.split("\n").filter((line) => line.trim() !== "");
  return all.slice(0, lines).join("\n") + (all.length > lines ? "\n…" : "");
}

/** The instruction the model receives for a style, or undefined when it adds nothing. */
export const instructionOf = (style: Style): string | undefined =>
  style.body === "" ? undefined : `Response style "${style.name}": ${style.body}`;
