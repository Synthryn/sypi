import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Refusal } from "../../profiler/src/run.ts";
import type { Result } from "./parse.ts";

export interface Saved {
  readonly name: string;
  readonly suite: string;
  readonly results: readonly Result[];
}

const NAME = /^[A-Za-z0-9][\w.-]{0,63}$/u;

export function baselineName(value: unknown): string {
  if (typeof value !== "string" || !NAME.test(value))
    throw new Refusal("A baseline name is up to 64 letters, digits, dots, dashes or underscores.");
  return value;
}

/** Named baselines: one JSON file each in the plugin's data folder. */
export class Baselines {
  private readonly directory: string;
  constructor(dataDirectory: string) {
    this.directory = join(dataDirectory, "baselines");
  }

  private file(name: string) {
    return join(this.directory, `${baselineName(name)}.json`);
  }

  names(): string[] {
    try {
      return readdirSync(this.directory)
        .filter((file) => file.endsWith(".json"))
        .map((file) => file.slice(0, -5))
        .toSorted((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  }

  load(name: string): Saved {
    let text: string;
    try {
      text = readFileSync(this.file(name), "utf8");
    } catch {
      const known = this.names();
      throw new Refusal(
        `No baseline named ${name}.${known.length === 0 ? " None saved yet." : ` Saved: ${known.join(", ")}.`}`,
      );
    }
    const saved = JSON.parse(text) as Saved;
    if (!Array.isArray(saved.results)) throw new Refusal(`Baseline ${name} is damaged.`);
    return saved;
  }

  /** Writes the baseline (replacing one of that name) and removes the oldest beyond `keep`. */
  save(saved: Saved, keep: number): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const target = this.file(saved.name);
    writeFileSync(`${target}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    renameSync(`${target}.tmp`, target);
    const old = this.names()
      .filter((name) => name !== saved.name)
      .map((name) => ({ name, at: statSync(this.file(name)).mtimeMs }))
      .toSorted((a, b) => a.at - b.at);
    for (const { name } of old.slice(0, Math.max(0, old.length + 1 - keep)))
      rmSync(this.file(name), { force: true });
  }
}
