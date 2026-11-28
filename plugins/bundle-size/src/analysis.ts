import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Configuration, Units } from "./config.ts";
import type { Bundle } from "./sources.ts";

/** A byte count as KiB/MiB (1024) or kB/MB (1000). */
export function bytesText(bytes: number, units: Units): string {
  const base = units === "binary" ? 1024 : 1000;
  const names = units === "binary" ? ["B", "KiB", "MiB", "GiB"] : ["B", "kB", "MB", "GB"];
  let value = Math.abs(bytes);
  let at = 0;
  while (value >= base && at < names.length - 1) {
    value /= base;
    at += 1;
  }
  const digits =
    at === 0 ? String(Math.round(value)) : value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2);
  return `${bytes < 0 ? "-" : ""}${digits} ${names[at]}`;
}

export const signed = (bytes: number, units: Units) =>
  `${bytes > 0 ? "+" : ""}${bytesText(bytes, units)}`;

/** `part` of `whole` in percent with one digit; 0 when `whole` is 0. */
export const share = (part: number, whole: number) =>
  whole <= 0 ? "0%" : `${((part / whole) * 100).toFixed(1)}%`;

/** The package a module path sits in (the innermost node_modules folder), with its install folder. */
export function packageOf(path: string): { name: string; folder: string } | undefined {
  const marker = "node_modules/";
  const at = path.lastIndexOf(marker);
  if (at < 0) return undefined;
  const rest = path.slice(at + marker.length).split("/");
  const name = rest[0]?.startsWith("@") ? rest.slice(0, 2).join("/") : (rest[0] ?? "");
  if (name === "" || name.endsWith("@")) return undefined;
  return { name, folder: path.slice(0, at + marker.length) + name };
}

/** The treemap group of a module: its package, else its first `depth` folders. */
export function groupOf(path: string, depth: number): string {
  const found = packageOf(path);
  if (found) return found.name;
  const folders = path.split("/").slice(0, -1);
  return folders.length === 0 ? "(root)" : folders.slice(0, depth).join("/");
}

export function largest(bundle: Bundle, count: number) {
  return bundle.modules
    .toSorted((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1))
    .slice(0, count);
}

export interface Duplicate {
  readonly name: string;
  readonly copies: number;
  readonly versions: string;
  readonly bytes: number;
  /** What is saved by keeping only the biggest copy. */
  readonly wasted: number;
}

/** The version of a package copy: its package.json in the workspace, else a hint in a pnpm folder name. */
function versionOf(folder: string, name: string, workspace: string): string {
  if (!folder.startsWith("/") && !folder.split("/").includes("..")) {
    try {
      const file = join(workspace, folder, "package.json");
      if (statSync(file).size < 1024 * 1024) {
        const manifest: unknown = JSON.parse(readFileSync(file, "utf8"));
        const version =
          typeof manifest === "object" && manifest !== null && "version" in manifest
            ? manifest.version
            : undefined;
        if (typeof version === "string" && version.length <= 64) return version;
      }
    } catch {
      // not there: fall through to the folder name
    }
  }
  const pnpm = /\.pnpm\/[^/]*?@(\d[^/_]*)/u.exec(folder);
  return pnpm?.[1] ?? (name === "" ? "?" : "unknown");
}

/** Packages bundled from more than one install folder, biggest saving first. */
export function duplicates(bundle: Bundle, workspace: string): Duplicate[] {
  const byName = new Map<string, Map<string, number>>();
  for (const module of bundle.modules) {
    const found = packageOf(module.path);
    if (!found) continue;
    const copies = byName.get(found.name) ?? new Map<string, number>();
    copies.set(found.folder, (copies.get(found.folder) ?? 0) + module.bytes);
    byName.set(found.name, copies);
  }
  const out: Duplicate[] = [];
  for (const [name, copies] of byName) {
    if (copies.size < 2) continue;
    const bytes = [...copies.values()];
    const total = bytes.reduce((a, b) => a + b, 0);
    const versions = [...copies.keys()].map((folder) => versionOf(folder, name, workspace));
    out.push({
      name,
      copies: copies.size,
      versions: [...new Set(versions)].toSorted().join(", "),
      bytes: total,
      wasted: total - Math.max(...bytes),
    });
  }
  return out.toSorted((a, b) => b.wasted - a.wasted || (a.name < b.name ? -1 : 1));
}

/** A saved build to compare with. */
export interface Baseline {
  readonly savedAt: number;
  readonly source: string;
  readonly total: number;
  readonly gzip: number | undefined;
  readonly brotli: number | undefined;
  readonly modules: ReadonlyMap<string, number>;
  /** Whether only the biggest modules were kept. */
  readonly capped: boolean;
}

export interface Change {
  readonly path: string;
  readonly before: number;
  readonly after: number;
}

export interface Comparison {
  readonly total: number;
  readonly gzip: number | undefined;
  readonly brotli: number | undefined;
  /** Growth of the total in tenths of a percent. */
  readonly permille: number;
  /** Modules that grew, shrank, appeared or vanished, the biggest change first. */
  readonly changes: readonly Change[];
}

export function compare(bundle: Bundle, base: Baseline): Comparison {
  const floor = base.capped ? Math.min(...base.modules.values()) : 0;
  const changes: Change[] = [];
  const now = new Map(bundle.modules.map((module) => [module.path, module.bytes]));
  for (const [path, after] of now) {
    const before = base.modules.get(path) ?? 0;
    if (before === 0 && base.capped && after <= floor) continue;
    if (before !== after) changes.push({ path, before, after });
  }
  for (const [path, before] of base.modules)
    if (!now.has(path)) changes.push({ path, before, after: 0 });
  return {
    total: bundle.total - base.total,
    gzip:
      bundle.gzip !== undefined && base.gzip !== undefined ? bundle.gzip - base.gzip : undefined,
    brotli:
      bundle.brotli !== undefined && base.brotli !== undefined
        ? bundle.brotli - base.brotli
        : undefined,
    permille: base.total > 0 ? Math.round(((bundle.total - base.total) / base.total) * 1000) : 0,
    changes: changes.toSorted(
      (a, b) =>
        Math.abs(b.after - b.before) - Math.abs(a.after - a.before) || (a.path < b.path ? -1 : 1),
    ),
  };
}

export interface Finding {
  readonly id: "total" | "gzip" | "brotli" | "module" | "growth";
  readonly what: string;
  readonly value: number;
  readonly limit: number;
  readonly over: boolean;
}

/** Every budget that is set, with whether the build is over it; a module budget lists up to five modules. */
export function budgets(
  bundle: Bundle,
  comparison: Comparison | undefined,
  config: Configuration,
): Finding[] {
  const out: Finding[] = [];
  const add = (id: Finding["id"], what: string, value: number | undefined, limit: number) => {
    if (limit > 0 && value !== undefined) out.push({ id, what, value, limit, over: value > limit });
  };
  add("total", "Total size", bundle.total, config.budgetTotalKiB * 1024);
  add("gzip", "Gzip size", bundle.gzip, config.budgetGzipKiB * 1024);
  add("brotli", "Brotli size", bundle.brotli, config.budgetBrotliKiB * 1024);
  if (config.budgetModuleKiB > 0) {
    const big = largest(bundle, 5).filter((module) => module.bytes > config.budgetModuleKiB * 1024);
    for (const module of big)
      add("module", module.path, module.bytes, config.budgetModuleKiB * 1024);
    if (big.length === 0)
      out.push({
        id: "module",
        what: "Largest module",
        value: largest(bundle, 1)[0]?.bytes ?? 0,
        limit: config.budgetModuleKiB * 1024,
        over: false,
      });
  }
  if (config.maxGrowthPercent > 0 && comparison)
    out.push({
      id: "growth",
      what: "Growth since the baseline",
      value: comparison.permille,
      limit: config.maxGrowthPercent * 10,
      over: comparison.permille > config.maxGrowthPercent * 10,
    });
  return out;
}

/** One finding as a sentence. */
export function findingText(finding: Finding, units: Units): string {
  const state = finding.over ? "OVER" : "ok";
  if (finding.id === "growth")
    return `${state}: ${finding.what} ${signedPercent(finding.value)} (limit +${finding.limit / 10}%)`;
  return `${state}: ${finding.what} ${bytesText(finding.value, units)} (budget ${bytesText(finding.limit, units)})`;
}

export const signedPercent = (permille: number) =>
  `${permille > 0 ? "+" : ""}${(permille / 10).toFixed(1)}%`;
