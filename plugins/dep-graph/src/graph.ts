import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Configuration, Direction } from "./config.ts";
import { parse, type Ref } from "./parse.ts";
import { Resolver } from "./resolve.ts";
import { languageOf, list, matcher } from "./scan.ts";

/** The import graph of a workspace: who imports whom, file to file. */
export interface Deps {
  readonly files: readonly string[];
  readonly capped: boolean;
  /** Files each file imports, and files that import each file; both sorted. */
  readonly out: ReadonlyMap<string, readonly string[]>;
  readonly into: ReadonlyMap<string, readonly string[]>;
  readonly edges: number;
}

/** What one file's focus shows: a column per level, negative for importers, positive for imports. */
export interface Focus {
  readonly file: string;
  readonly level: ReadonlyMap<string, number>;
  /** Import edges between files the focus shows, importer first. */
  readonly edges: readonly (readonly [string, string])[];
}

interface Stamped {
  readonly stamp: string;
  readonly refs: readonly Ref[];
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Reads the workspace's imports; a file is parsed again only when its size or time changed. */
export class Scanner {
  private readonly cache = new Map<string, Stamped>();

  constructor(private readonly workspace: string) {}

  private refs(path: string, config: Configuration): readonly Ref[] {
    const language = languageOf(path);
    if (!language) return [];
    try {
      const file = join(this.workspace, path);
      const info = statSync(file);
      if (!info.isFile() || info.size > config.maxFileKiB * 1024) return [];
      const stamp = `${info.mtimeMs}:${info.size}`;
      const known = this.cache.get(path);
      if (known?.stamp === stamp) return known.refs;
      const refs = parse(language, readFileSync(file, "utf8"));
      this.cache.set(path, { stamp, refs });
      return refs;
    } catch {
      return [];
    }
  }

  scan(config: Configuration): Deps {
    const { files, capped, goMods } = list(this.workspace, config);
    const known = new Set(files);
    const modules = new Map<string, string>();
    for (const mod of goMods)
      try {
        const name = /^module\s+(\S+)/mu.exec(readFileSync(join(this.workspace, mod), "utf8"))?.[1];
        if (name) modules.set(mod, name.replaceAll('"', ""));
      } catch {
        // An unreadable go.mod only means its packages are not linked.
      }
    const resolver = new Resolver(known, modules);
    const out = new Map<string, string[]>();
    const into = new Map<string, string[]>();
    let edges = 0;
    for (const file of files) {
      const targets = new Set<string>();
      for (const ref of this.refs(file, config))
        for (const target of resolver.resolve(file, ref)) targets.add(target);
      const sorted = [...targets].toSorted(byName);
      out.set(file, sorted);
      edges += sorted.length;
      // Files come in sorted order, so each importers list is sorted as it grows.
      for (const target of sorted) {
        const importers = into.get(target);
        if (importers) importers.push(file);
        else into.set(target, [file]);
      }
    }
    for (const path of this.cache.keys()) if (!known.has(path)) this.cache.delete(path);
    return { files, capped, out, into, edges };
  }
}

const EMPTY: readonly string[] = [];
export const importsOf = (deps: Deps, file: string) => deps.out.get(file) ?? EMPTY;
export const importersOf = (deps: Deps, file: string) => deps.into.get(file) ?? EMPTY;

/** The file a person named: exact, or the one file whose path ends with it. */
export function find(deps: Deps, name: string): { file?: string; candidates: string[] } {
  const wanted = name.replaceAll("\\", "/").replace(/^\.\//u, "").replace(/^\/+/u, "");
  if (deps.out.has(wanted)) return { file: wanted, candidates: [] };
  const ends = deps.files.filter((file) => file.endsWith(`/${wanted}`));
  if (ends.length === 1 && ends[0] !== undefined) return { file: ends[0], candidates: [] };
  const part = wanted.toLowerCase();
  const like =
    ends.length > 0 ? ends : deps.files.filter((file) => file.toLowerCase().includes(part));
  return { candidates: like.slice(0, 5) };
}

/** Breadth-first: each file reached within `depth` steps along `next`, with its distance. */
function reach(start: string, depth: number, next: (file: string) => readonly string[]) {
  const level = new Map<string, number>([[start, 0]]);
  let front = [start];
  for (let step = 1; step <= depth && front.length > 0; step += 1) {
    const found: string[] = [];
    for (const file of front)
      for (const target of next(file))
        if (!level.has(target)) {
          level.set(target, step);
          found.push(target);
        }
    front = found;
  }
  return level;
}

/** Everything within `depth` imports of `file`, in the direction asked. */
export function focus(deps: Deps, file: string, direction: Direction, depth: number): Focus {
  const level = new Map<string, number>([[file, 0]]);
  const downstream =
    direction === "in" ? new Map<string, number>() : reach(file, depth, (f) => importsOf(deps, f));
  const upstream =
    direction === "out"
      ? new Map<string, number>()
      : reach(file, depth, (f) => importersOf(deps, f));
  for (const [target, step] of downstream) if (step > 0) level.set(target, step);
  for (const [source, step] of upstream)
    if (step > 0 && (level.get(source) ?? Infinity) > step) level.set(source, -step);
  const edges: (readonly [string, string])[] = [];
  for (const source of level.keys())
    for (const target of importsOf(deps, source))
      if (level.has(target)) edges.push([source, target]);
  return { file, level, edges };
}

/** Files that import `file`, directly or through others, with how many steps away. */
export function dependents(deps: Deps, file: string, depth: number): ReadonlyMap<string, number> {
  const level = reach(file, depth, (f) => importersOf(deps, f));
  level.delete(file);
  return level;
}

export interface Cycle {
  /** One shortest loop through the group, first file repeated last. */
  readonly path: readonly string[];
  /** Files in the group that import each other round and round. */
  readonly size: number;
}

/** Import cycles: each strongly connected group of files with more than one member. */
export function cycles(deps: Deps): { cycles: Cycle[]; members: ReadonlyMap<string, number> } {
  // Tarjan without recursion, so a long import chain cannot overflow the stack.
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const open: string[] = [];
  const onOpen = new Set<string>();
  const groups: string[][] = [];
  let counter = 0;
  for (const root of deps.files) {
    if (index.has(root)) continue;
    const work: { file: string; next: number }[] = [{ file: root, next: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    open.push(root);
    onOpen.add(root);
    while (work.length > 0) {
      const top = work[work.length - 1] as { file: string; next: number };
      const targets = importsOf(deps, top.file);
      const target = targets[top.next];
      if (target !== undefined) {
        top.next += 1;
        if (!index.has(target)) {
          index.set(target, counter);
          low.set(target, counter);
          counter += 1;
          open.push(target);
          onOpen.add(target);
          work.push({ file: target, next: 0 });
        } else if (onOpen.has(target))
          low.set(top.file, Math.min(low.get(top.file) ?? 0, index.get(target) ?? 0));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.file, Math.min(low.get(parent.file) ?? 0, low.get(top.file) ?? 0));
      if (low.get(top.file) === index.get(top.file)) {
        const group: string[] = [];
        for (let member = open.pop(); member !== undefined; member = open.pop()) {
          onOpen.delete(member);
          group.push(member);
          if (member === top.file) break;
        }
        if (group.length > 1) groups.push(group);
      }
    }
  }
  const found = groups.map((group): Cycle => {
    const inside = new Set(group);
    const start = group.toSorted(byName)[0] as string;
    // Shortest way back to `start`, found by walking out from it.
    const came = new Map<string, string>();
    let front = [start];
    while (front.length > 0 && !came.has(start)) {
      const nextFront: string[] = [];
      for (const file of front)
        for (const target of importsOf(deps, file))
          if (inside.has(target) && !came.has(target)) {
            came.set(target, file);
            nextFront.push(target);
          }
      front = nextFront;
    }
    const chain: string[] = [];
    for (let at = came.get(start); at !== undefined && at !== start; at = came.get(at))
      chain.unshift(at);
    return { path: [start, ...chain, start], size: group.length };
  });
  return {
    cycles: found.toSorted((a, b) => b.size - a.size || byName(a.path[0] ?? "", b.path[0] ?? "")),
    members: new Map(groups.flatMap((group, at) => group.map((file) => [file, at] as const))),
  };
}

/** The files most files import, most first. */
export function busiest(deps: Deps, rows: number) {
  return deps.files
    .map((file) => ({
      file,
      in: importersOf(deps, file).length,
      out: importsOf(deps, file).length,
    }))
    .filter((row) => row.in > 0)
    .toSorted((a, b) => b.in - a.in || byName(a.file, b.file))
    .slice(0, rows);
}

/** Files nothing imports, apart from the entry points that nothing is meant to. */
export function orphans(deps: Deps, entryPoints: readonly string[]): string[] {
  const entry = matcher(entryPoints);
  return deps.files.filter((file) => importersOf(deps, file).length === 0 && !entry(file));
}
