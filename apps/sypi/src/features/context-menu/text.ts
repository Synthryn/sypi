import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { ClientState } from "../../state/client-store.ts";
import { proseAndCode } from "../transcript/code-blocks.ts";
import { selectBlock, selectMessage } from "../../state/selectors.ts";

/** The text blocks of the messages (a bubble can hold several), as the markdown they were written in. */
export function messageMarkdown(state: ClientState, ids: readonly string[]): string {
  return ids
    .flatMap((id) => selectMessage(state, id)?.blockIds ?? [])
    .map((blockId) => selectBlock(state, blockId))
    .flatMap((block) => (block?.kind === "text" && block.text !== "" ? [block.text] : []))
    .join("\n\n");
}

/** Stands in for inline code while markers are dropped; Unicode reserves it, so no text holds it. */
const HELD = "\uFDD0";
/** A backslash escape (the character after it is text), or a span of inline code. */
const ESCAPE_OR_CODE =
  /\\([!-/:-@[-`{-~])|(?<!`)(`+)(?!`)((?:(?!\n[ \t]*\n)[\s\S])*?[^`])\2(?!`)/gu;

function plainProse(prose: string): string {
  const kept: string[] = [];
  return prose
    .replaceAll(HELD, "")
    .replace(ESCAPE_OR_CODE, (_, escaped: string | undefined, _ticks, code: string) => {
      // One space each side only keeps a backtick off the marker: it is not part of the code.
      kept.push(escaped ?? (/^ .*\S.* $/su.test(code) ? code.slice(1, -1) : code));
      return `${HELD}${kept.length - 1}${HELD}`;
    })
    .replace(/^ {0,3}#{1,6}\s+/gmu, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/(?<![\w*])\*\*(?=\S)(.+?)(?<=\S)\*\*(?![\w*])/gu, "$1")
    .replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)/gu, "$1")
    .replace(/(?<![\w*])([*_])(?=\S)(.+?)(?<=\S)\1(?![\w*])/gu, "$2")
    .replace(/\uFDD0(\d+)\uFDD0/gu, (_, at: string) => kept[Number(at)] ?? "");
}

/** Markdown as plain text: markers dropped, link text kept, code of every kind kept as written. */
export function plainText(markdown: string): string {
  return proseAndCode(markdown)
    .map(({ code, quoted, text }) => {
      if (quoted) return plainText(text);
      return code ? text : plainProse(text);
    })
    .join("\n")
    .replace(/^(?:[ \t]*\n)+|\n+$/gu, "");
}

/** The text without its fenced blocks: links and paths inside code are code, not references. */
export function proseOf(markdown: string): string {
  return markdown.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[`~]*\s*$/gmu, "");
}

const TRAILING = /[.,;:!?)\]}>'"`]+$/u;

/** The distinct http(s) links of a text, in order, at most `max`. */
export function linksIn(text: string, max: number): string[] {
  const found = new Set<string>();
  if (max <= 0) return [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gu)) {
    const link = match[0].replace(TRAILING, "");
    if (link.length > "https://".length) found.add(link);
    if (found.size >= max) break;
  }
  return [...found];
}

/** A word that looks like a relative file path: folders and a name with an extension, or just such a name. */
const PATH_WORD =
  /(?<![\w/.@-])(?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z][\w]{0,9}(?::\d+(?:-\d+)?)?(?![\w/])/gu;

export interface PathRef {
  /** As written in the text, with any `:line`. */
  readonly written: string;
  /** The file, relative to the workspace as written. */
  readonly path: string;
  readonly line: number | undefined;
}

const isFile = (workspace: string, path: string): boolean => {
  try {
    return statSync(resolve(workspace, path)).isFile();
  } catch {
    return false;
  }
};

/**
 * The files of the workspace a text names, in order, at most `max`. Only a name that is a real
 * file counts, so version numbers and domain names in prose are never offered.
 */
export function pathsIn(text: string, workspace: string, max: number): PathRef[] {
  const out: PathRef[] = [];
  if (max <= 0) return out;
  const seen = new Set<string>();
  let checked = 0;
  for (const match of text.matchAll(PATH_WORD)) {
    const written = match[0].replace(TRAILING, "");
    const ranged = /^(.+?):(\d+)(?:-\d+)?$/u.exec(written);
    const path = ranged?.[1] ?? written;
    if (seen.has(path) || path.startsWith("http")) continue;
    seen.add(path);
    if (++checked > max * 8) break;
    if (!isFile(workspace, path)) continue;
    out.push({ written, path, line: ranged?.[2] === undefined ? undefined : Number(ranged[2]) });
    if (out.length >= max) break;
  }
  return out;
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  typescript: "ts",
  tsx: "tsx",
  javascript: "js",
  jsx: "jsx",
  python: "py",
  bash: "sh",
  shell: "sh",
  zsh: "sh",
  sh: "sh",
  markdown: "md",
  yaml: "yml",
  rust: "rs",
  golang: "go",
  csharp: "cs",
  "c++": "cpp",
  kotlin: "kt",
  ruby: "rb",
  text: "txt",
  plaintext: "txt",
};

/** A file extension for a fence's language: the language itself when it is already one. */
export function extensionFor(language: string): string {
  const word = language.toLowerCase();
  if (word === "") return "txt";
  return EXTENSIONS[word] ?? (/^[a-z0-9]{1,5}$/u.test(word) ? word : "txt");
}
