import { closeSync, lstatSync, openSync, readSync, realpathSync, type Stats } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Configuration } from "./config.ts";

/** The workspace-relative form of `path` when it is inside the workspace, else `undefined`. */
export function relativeInside(workspace: string, path: string): string | undefined {
  if (path.includes("\0")) return undefined;
  const rel = relative(workspace, resolve(workspace, path));
  return rel === "" || rel.startsWith("..") || isAbsolute(rel)
    ? undefined
    : rel.split(sep).join("/");
}

/**
 * The absolute path of a workspace-relative one, if it stays inside the workspace after links are
 * followed and is not git's own folder; `undefined` otherwise.
 */
export function resolveInside(workspace: string, rel: string): string | undefined {
  if (
    rel === "" ||
    isAbsolute(rel) ||
    rel.split("/").some((part) => part === ".." || part === ".git")
  )
    return undefined;
  try {
    const root = realpathSync(workspace);
    const real = realpathSync(join(root, rel));
    return real === root || real.startsWith(root + sep) ? real : undefined;
  } catch {
    return undefined;
  }
}

/** Language names the highlighter knows, by extension; anything else is shown without colours. */
const LANGUAGES: Readonly<Record<string, string>> = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".jsx": "jsx",
  ".json": "json",
  ".md": "markdown",
  ".py": "python",
  ".rs": "rust",
  ".go": "go",
  ".sh": "sh",
  ".bash": "sh",
  ".zsh": "sh",
  ".toml": "toml",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".css": "css",
  ".html": "html",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".java": "java",
  ".rb": "ruby",
  ".sql": "sql",
};

export const languageOf = (path: string): string => LANGUAGES[extname(path).toLowerCase()] ?? "";

export interface Preview {
  /** A fenced code block, or a sentence when the file cannot be shown. */
  readonly text: string;
  readonly more: boolean;
}

/** The lines `from`.. of the file's first `previewBytes` bytes as highlighted code. */
export function preview(
  path: string,
  absolute: string,
  from: number,
  config: Configuration,
): Preview {
  let stats: Stats;
  try {
    stats = lstatSync(absolute);
  } catch {
    return { text: "This file is gone.", more: false };
  }
  if (!stats.isFile()) return { text: "Only regular files have a preview.", more: false };
  const buffer = Buffer.alloc(Math.min(stats.size, config.previewBytes));
  const descriptor = openSync(absolute, "r");
  try {
    readSync(descriptor, buffer, 0, buffer.length, 0);
  } finally {
    closeSync(descriptor);
  }
  if (buffer.subarray(0, 8000).includes(0))
    return { text: "Binary file: no preview.", more: false };
  const lines = buffer.toString("utf8").split("\n");
  // The cut end of a long file is not a whole line.
  const cut = stats.size > buffer.length;
  if (cut) lines.pop();
  const shown = lines.slice(from, from + config.previewLines);
  // A fence inside the file must not end the block early.
  const clipped = shown.map((line) => {
    const safe = line.replaceAll("```", "'''");
    return safe.length > 300 ? `${safe.slice(0, 300)}…` : safe;
  });
  return {
    text:
      clipped.length === 0
        ? "Nothing more to show."
        : `\`\`\`${languageOf(path)} ${from + 1}\n${clipped.join("\n")}\n\`\`\``,
    more: from + config.previewLines < lines.length,
  };
}
