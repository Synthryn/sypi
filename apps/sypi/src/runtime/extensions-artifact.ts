import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createSync, listSync } from "tar";
import {
  readBundleCatalog,
  type CatalogBundle,
} from "../../../../packages/runtime/src/plugins/bundles.ts";
import {
  parsePackageCatalog,
  type CatalogEntry,
  type PackageCatalog,
} from "../../../../packages/runtime/src/plugins/catalog.ts";
import { ARCHIVE_LIMITS } from "../../../../packages/runtime/src/plugins/installer.ts";
import { parseCachedManifest } from "../../../../packages/runtime/src/plugins/manifest-cache.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ExtensionTarget } from "./extensions.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

/** The catalog of the checkout that holds `from` and where its package archives are built. */
export interface Checkout {
  readonly catalog: PackageCatalog;
  /** The bundles beside it; empty when the file is missing or invalid. */
  readonly bundles: readonly CatalogBundle[];
  readonly root: string;
}

function bundlesOf(root: string, catalog: PackageCatalog): readonly CatalogBundle[] {
  try {
    return readBundleCatalog(join(root, "catalog"), catalog).bundles;
  } catch {
    // A missing or invalid bundle file only removes the bundles; packages still install one by one.
    return [];
  }
}

export function findCheckout(from: string): Checkout | undefined {
  // A built `dist/` carries a copy of the catalog but not the archives, so the checkout that holds
  // them (`.cache/catalog` or `plugins/`) is the nearest ancestor that has both; otherwise the first catalog.
  let first: Checkout | undefined;
  for (let root = resolve(from); ; root = dirname(root)) {
    const file = join(root, "catalog", "packages.json");
    if (existsSync(file)) {
      try {
        const catalog = parsePackageCatalog(JSON.parse(readFileSync(file, "utf8")));
        const found: Checkout = { catalog, bundles: bundlesOf(root, catalog), root };
        if (existsSync(join(root, ".cache", "catalog")) || existsSync(join(root, "plugins"))) {
          return found;
        }
        first ??= found;
      } catch {
        return first;
      }
    }
    if (dirname(root) === root) return first;
  }
}

/** A package archive as the install reads it: where, its digest and the files inside. */
export interface Archive {
  readonly path: string;
  readonly sha256: string;
  readonly files: readonly string[];
  /** The catalog entry it is pinned by, when it was asked for by catalog id. */
  readonly entry?: CatalogEntry;
  /** The plugin folder it was just packed from: `path` is then temporary, the caller's to remove. */
  readonly packedFrom?: string;
}

/** Read and hash an archive and list what it holds, refusing one over the runtime's size limit. */
export function readArchive(path: string): Omit<Archive, "entry"> {
  if (!path.endsWith(".tgz")) throw new Error("a package archive ends in .tgz");
  const size = statSync(path).size;
  if (size > ARCHIVE_LIMITS.archiveBytes) throw new Error("the archive is larger than allowed");
  const bytes = readFileSync(path);
  const files: string[] = [];
  listSync({
    input: bytes,
    onEntry: (entry) => {
      if (entry.type === "File") files.push(entry.path.replace(/^\.\//u, ""));
    },
  });
  return {
    path,
    sha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    files: files.toSorted((a, b) => a.localeCompare(b)),
  };
}

/** The file every SDK plugin folder has. */
export const PLUGIN_FOLDER_MANIFEST = "sypi-plugin.json";

/**
 * Packs a built plugin folder into a temporary archive: `package.json`, what its `files` lists and
 * `plugin-manifest.json` from `sypi-plugin.json`. No script of the folder runs, so nothing of the
 * plugin executes before its review.
 */
export function packFolder(folder: string): {
  readonly archive: string;
  readonly manifest: PluginManifest;
} {
  const read = (name: string): Buffer => {
    const path = join(folder, name);
    if (!existsSync(path)) throw new Error(`${path} is missing`);
    return readFileSync(path);
  };
  const source = read(PLUGIN_FOLDER_MANIFEST);
  const manifest = parseCachedManifest(source);
  const listed: unknown = JSON.parse(read("package.json").toString("utf8"))?.files;
  if (!Array.isArray(listed) || !listed.every((file) => typeof file === "string")) {
    throw new Error('package.json needs a "files" list of what the plugin ships');
  }
  const staging = mkdtempSync(join(tmpdir(), "sypi-pack-"));
  const content = join(staging, "package");
  mkdirSync(content);
  const files = new Set(["package.json", "plugin-manifest.json", ...listed]);
  try {
    for (const file of files) {
      if (file === "plugin-manifest.json") continue;
      const from = resolve(folder, file);
      if (relative(folder, from).startsWith("..")) {
        throw new Error(`package.json "files" leaves the folder: ${file}`);
      }
      if (!existsSync(from)) throw new Error(`${from} is missing; build the plugin first`);
      // A linked parent folder would copy a file from elsewhere on this computer into the package.
      if (relative(realPath(folder), realPath(from)).startsWith("..")) {
        throw new Error(`package.json "files" leaves the folder through a link: ${file}`);
      }
      cpSync(from, join(content, file), { recursive: true });
    }
    const { entry } = manifest;
    const program =
      entry.kind !== "process"
        ? undefined
        : entry.command === "node"
          ? entry.args[0]
          : entry.command;
    if (entry.kind === "process" && (program === undefined || program.startsWith("-"))) {
      throw new Error('the first of "entry.args" must be the plugin\'s entry file');
    }
    if (
      program !== undefined &&
      !statSync(join(content, program), { throwIfNoEntry: false })?.isFile()
    ) {
      throw new Error(`package.json "files" does not ship the plugin's entry file: ${program}`);
    }
    writeFileSync(
      join(content, "plugin-manifest.json"),
      `${JSON.stringify(JSON.parse(source.toString("utf8")))}\n`,
    );
    const archive = join(staging, `${manifest.identity.id}-${manifest.identity.version}.tgz`);
    createSync({ cwd: content, file: archive, gzip: true, portable: true }, [...files]);
    return { archive, manifest };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

const archiveIn = (directory: string): string => {
  const names = readdirSync(directory).filter((name) => name.endsWith(".tgz"));
  const [only] = names;
  if (only === undefined || names.length > 1) {
    throw new Error(
      names.length === 0
        ? `no packaged archive (.tgz) in ${directory}; build it with node scripts/catalog.mjs`
        : `more than one archive in ${directory}; give the one to install`,
    );
  }
  return join(directory, only);
};

/**
 * The local archive a target names: a `.tgz`, a plugin folder (packed here), another folder that
 * holds exactly one archive, or a catalog id, found where the checkout builds its archives.
 * The catalog never causes a download; an archive that is not on this machine is refused.
 */
export function archiveOf(target: ExtensionTarget, checkout: Checkout | undefined): Archive {
  if (target.kind === "path") {
    const path = resolve(target.path);
    if (!statSync(path).isDirectory()) return readArchive(path);
    if (!existsSync(join(path, PLUGIN_FOLDER_MANIFEST))) return readArchive(archiveIn(path));
    return { ...readArchive(packFolder(path).archive), packedFrom: path };
  }
  const entry = checkout?.catalog.packages.find((item) => item.id === target.id);
  if (checkout === undefined || entry === undefined) {
    throw new Error("this catalog package is not available on this machine");
  }
  const name = `sypi-${entry.id}-${entry.version}.tgz`;
  const path = [
    join(checkout.root, ".cache", "catalog", name),
    join(checkout.root, "plugins", entry.id, name),
  ].find((candidate) => existsSync(candidate));
  if (path === undefined) {
    throw new Error(
      `${name} is not built here; build it with node scripts/catalog.mjs --package ${entry.id} (nothing is downloaded)`,
    );
  }
  const archive = readArchive(path);
  if (archive.sha256 !== entry.artifactSha256) {
    // Usually a cache built before the catalog was repinned; rebuilding it from source fixes that.
    throw new Error(
      `${name} does not match the digest the catalog pins (out of date?); rebuild it with node scripts/catalog.mjs --package ${entry.id}`,
    );
  }
  return { ...archive, entry };
}
