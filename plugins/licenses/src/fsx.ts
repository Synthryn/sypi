import { open, readdir, realpath, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { detect, normalize } from "./spdx.ts";
import type { Package } from "./types.ts";

/** The first `max` bytes of a file as text, or "" when it cannot be read. */
export async function readText(path: string, max = 65536): Promise<string> {
  try {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(max);
      const { bytesRead } = await handle.read(buffer, 0, max, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return "";
  }
}

export async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Entry names of a folder (links followed by the caller); empty when it cannot be read. */
export async function names(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).toSorted();
  } catch {
    return [];
  }
}

export const real = (path: string): Promise<string> => realpath(path).catch(() => path);

/**
 * Folders called one of `targets`, found below `root` up to `depth` levels. A found folder is not entered, and
 * neither are `skip`ped names or links (a link out of the workspace is not the project's own tree).
 */
export async function findDirs(
  root: string,
  targets: readonly string[],
  depth: number,
  skip: readonly string[],
): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, level: number) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (targets.includes(entry.name)) found.push(path);
      else if (level < depth && !skip.includes(entry.name) && entry.name !== "node_modules")
        await walk(path, level + 1);
    }
  };
  await walk(root, 1);
  return found;
}

const LICENSE_FILE = /^(licen[cs]e|copying|unlicense|notice)([-_.].*)?$/iu;
/** The license file in a folder (LICENSE, LICENCE.md, COPYING...), "" when there is none. */
export async function licenseFile(dir: string): Promise<string> {
  const all = await names(dir);
  const pick =
    all.find((name) => /^licen[cs]e/iu.test(name)) ?? all.find((name) => LICENSE_FILE.test(name));
  if (pick === undefined) return "";
  const path = join(dir, pick);
  return (await isDir(path)) ? "" : path;
}

export const shown = (root: string, path: string): string => {
  const rel = relative(root, path);
  return rel.startsWith("..") ? path : rel;
};

/** A package with its license: from the metadata when that names one, else from the license file's text. */
export async function describe(
  base: Pick<Package, "name" | "version" | "ecosystem" | "direct" | "dir">,
  raw: string,
  file: string,
): Promise<Package> {
  let normalized = normalize(raw);
  let via: Package["via"] = raw.trim() === "" ? "none" : "metadata";
  const lone = normalized.tree?.op === "id" && !normalized.tree.known;
  if (file !== "" && (raw.trim() === "" || lone)) {
    const detected = detect(await readText(file));
    if (detected !== "") {
      normalized = normalize(detected);
      via = "text";
    }
  }
  return {
    ...base,
    raw: raw.trim().slice(0, 200),
    license: normalized.expression,
    tree: normalized.tree,
    via,
    file,
  };
}
