import { readFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { Configuration } from "./config.ts";
import { describe, findDirs, isDir, licenseFile, names, real, shown } from "./fsx.ts";
import type { Budget, Package } from "./types.ts";

type Json = Record<string, unknown>;

async function readJson(path: string): Promise<Json | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Json)
      : undefined;
  } catch {
    return undefined;
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The license a package.json names: `license` as text or `{type}`, or the old `licenses` list (read as OR). */
export function npmLicense(pkg: Json): string {
  const one = pkg["license"];
  if (typeof one === "string") return one;
  if (typeof one === "object" && one !== null) return text((one as Json)["type"]);
  const many = pkg["licenses"];
  if (Array.isArray(many))
    return many
      .map((item) => (typeof item === "string" ? item : text((item as Json | null)?.["type"])))
      .filter(Boolean)
      .join(" OR ");
  return "";
}

/** The package names a project's package.json asks for itself. */
async function wanted(folder: string): Promise<string[]> {
  const pkg = await readJson(join(folder, "package.json"));
  if (!pkg) return [];
  return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap(
    (key) => Object.keys((pkg[key] as Json | undefined) ?? {}),
  );
}

/** Package folders of one node_modules: scopes opened, the pnpm store followed. */
async function members(modules: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await names(modules)) {
    if (name === ".bin") continue;
    const path = join(modules, name);
    if (name === ".pnpm") {
      for (const store of await names(path))
        out.push(...(await members(join(path, store, "node_modules"))));
    } else if (name.startsWith("@")) {
      for (const inner of await names(path)) out.push(join(path, inner));
    } else if (!name.startsWith(".")) out.push(path);
  }
  return out;
}

/** Packages installed under every node_modules of the workspace (npm, pnpm and yarn layouts). */
export async function scanNpm(
  root: string,
  config: Configuration,
  budget: Budget,
): Promise<Package[]> {
  const modules = await findDirs(root, ["node_modules"], config.maxDepth, config.excludeFolders);
  const direct = new Set((await Promise.all(modules.map((dir) => wanted(dirname(dir))))).flat());
  const seen = new Set<string>();
  const found = new Map<string, Package>();
  const queue = (await Promise.all(modules.map(members))).flat();
  const visit = async (dir: string): Promise<string[]> => {
    const at = await real(dir);
    // A workspace member is linked into node_modules but is the project's own code.
    if (seen.has(at) || !at.includes(`${sep}node_modules${sep}`) || !budget.take()) return [];
    seen.add(at);
    const pkg = await readJson(join(at, "package.json"));
    const name = text(pkg?.["name"]);
    const version = text(pkg?.["version"]);
    if (!pkg || name === "" || version === "") return [];
    const key = `${name}@${version}`;
    if (!found.has(key))
      found.set(
        key,
        await describe(
          { name, version, ecosystem: "npm", direct: direct.has(name), dir: shown(root, at) },
          npmLicense(pkg),
          await licenseFile(at),
        ),
      );
    const nested = join(at, "node_modules");
    return (await isDir(nested)) ? members(nested) : [];
  };
  while (queue.length > 0) {
    const batch = queue.splice(0, 16);
    for (const more of await Promise.all(batch.map(visit))) queue.push(...more);
  }
  return [...found.values()];
}
