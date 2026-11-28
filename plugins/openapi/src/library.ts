import { randomUUID } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rmdir, stat, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Configuration, Remote } from "./config.ts";
import { readSpec } from "./normalize.ts";
import { Refusal, type Spec } from "./spec.ts";

export interface Entry {
  /** What a person or the model calls it: a workspace-relative path, or a remote's name. */
  readonly name: string;
  readonly kind: "file" | "remote";
  readonly remote?: Remote;
}

/** Fetches a remote spec's text through the host (its network consent applies). */
export type Fetch = (remote: Remote, saveTo: string) => Promise<{ status: number }>;

export const SPEC_EXTENSION = /\.(json|ya?ml)$/iu;
const VERSION_LINE = /(^|[{,])\s*["']?(openapi|swagger)["']?\s*:\s*["']?[23]/imu;
const SKIM_BYTES = 8192;
const MAX_FOLDERS = 3000;

/** The start of a file, to tell a spec from any other JSON or YAML without parsing it. */
function skim(path: string): string {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(SKIM_BYTES);
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, SKIM_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

/** A file that stays inside the workspace after links are followed: its real path and the path relative to the workspace. */
export async function inside(
  workspace: string,
  name: string,
): Promise<{ path: string; rel: string }> {
  const path = isAbsolute(name) ? name : join(workspace, name);
  const real = await realpath(path).catch(() => {
    throw new Refusal(`${name} was not found in the workspace`);
  });
  const root = await realpath(workspace);
  const rel = relative(root, real);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
    throw new Refusal(`${name} is outside the workspace`);
  return { path: real, rel: rel.split(sep).join("/") };
}

/** Finds, reads and remembers the specs of a workspace. */
export class Library {
  private readonly files = new Map<string, { stamp: string; spec: Spec }>();
  private readonly remotes = new Map<string, { at: number; url: string; spec: Spec }>();
  constructor(
    readonly workspace: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Spec files by relative path: breadth first, bounded in depth and in folders visited. */
  private async scan(config: Configuration): Promise<string[]> {
    const names = new RegExp(config.discoverNames, "iu");
    const found: string[] = [];
    let queue: { dir: string; depth: number }[] = [{ dir: "", depth: 0 }];
    let visited = 0;
    while (queue.length > 0 && visited < MAX_FOLDERS) {
      const next: typeof queue = [];
      for (const { dir, depth } of queue) {
        visited++;
        const entries = await readdir(join(this.workspace, dir), { withFileTypes: true }).catch(
          () => [],
        );
        for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
          const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
          if (entry.isDirectory()) {
            if (depth < config.discoverDepth && !config.excludeFolders.includes(entry.name))
              next.push({ dir: rel, depth: depth + 1 });
          } else if (entry.isFile() && SPEC_EXTENSION.test(entry.name) && names.test(entry.name)) {
            try {
              if (VERSION_LINE.test(skim(join(this.workspace, rel)))) found.push(rel);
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

  /** The specs on offer: the ones the settings name, the ones found, `extra` (opened by hand), then the remotes. */
  async list(config: Configuration, extra: readonly string[] = []): Promise<Entry[]> {
    const files = [...config.specs, ...extra, ...(config.discover ? await this.scan(config) : [])];
    return [
      ...[...new Set(files)].map((name): Entry => ({ name, kind: "file" })),
      ...config.remotes.map((remote): Entry => ({ name: remote.name, kind: "remote", remote })),
    ];
  }

  /** The entry a name picks: exactly, or by its end when that is unambiguous. */
  pick(entries: readonly Entry[], wanted: string): Entry {
    const exact = entries.find((entry) => entry.name === wanted);
    if (exact) return exact;
    const ends = entries.filter(
      (entry) =>
        entry.name.endsWith(`/${wanted}`) || entry.name.toLowerCase() === wanted.toLowerCase(),
    );
    if (ends.length === 1 && ends[0]) return ends[0];
    const names = entries.map((entry) => entry.name).join(", ");
    throw new Refusal(
      ends.length > 1
        ? `${wanted} matches several specs: ${ends.map((entry) => entry.name).join(", ")}`
        : `No spec named ${wanted}. Specs: ${names === "" ? "none found" : names}.`,
    );
  }

  async load(entry: Entry, config: Configuration, fetch?: Fetch): Promise<Spec> {
    return entry.kind === "remote" && entry.remote
      ? this.loadRemote(entry.remote, config, fetch)
      : this.loadFile(entry.name, config);
  }

  private async loadFile(name: string, config: Configuration): Promise<Spec> {
    const { path, rel } = await inside(this.workspace, name);
    const info = await stat(path);
    if (!info.isFile()) throw new Refusal(`${name} is not a file`);
    if (info.size > config.maxSpecBytes)
      throw new Refusal(
        `${name} is ${info.size} bytes; the limit is maxSpecBytes (${config.maxSpecBytes})`,
      );
    const stamp = `${info.mtimeMs}:${info.size}`;
    const known = this.files.get(path);
    if (known?.stamp === stamp) return known.spec;
    const spec = readSpec(await readFile(path, "utf8"), {
      name,
      path: rel,
      origin: "",
      untagged: config.untagged,
    });
    if (this.files.size > 32) this.files.clear();
    this.files.set(path, { stamp, spec });
    return spec;
  }

  /** The host saves a response to a file it creates: a fresh name in the cache folder, read and removed. */
  private async loadRemote(remote: Remote, config: Configuration, fetch?: Fetch): Promise<Spec> {
    const known = this.remotes.get(remote.name);
    if (
      known &&
      known.url === remote.url &&
      this.now() - known.at < config.remoteCacheMinutes * 60_000
    )
      return known.spec;
    if (!fetch) throw new Refusal(`${remote.name} can only be loaded by a call the host admitted`);
    const dir = join(await realpath(this.workspace), config.cacheDir);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${randomUUID()}.spec`);
    try {
      const { status } = await fetch(remote, file);
      if (status < 200 || status > 299) throw new Refusal(`${remote.url} answered HTTP ${status}`);
      const info = await stat(file).catch(() => undefined);
      if (!info) throw new Refusal(`${remote.url} sent no body`);
      if (info.size > config.maxSpecBytes)
        throw new Refusal(
          `${remote.name} is ${info.size} bytes; the limit is maxSpecBytes (${config.maxSpecBytes})`,
        );
      const spec = readSpec(await readFile(file, "utf8"), {
        name: remote.name,
        path: "",
        origin: remote.url,
        untagged: config.untagged,
      });
      this.remotes.set(remote.name, { at: this.now(), url: remote.url, spec });
      return spec;
    } finally {
      await unlink(file).catch(() => undefined);
      await rmdir(dir).catch(() => undefined);
    }
  }
}
