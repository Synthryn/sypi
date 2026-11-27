import { closeSync, mkdirSync, openSync, realpathSync, writeSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

export type Format = "png" | "jpeg" | "webp";
const MIME: Record<Format, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
export const mimeOf = (format: Format): string => MIME[format];

/** What the bytes are, by signature; anything else is not a picture this plugin saves or sends. */
export function sniff(bytes: Uint8Array): Format | undefined {
  const at = (index: number) => bytes[index] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "jpeg";
  const tag = (from: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => at(from + i)));
  return tag(0) === "RIFF" && tag(8) === "WEBP" ? "webp" : undefined;
}

/** The real directory `folder` names inside `workspace`, created when missing. */
export function ensureFolder(workspace: string, folder: string): string {
  const root = realpathSync(workspace);
  const target = join(root, folder);
  mkdirSync(target, { recursive: true });
  const real = realpathSync(target);
  const inside = relative(root, real);
  if (inside === ".." || inside.startsWith(`..${sep}`))
    throw new Error("Folder leaves the workspace");
  return real;
}

/** `prompt` as a short file-name stem. */
export const stemOf = (prompt: string): string =>
  prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "") || "image";

/** Writes `bytes` to a new `<stem>[-n].<ext>` in `directory`; an existing file is never replaced. */
export function saveNew(directory: string, stem: string, ext: string, bytes: Uint8Array): string {
  for (let attempt = 1; attempt < 1000; attempt += 1) {
    const path = join(directory, `${stem}${attempt === 1 ? "" : `-${attempt}`}.${ext}`);
    let fd: number;
    try {
      fd = openSync(path, "wx", 0o644);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    try {
      writeSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    return path;
  }
  throw new Error(`Too many files named ${stem} in ${dirname(join(directory, stem))}`);
}
