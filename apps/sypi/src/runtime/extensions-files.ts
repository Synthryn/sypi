import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { failure, type ControlResult } from "./control.ts";
import type {
  ExtensionDetails,
  ExtensionListing,
  ExtensionOffer,
  ExtensionReview,
  ExtensionReviewResult,
  ExtensionsSource,
  ExtensionSurfaces,
  ExtensionTarget,
  InstalledExtension,
} from "./extensions.ts";

const MANIFESTS = ["plugin-manifest.json", "sypi-plugin.json"] as const;
const SURFACES = "client-surfaces.json";
const INSTALL = ".sypi-install.json";
const SKIPPED = new Set(["node_modules", ".git"]);
const ID = /^[a-z][a-z0-9-]{0,63}$/u;
const SEGMENT = /^[a-z][a-z0-9-]*$/u;
const MAX_FILES = 2000;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The files under `directory`, relative and sorted, without dependency folders. */
async function filesOf(directory: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (SKIPPED.has(entry.name) || entry.name === INSTALL) continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) found.push(relative(directory, path));
      if (found.length > MAX_FILES) throw new Error(`more than ${MAX_FILES} files`);
    }
  };
  await walk(directory);
  return found;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

function surfacesOf(value: unknown): ExtensionSurfaces {
  const input = record(value);
  const segments = list(input?.["statusSegments"]).flatMap((item) => {
    const entry = record(item);
    const id = text(entry?.["id"]);
    return SEGMENT.test(id) ? [{ id, text: text(entry?.["text"]) }] : [];
  });
  const actions = list(input?.["actions"]).flatMap((item) => {
    const entry = record(item);
    const id = text(entry?.["id"]);
    const command = text(entry?.["command"]);
    return SEGMENT.test(id) && command !== ""
      ? [{ id, title: text(entry?.["title"]) || id, command }]
      : [];
  });
  return { statusSegments: segments, actions };
}

/** What the package in `directory` declares: its manifest, the optional client surfaces file and its files. */
export async function readExtension(directory: string): Promise<ExtensionDetails> {
  let manifest: Record<string, unknown> | undefined;
  for (const name of MANIFESTS) {
    const read = await readJson(join(directory, name)).catch(() => undefined);
    manifest = record(read);
    if (manifest !== undefined) break;
  }
  if (manifest === undefined) throw new Error(`no ${MANIFESTS[0]} in ${directory}`);
  const identity = record(manifest["identity"]);
  const id = text(identity?.["id"]);
  if (!ID.test(id)) throw new Error("the package has no valid id");
  const version = text(identity?.["version"]);
  if (version === "") throw new Error("the package has no version");
  const entry = record(manifest["entry"]);
  const program =
    entry?.["kind"] === "process"
      ? [text(entry["command"]), ...list(entry["args"]).map(text)].join(" ")
      : undefined;
  const surfaces = await readJson(join(directory, SURFACES)).then(surfacesOf, () =>
    surfacesOf(undefined),
  );
  const description =
    text(manifest["description"]) || text(record(manifest["ui"])?.["description"]);
  return {
    id,
    name: text(identity?.["name"]) || id,
    version,
    description,
    permissions:
      manifest["permissionMode"] === "inherit-profile"
        ? { mode: "inherit-profile" }
        : {
            mode: "required",
            capabilities: list(manifest["requestedCapabilities"]).map(text).filter(Boolean),
          },
    program,
    files: await filesOf(directory),
    commands: list(manifest["commands"]).map((item) => ({
      name: text(record(item)?.["name"]),
      description: text(record(item)?.["description"]),
    })),
    tools: list(manifest["tools"]).map((item) => ({
      name: text(record(item)?.["contributionId"]),
      description: text(record(item)?.["description"]),
    })),
    surfaces,
  };
}

/** The catalog file and plugin folders of the checkout that holds `from`, when it is one. */
export function checkoutCatalog(from: string): {
  readonly catalogFile?: string;
  readonly pluginsRoot?: string;
} {
  for (let directory = resolve(from); ; directory = dirname(directory)) {
    const catalogFile = join(directory, "catalog", "packages.json");
    if (existsSync(catalogFile)) return { catalogFile, pluginsRoot: join(directory, "plugins") };
    if (dirname(directory) === directory) return {};
  }
}

interface InstallRecord {
  readonly enabled: boolean;
  readonly source: ExtensionTarget;
}

/**
 * Extensions kept in `<home>/extensions/<id>/`, each a copy of the package folder plus a small
 * install record. A catalog entry installs from the `<plugins>/<id>` folder next to the catalog;
 * one that is not there is refused, because nothing is downloaded.
 */
export function createExtensionDirectory(options: {
  readonly home: string;
  /** The `catalog/packages.json` of this checkout, when there is one. */
  readonly catalogFile?: string;
  /** Where catalog packages live as folders: `<pluginsRoot>/<id>`. */
  readonly pluginsRoot?: string;
}): ExtensionsSource {
  const root = join(options.home, "extensions");
  const pending = new Map<string, { review: ExtensionReview; directory: string }>();

  const offers = async (): Promise<readonly ExtensionOffer[]> => {
    if (options.catalogFile === undefined) return [];
    const catalog = record(await readJson(options.catalogFile).catch(() => undefined));
    return list(catalog?.["packages"]).flatMap((item) => {
      const entry = record(item);
      const id = text(entry?.["id"]);
      return ID.test(id)
        ? [{ id, version: text(entry?.["version"]), description: text(entry?.["description"]) }]
        : [];
    });
  };
  const recordOf = async (id: string): Promise<InstallRecord | undefined> => {
    const read = record(await readJson(join(root, id, INSTALL)).catch(() => undefined));
    const source = record(read?.["source"]);
    if (read === undefined || source === undefined) return undefined;
    return {
      enabled: read["enabled"] !== false,
      source:
        source["kind"] === "catalog"
          ? { kind: "catalog", id: text(source["id"]) }
          : { kind: "path", path: text(source["path"]) },
    };
  };
  const writeRecord = (id: string, value: InstallRecord): Promise<void> =>
    writeFile(join(root, id, INSTALL), JSON.stringify(value));
  const directoryOf = (target: ExtensionTarget): string | undefined =>
    target.kind === "path"
      ? resolve(target.path)
      : options.pluginsRoot === undefined || !ID.test(target.id)
        ? undefined
        : join(options.pluginsRoot, target.id);

  return {
    async list(): Promise<ExtensionListing> {
      try {
        const names = await readdir(root).catch(() => [] as string[]);
        const installed: InstalledExtension[] = [];
        for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
          const meta = await recordOf(name);
          if (meta === undefined) continue;
          installed.push({ ...(await readExtension(join(root, name))), ...meta });
        }
        return { ok: true, installed, offers: await offers() };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    async review(target): Promise<ExtensionReviewResult> {
      const directory = directoryOf(target);
      if (directory === undefined) {
        return { ok: false, reason: "this catalog package is not available on this machine" };
      }
      try {
        const details = await readExtension(directory);
        const token = randomUUID();
        const review: ExtensionReview = {
          token,
          target,
          details,
          installedVersion: (await readExtension(join(root, details.id)).catch(() => undefined))
            ?.version,
        };
        pending.set(token, { review, directory });
        return { ok: true, review };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    async install(token): Promise<ControlResult> {
      const held = pending.get(token);
      if (held === undefined) return { ok: false, reason: "review the package first" };
      pending.delete(token);
      const { details } = held.review;
      try {
        // The folder may have changed since the review; what the review showed is what is installed.
        const now = await readExtension(held.directory);
        if (JSON.stringify(now) !== JSON.stringify(details)) {
          return { ok: false, reason: "the package changed after the review; review it again" };
        }
        const previous = await recordOf(details.id);
        const target = join(root, details.id);
        await rm(target, { recursive: true, force: true });
        await mkdir(root, { recursive: true });
        await cp(held.directory, target, {
          recursive: true,
          filter: (path) => !SKIPPED.has(path.split(/[\\/]/u).at(-1) ?? ""),
        });
        await writeRecord(details.id, {
          enabled: previous?.enabled ?? true,
          source: held.review.target,
        });
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    async setEnabled(id, enabled): Promise<ControlResult> {
      try {
        const meta = await recordOf(id);
        if (meta === undefined) return { ok: false, reason: "that extension is not installed" };
        await writeRecord(id, { ...meta, enabled });
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    async remove(id): Promise<ControlResult> {
      if (!ID.test(id)) return { ok: false, reason: "that extension is not installed" };
      try {
        await rm(join(root, id), { recursive: true, force: true });
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
