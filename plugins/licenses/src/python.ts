import { join } from "node:path";
import type { Configuration } from "./config.ts";
import { describe, findDirs, isDir, licenseFile, names, readText, shown } from "./fsx.ts";
import { canonicalId } from "./spdx.ts";
import type { Budget, Package } from "./types.ts";

/** The header lines of a METADATA or PKG-INFO file (they end at the first blank line). */
export function headers(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") break;
    const colon = line.indexOf(":");
    if (colon <= 0 || /^\s/u.test(line)) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    out.set(key, [...(out.get(key) ?? []), line.slice(colon + 1).trim()]);
  }
  return out;
}

/** The license a METADATA names: License-Expression, else License classifiers (read as OR), else License. */
export function pythonLicense(meta: Map<string, string[]>): string {
  const expression = meta.get("license-expression")?.[0];
  if (expression) return expression;
  const classified = (meta.get("classifier") ?? [])
    .filter((entry) => entry.startsWith("License ::"))
    .map((entry) => entry.split("::").at(-1)?.trim() ?? "")
    .filter((name) => canonicalId(name) !== undefined)
    .map((name) => canonicalId(name) ?? name);
  if (classified.length > 0) return [...new Set(classified)].join(" OR ");
  const field = meta.get("license")?.[0] ?? "";
  // A long License field holds the license text, not its name; the license file is read instead.
  return field === "UNKNOWN" || field.length > 100 ? "" : field;
}

/** Names as pip treats them: case and `-` `_` `.` do not matter. */
export const pipName = (name: string): string => name.toLowerCase().replaceAll(/[-_.]+/gu, "-");

/** The names the project's requirements files and pyproject.toml ask for. */
async function directNames(folder: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const file of (await names(folder)).filter((name) => /^requirements.*\.txt$/u.test(name)))
    for (const line of (await readText(join(folder, file))).split("\n")) {
      const name = /^\s*([A-Za-z0-9][\w.-]*)/u.exec(line)?.[1];
      if (name && !line.trimStart().startsWith("#")) out.add(pipName(name));
    }
  const toml = await readText(join(folder, "pyproject.toml"));
  const list = /^dependencies\s*=\s*\[([^\]]*)\]/mu.exec(toml)?.[1] ?? "";
  for (const entry of list.matchAll(/["']\s*([A-Za-z0-9][\w.-]*)/gu))
    if (entry[1]) out.add(pipName(entry[1]));
  return out;
}

/** Packages installed in every site-packages folder of the workspace (virtual environments). */
export async function scanPython(
  root: string,
  config: Configuration,
  budget: Budget,
): Promise<Package[]> {
  const sites = await findDirs(
    root,
    ["site-packages", "dist-packages"],
    config.maxDepth,
    config.excludeFolders,
  );
  const direct = await directNames(root);
  const found = new Map<string, Package>();
  for (const site of sites)
    for (const entry of await names(site)) {
      const info = entry.endsWith(".dist-info")
        ? "METADATA"
        : entry.endsWith(".egg-info")
          ? "PKG-INFO"
          : undefined;
      const dir = join(site, entry);
      if (!info || !(await isDir(dir)) || !budget.take()) continue;
      const meta = headers(await readText(join(dir, info), 16384));
      const name = meta.get("name")?.[0] ?? "";
      const version = meta.get("version")?.[0] ?? "";
      const key = `${pipName(name)}@${version}`;
      if (name === "" || found.has(key)) continue;
      // Wheels keep license files next to the metadata or in its licenses folder.
      const file = (await licenseFile(dir)) || (await licenseFile(join(dir, "licenses")));
      found.set(
        key,
        await describe(
          {
            name,
            version,
            ecosystem: "python",
            direct: direct.has(pipName(name)),
            dir: shown(root, dir),
          },
          pythonLicense(meta),
          file,
        ),
      );
    }
  return [...found.values()];
}
