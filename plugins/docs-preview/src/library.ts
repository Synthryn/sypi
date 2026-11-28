import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import type { Configuration } from "./config.ts";
import { parseDoc, type Doc } from "./markdown.ts";

const posix = (path: string) => path.split(sep).join("/");

/** `*` matches inside a name, anything else is literal. */
const matcher = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/gu, "\\$&").replaceAll("*", ".*")}$`, "iu");

export interface Listing {
  /** Workspace-relative paths with `/`, the README first. */
  readonly docs: readonly string[];
  readonly capped: boolean;
}

const rank = (path: string) => (/^readme[^/]*$/iu.test(path) ? 0 : 1);

/** The workspace's Markdown files and their parsed forms; one reader per workspace. */
export class Library {
  private listing: { at: number; key: string; value: Listing } | undefined;
  private readonly parsed = new Map<string, { stamp: string; doc: Doc }>();

  constructor(
    readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** A workspace-relative path as an absolute one, when it stays inside the workspace once links are followed. */
  resolve(path: string): string | undefined {
    if (isAbsolute(path)) return undefined;
    try {
      const base = realpathSync(this.workspace);
      const real = realpathSync(join(base, path));
      const inside = relative(base, real);
      return inside.startsWith("..") || isAbsolute(inside) ? undefined : real;
    } catch {
      return undefined;
    }
  }

  isDoc(path: string, config: Configuration): boolean {
    return config.extensions.includes(extname(path).slice(1).toLowerCase());
  }

  scan(config: Configuration, force = false): Listing {
    const key = JSON.stringify([
      config.docRoots,
      config.extensions,
      config.ignore,
      config.maxFiles,
    ]);
    const now = this.clock();
    if (
      !force &&
      this.listing &&
      this.listing.key === key &&
      now - this.listing.at < config.scanSeconds * 1000
    )
      return this.listing.value;
    const skip = config.ignore.map(matcher);
    const found: string[] = [];
    let capped = false;
    const walk = (path: string) => {
      if (capped) return;
      let stat;
      try {
        stat = lstatSync(join(this.workspace, path));
      } catch {
        return;
      }
      if (stat.isSymbolicLink()) return;
      if (stat.isDirectory()) {
        let names: string[];
        try {
          names = readdirSync(join(this.workspace, path)).toSorted();
        } catch {
          return;
        }
        for (const name of names)
          if (!skip.some((pattern) => pattern.test(name)))
            walk(path === "" ? name : `${path}/${name}`);
      } else if (stat.isFile() && this.isDoc(path, config)) {
        if (found.length >= config.maxFiles) capped = true;
        else found.push(path);
      }
    };
    for (const root of config.docRoots) {
      const clean = posix(root)
        .replace(/^\.\/+/u, "")
        .replace(/\/+$/u, "");
      if (clean !== "" && !clean.startsWith("..") && !isAbsolute(clean)) walk(clean);
    }
    const unique = [...new Set(found)].toSorted((a, b) => {
      return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
    });
    const value = { docs: unique, capped };
    this.listing = { at: now, key, value };
    return value;
  }

  /** The parsed document at a workspace-relative path; undefined when missing, outside the workspace or too large. */
  doc(path: string, config: Configuration): Doc | undefined {
    const real = this.resolve(path);
    if (!real) return undefined;
    try {
      const stat = statSync(real);
      if (!stat.isFile() || stat.size > config.maxFileKiB * 1024) return undefined;
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const held = this.parsed.get(path);
      if (held?.stamp === stamp) return held.doc;
      const doc = parseDoc(readFileSync(real, "utf8"));
      if (this.parsed.size > 200) this.parsed.clear();
      this.parsed.set(path, { stamp, doc });
      return doc;
    } catch {
      return undefined;
    }
  }

  /** The workspace-relative path of a picture the panel may draw, or undefined. */
  picture(path: string, config: Configuration): string | undefined {
    if (!config.imageExtensions.includes(extname(path).slice(1).toLowerCase())) return undefined;
    const real = this.resolve(path);
    if (!real) return undefined;
    try {
      const stat = statSync(real);
      if (!stat.isFile() || stat.size > config.maxImageKiB * 1024) return undefined;
      return posix(relative(realpathSync(this.workspace), real));
    } catch {
      return undefined;
    }
  }
}
