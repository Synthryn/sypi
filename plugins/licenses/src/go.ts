import { homedir } from "node:os";
import { join } from "node:path";
import type { Configuration } from "./config.ts";
import { describe, isDir, licenseFile, readText, shown } from "./fsx.ts";
import type { Budget, Package } from "./types.ts";

interface Module {
  readonly path: string;
  readonly version: string;
}

/** The modules go.sum lists with their code (the `/go.mod` lines only prove a file). */
export function sumModules(sum: string): Module[] {
  const seen = new Map<string, Module>();
  for (const line of sum.split("\n")) {
    const [path, version] = line.split(/\s+/u);
    if (path && version?.startsWith("v") && !version.endsWith("/go.mod"))
      seen.set(`${path}@${version}`, { path, version });
  }
  return [...seen.values()];
}

/** The module paths go.mod requires itself (not marked `// indirect`). */
export function directModules(mod: string): Set<string> {
  const out = new Set<string>();
  let block = false;
  for (const raw of mod.split("\n")) {
    const line = raw.trim();
    if (line === ")") block = false;
    const single = /^require\s+(\S+)\s+v\S+(.*)$/u.exec(line);
    if (single?.[1] && !single[2]?.includes("// indirect")) out.add(single[1]);
    if (block && !line.includes("// indirect")) {
      const path = /^(\S+)\s+v\S+/u.exec(line)?.[1];
      if (path) out.add(path);
    }
    if (/^require\s*\($/u.test(line)) block = true;
  }
  return out;
}

/** The module cache folder name of a path: capital letters become `!` and the lower-case letter. */
export const escapeModule = (path: string): string =>
  path.replaceAll(/[A-Z]/gu, (letter) => `!${letter.toLowerCase()}`);

/** Modules of the workspace's go.sum, read from ./vendor or the Go module cache where they were downloaded. */
export async function scanGo(
  root: string,
  config: Configuration,
  budget: Budget,
): Promise<{ packages: Package[]; notes: string[] }> {
  const sum = await readText(join(root, "go.sum"), 4_000_000);
  if (sum === "") return { packages: [], notes: [] };
  const gopath = process.env["GOPATH"] || join(homedir(), "go");
  const cache = config.goModCache || process.env["GOMODCACHE"] || join(gopath, "pkg", "mod");
  const direct = directModules(await readText(join(root, "go.mod")));
  const packages: Package[] = [];
  let missing = 0;
  for (const module of sumModules(sum)) {
    if (!budget.take()) break;
    let dir = "";
    for (const candidate of [
      join(root, "vendor", module.path),
      join(cache, `${escapeModule(module.path)}@${escapeModule(module.version)}`),
    ])
      if (dir === "" && (await isDir(candidate))) dir = candidate;
    if (dir === "") {
      missing++;
      continue;
    }
    // Go modules carry no license field: the license file's text is the only source.
    packages.push(
      await describe(
        {
          name: module.path,
          version: module.version,
          ecosystem: "go",
          direct: direct.has(module.path),
          dir: shown(root, dir),
        },
        "",
        await licenseFile(dir),
      ),
    );
  }
  return {
    packages,
    notes:
      missing > 0
        ? [`${missing} modules in go.sum are not downloaded (go mod download) and are not listed.`]
        : [],
  };
}
