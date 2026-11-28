import { join } from "node:path";
import { analyze, type Report } from "./compare.ts";
import type { Configuration } from "./config.ts";
import { assemble, describe, load, type Loaded } from "./discover.ts";
import { ignorer, listing, readText, stat } from "./files.ts";
import { keysIn, type Found, type Usage } from "./usage.ts";

/** Node ids carry paths and are at most 256 bytes. */
const PATH_BYTES = 180;

export interface Scan {
  readonly report: Report;
  readonly at: number;
  /** More files or keys existed than the limits allow. */
  readonly capped: boolean;
  /** The parsed locale files, for a sync to build on. */
  readonly loaded: readonly Loaded[];
}

interface Stamp {
  readonly mtimeMs: number;
  readonly size: number;
}
const same = (a: Stamp | undefined, b: Stamp) => a?.mtimeMs === b.mtimeMs && a.size === b.size;

/** Reads the workspace's locale files and code; files that did not change are not read again. */
export class Scanner {
  private readonly locales = new Map<string, Stamp & { value: Loaded | string | undefined }>();
  private readonly code = new Map<string, Stamp & { found: Found[] }>();
  private last: { scan: Scan; signature: string } | undefined;

  constructor(
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  scan(config: Configuration, force = false): Scan {
    const signature = JSON.stringify(config);
    const now = this.clock();
    const last = this.last;
    if (
      last &&
      !force &&
      last.signature === signature &&
      now - last.scan.at < config.scanSeconds * 1000
    )
      return last.scan;
    if (last?.signature !== signature) {
      this.locales.clear();
      this.code.clear();
    }
    const ignored = ignorer(config.ignore);
    const paths = listing(this.workspace, config.maxFiles).filter(
      (path) => Buffer.byteLength(path) <= PATH_BYTES && !ignored(path),
    );
    const capped = paths.length > config.maxFiles;
    const listed = new Set(paths);
    const loaded: Loaded[] = [];
    const problems: string[] = [];
    const seen = new Set<string>();
    const rest: string[] = [];
    for (const path of paths.slice(0, config.maxFiles)) {
      const stamp = stat(join(this.workspace, path));
      if (!stamp) continue;
      seen.add(path);
      if (describe(path, config, listed) === undefined) {
        rest.push(path);
        continue;
      }
      let entry = this.locales.get(path);
      if (!entry || !same(entry, stamp)) {
        entry = { ...stamp, value: load(this.workspace, path, config, listed) };
        this.locales.set(path, entry);
      }
      if (typeof entry.value === "string") problems.push(entry.value);
      else if (entry.value) loaded.push(entry.value);
    }
    const project = assemble(loaded, config);
    project.problems.push(...problems);
    const usage = this.usage(rest, config);
    for (const path of this.locales.keys()) if (!seen.has(path)) this.locales.delete(path);
    for (const path of this.code.keys()) if (!seen.has(path)) this.code.delete(path);
    const scan: Scan = {
      report: analyze(project, usage, config),
      at: now,
      capped: capped || project.capped,
      loaded,
    };
    this.last = { scan, signature };
    return scan;
  }

  private usage(paths: readonly string[], config: Configuration): Usage {
    const keys = new Map<string, { path: string; line: number }>();
    const prefixes = new Map<string, { path: string; line: number }>();
    let files = 0;
    for (const path of paths) {
      const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
      if (!config.codeExtensions.includes(extension)) continue;
      const stamp = stat(join(this.workspace, path));
      if (!stamp || stamp.size > config.maxFileKiB * 1024) continue;
      let entry = this.code.get(path);
      if (!entry || !same(entry, stamp)) {
        let text: string | undefined;
        try {
          text = readText(join(this.workspace, path), stamp.size);
        } catch {
          text = undefined;
        }
        entry = { ...stamp, found: text === undefined ? [] : keysIn(text, extension, config) };
        this.code.set(path, entry);
      }
      files++;
      for (const found of entry.found) {
        const target = found.prefix ? prefixes : keys;
        if (!target.has(found.key)) target.set(found.key, { path, line: found.line });
      }
    }
    return { keys, prefixes, files };
  }
}
