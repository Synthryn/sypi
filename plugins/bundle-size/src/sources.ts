import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Configuration } from "./config.ts";
import { parseStats, type Format, type Output, type Parsed, type Part } from "./formats.ts";
import { Sizes } from "./sizes.ts";

/** A call or command the plugin turns down with words the person or the model can act on. */
export class Refusal extends Error {}

/** One build's size: its files and the modules inside them, with totals. */
export interface Bundle {
  readonly format: Format;
  /** The stats file or folder, relative to the workspace. */
  readonly source: string;
  readonly outputs: readonly Output[];
  readonly modules: readonly Part[];
  readonly total: number;
  /** Absent when a file could not be measured. */
  readonly gzip: number | undefined;
  readonly brotli: number | undefined;
}

const MIB = 1024 * 1024;
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

/** Finds a build in the workspace: a bundler's stats file or a plain build folder. */
export class Sources {
  private readonly sizes = new Sizes();
  private readonly root: string;

  constructor(workspace: string) {
    try {
      this.root = realpathSync(workspace);
    } catch {
      this.root = resolve(workspace);
    }
  }

  /** Whether `path` is inside the workspace once links are followed. */
  private inside(path: string): boolean {
    try {
      const at = relative(this.root, realpathSync(path));
      return at !== ".." && !at.startsWith("../") && !isAbsolute(at);
    } catch {
      return false;
    }
  }

  private clean(path: string): string {
    const slashed = path.replaceAll("\\", "/");
    const local = slashed.startsWith(`${this.root}/`)
      ? slashed.slice(this.root.length + 1)
      : slashed;
    return local.startsWith("./") ? local.slice(2) : local;
  }

  private label = (path: string) => relative(this.root, path) || ".";

  private bundle(
    format: Format,
    path: string,
    outputs: readonly Output[],
    parts: readonly Part[],
  ): Bundle {
    const merged = new Map<string, Part>();
    for (const part of parts) {
      const key = this.clean(part.path);
      const known = merged.get(key);
      merged.set(
        key,
        known
          ? {
              path: key,
              bytes: known.bytes + part.bytes,
              ...(known.gzip !== undefined && part.gzip !== undefined
                ? { gzip: known.gzip + part.gzip }
                : {}),
              ...(known.brotli !== undefined && part.brotli !== undefined
                ? { brotli: known.brotli + part.brotli }
                : {}),
            }
          : { ...part, path: key },
      );
    }
    const modules = [...merged.values()];
    const known = (pick: (output: Output) => number | undefined) =>
      outputs.length > 0 && outputs.every((output) => pick(output) !== undefined)
        ? sum(outputs.map((output) => pick(output) ?? 0))
        : undefined;
    return {
      format,
      source: this.label(path),
      outputs,
      modules,
      total:
        outputs.length > 0 ? sum(outputs.map((o) => o.bytes)) : sum(modules.map((m) => m.bytes)),
      gzip: known((output) => output.gzip),
      brotli: known((output) => output.brotli),
    };
  }

  /** Output files measured where they are on disk, beside the stats file or in the workspace. */
  private measured(parsed: Parsed, stats: string, config: Configuration): Output[] {
    const dirs = [parsed.outputPath, dirname(stats), this.root].filter(
      (dir): dir is string => dir !== undefined,
    );
    return parsed.outputs.map((output) => {
      if (output.gzip !== undefined) return output;
      for (const dir of dirs) {
        const file = resolve(dir, output.name);
        if (!existsSync(file) || !this.inside(file)) continue;
        const found = this.sizes.measure(file, config.brotliQuality, config.maxCompressMiB * MIB);
        if (found) return { ...output, ...found };
      }
      return output;
    });
  }

  private stats(path: string, config: Configuration): Bundle {
    const info = statSync(path);
    if (info.size > config.maxStatsMiB * MIB)
      throw new Refusal(
        `${this.label(path)} is larger than the maxStatsMiB setting (${config.maxStatsMiB} MiB).`,
      );
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new Refusal(`${this.label(path)} is not JSON.`);
    }
    const ends = config.ignoreExtensions.map((end) => end.toLowerCase());
    const parsed = parseStats(json, (name) => ends.some((end) => name.toLowerCase().endsWith(end)));
    if (!parsed)
      throw new Refusal(
        `${this.label(path)} is not an esbuild metafile, a webpack stats.json or a rollup/vite visualizer raw-data file.`,
      );
    return this.bundle(parsed.format, path, this.measured(parsed, path, config), parsed.modules);
  }

  /** A plain build folder: every file measured, gzip and brotli included. */
  private folder(path: string, config: Configuration): Bundle {
    const ends = config.ignoreExtensions.map((end) => end.toLowerCase());
    const files: string[] = [];
    const visit = (dir: string, depth: number) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
        if (entry.name.startsWith(".") || files.length >= config.maxFiles) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < 12) visit(full, depth + 1);
        } else if (entry.isFile() && !ends.some((end) => entry.name.toLowerCase().endsWith(end)))
          files.push(full);
      }
    };
    visit(path, 0);
    if (files.length === 0)
      throw new Refusal(
        `${this.label(path)} holds no files to measure (ignoring ${ends.join(", ")}).`,
      );
    const outputs = files.map((file) => {
      const found = this.sizes.measure(file, config.brotliQuality, config.maxCompressMiB * MIB);
      return {
        name: this.label(file),
        bytes: statSync(file).size,
        ...found,
      };
    });
    return this.bundle(
      "folder",
      path,
      outputs,
      outputs.map(({ name, bytes, gzip, brotli }) => ({
        path: name,
        bytes,
        ...(gzip === undefined ? {} : { gzip }),
        ...(brotli === undefined ? {} : { brotli }),
      })),
    );
  }

  /** The named stats file or folder, else the first configured stats file that reads, else a build folder. */
  load(config: Configuration, requested: string | undefined): Bundle {
    if (requested !== undefined && requested.trim() !== "") {
      const target = resolve(this.root, requested.trim());
      if (!existsSync(target) || !this.inside(target))
        throw new Refusal(`${requested} is not a file or folder in the workspace.`);
      return statSync(target).isDirectory()
        ? this.folder(target, config)
        : this.stats(target, config);
    }
    const why: string[] = [];
    for (const name of config.statsFiles) {
      const file = resolve(this.root, name);
      if (!existsSync(file) || !statSync(file).isFile() || !this.inside(file)) continue;
      try {
        return this.stats(file, config);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        why.push(error.message);
      }
    }
    for (const name of config.distDirs) {
      const dir = resolve(this.root, name);
      if (!existsSync(dir) || !statSync(dir).isDirectory() || !this.inside(dir)) continue;
      try {
        return this.folder(dir, config);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        why.push(error.message);
      }
    }
    throw new Refusal(
      [
        `No bundle stats or build folder found (looked for ${[...config.statsFiles, ...config.distDirs].join(", ") || "nothing: both lists are empty"}).`,
        ...why,
        "Write one with esbuild's metafile, webpack --json, or rollup-plugin-visualizer's raw-data template, or name a file or folder.",
      ].join(" "),
    );
  }

  /** Where the workspace is, with links resolved: package folders under it are read for versions. */
  get workspace(): string {
    return this.root;
  }
}
