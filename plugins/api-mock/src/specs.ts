import { closeSync, openSync, readSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { readSpec } from "../../openapi/src/normalize.ts";
import { Refusal, type Spec } from "../../openapi/src/spec.ts";
import type { Configuration } from "./config.ts";

const SPEC_FILE = /\.(json|ya?ml)$/iu;
const VERSION_LINE = /(^|[{,])\s*["']?(openapi|swagger)["']?\s*:\s*["']?[23]/imu;
const SKIM = 8192;
const MAX_FOLDERS = 2000;

/** The start of a file, to tell a spec from any other JSON or YAML without parsing it. */
function skim(path: string): string {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(SKIM);
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, SKIM, 0));
  } finally {
    closeSync(fd);
  }
}

/** A file that stays inside the workspace after links are followed. */
export async function inside(workspace: string, name: string): Promise<string> {
  const path = isAbsolute(name) ? name : join(workspace, name);
  const real = await realpath(path).catch(() => {
    throw new Refusal(`${name} was not found in the workspace`);
  });
  const rel = relative(await realpath(workspace), real);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
    throw new Refusal(`${name} is outside the workspace`);
  return real;
}

/** Spec files by relative path, breadth first, bounded in depth and in folders visited. */
export async function discover(workspace: string, config: Configuration): Promise<string[]> {
  const names = new RegExp(config.discoverNames, "iu");
  const found: string[] = [];
  let queue = [{ dir: "", depth: 0 }];
  let visited = 0;
  while (queue.length > 0 && visited < MAX_FOLDERS) {
    const next: typeof queue = [];
    for (const { dir, depth } of queue) {
      visited++;
      const entries = await readdir(join(workspace, dir), { withFileTypes: true }).catch(() => []);
      for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
        const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          if (depth < config.discoverDepth && !config.excludeFolders.includes(entry.name))
            next.push({ dir: rel, depth: depth + 1 });
        } else if (entry.isFile() && SPEC_FILE.test(entry.name) && names.test(entry.name)) {
          try {
            if (VERSION_LINE.test(skim(join(workspace, rel)))) found.push(rel);
          } catch {
            // unreadable: not listed
          }
        }
      }
    }
    queue = next;
  }
  return found;
}

/** The spec to serve: the one asked for, else the `spec` setting, else the first the scan finds. */
export async function loadSpec(
  workspace: string,
  config: Configuration,
  wanted: string | undefined,
): Promise<Spec> {
  const name = wanted || config.spec || (await discover(workspace, config))[0];
  if (name === undefined || name === "")
    throw new Refusal(
      "No OpenAPI or Swagger spec was found in the workspace: name one (the spec setting or /mock start <file>).",
    );
  const path = await inside(workspace, name);
  const info = await stat(path);
  if (!info.isFile() || !SPEC_FILE.test(path))
    throw new Refusal(`${name} is not a json or yaml file`);
  if (info.size > config.maxSpecBytes)
    throw new Refusal(
      `${name} is ${info.size} bytes; the limit is maxSpecBytes (${config.maxSpecBytes})`,
    );
  const rel = relative(await realpath(workspace), path)
    .split(sep)
    .join("/");
  return readSpec(await readFile(path, "utf8"), {
    name: rel,
    path: rel,
    origin: "",
    untagged: "untagged",
  });
}
