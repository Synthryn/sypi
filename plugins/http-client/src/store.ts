import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NAME } from "./config.ts";
import type { Kind } from "./format.ts";

export interface SavedRequest {
  readonly name: string;
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly description: string;
}
export interface Collection {
  /** The environment whose variables requests use. */
  env: string;
  environments: Record<string, Record<string, string>>;
  requests: Record<string, SavedRequest>;
}
export interface Run {
  readonly n: number;
  readonly at: number;
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly ms: number;
  readonly size: number;
  readonly env: string;
  readonly kind: Kind;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly truncated: boolean;
}
interface Files {
  collections: Record<string, Collection>;
}
interface History {
  /** Runs by request key, newest last; the key order is least recently used first. */
  runs: Record<string, Run[]>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const allOf = (value: unknown, check: (item: unknown) => boolean) =>
  isRecord(value) && Object.values(value).every(check);
const isText = (value: unknown) => typeof value === "string";
const hasKinds = (
  value: unknown,
  texts: readonly string[],
  numbers: readonly string[] = [],
): value is Record<string, unknown> =>
  isRecord(value) &&
  texts.every((key) => isText(value[key])) &&
  numbers.every((key) => Number.isFinite(value[key]));
const isRequest = (value: unknown) =>
  hasKinds(value, ["name", "method", "url", "body", "description"]) &&
  allOf(value["headers"], isText);
const isCollection = (value: unknown) =>
  hasKinds(value, ["env"]) &&
  allOf(value["environments"], (variables) => allOf(variables, isText)) &&
  allOf(value["requests"], isRequest);
const isRun = (value: unknown) =>
  hasKinds(value, ["method", "url", "env", "kind", "body"], ["n", "at", "status", "ms", "size"]) &&
  typeof value["truncated"] === "boolean" &&
  allOf(value["headers"], isText);
const isFiles = (value: unknown): value is Files =>
  isRecord(value) && allOf(value["collections"], isCollection);
const isHistory = (value: unknown): value is History =>
  isRecord(value) && allOf(value["runs"], (runs) => Array.isArray(runs) && runs.every(isRun));

const LIMITS = { collections: 32, requests: 200, environments: 16, variables: 64, keys: 60 };
export class StoreError extends Error {}

/** Collections, environments and run history in two small JSON files in the package's data folder. */
export class Store {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private read<T>(file: string, fresh: T, valid: (value: unknown) => value is T): T {
    let text: string;
    try {
      text = readFileSync(join(this.dir, file), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return fresh;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!valid(parsed))
      throw new StoreError(
        `${file} in the package's data folder is unreadable; move it aside to start fresh.`,
      );
    return parsed;
  }
  private write(file: string, value: unknown) {
    const target = join(this.dir, file);
    writeFileSync(`${target}.tmp`, JSON.stringify(value));
    renameSync(`${target}.tmp`, target);
  }

  collectionNames(): string[] {
    return Object.keys(
      this.read("collections.json", { collections: {} }, isFiles).collections,
    ).toSorted();
  }
  collection(name: string): Collection {
    const found = this.read("collections.json", { collections: {} }, isFiles).collections[name];
    return found ?? { env: "", environments: {}, requests: {} };
  }
  /** Reads the collection, lets `change` edit it, and writes it back; a change that throws writes nothing. */
  edit<T>(name: string, change: (collection: Collection) => T): T {
    if (!NAME.test(name))
      throw new StoreError(
        `Collection name “${name}” is not allowed: use letters, digits, space, dot, dash or underscore.`,
      );
    const files = this.read("collections.json", { collections: {} }, isFiles);
    const isNew = files.collections[name] === undefined;
    if (isNew && Object.keys(files.collections).length >= LIMITS.collections)
      throw new StoreError(`At most ${LIMITS.collections} collections are kept.`);
    const collection = files.collections[name] ?? { env: "", environments: {}, requests: {} };
    const result = change(collection);
    if (Object.keys(collection.requests).length > LIMITS.requests)
      throw new StoreError(`At most ${LIMITS.requests} requests per collection are kept.`);
    if (Object.keys(collection.environments).length > LIMITS.environments)
      throw new StoreError(`At most ${LIMITS.environments} environments per collection are kept.`);
    for (const variables of Object.values(collection.environments))
      if (Object.keys(variables).length > LIMITS.variables)
        throw new StoreError(`At most ${LIMITS.variables} variables per environment are kept.`);
    files.collections[name] = collection;
    this.write("collections.json", files);
    return result;
  }
  /** The variables a run of `collection` sees: the named (else active) environment. */
  variables(collection: string, env?: string): { env: string; values: Record<string, string> } {
    const found = this.collection(collection);
    const chosen = env ?? found.env;
    return { env: chosen, values: { ...found.environments[chosen] } };
  }

  runs(key: string): readonly Run[] {
    return this.read("history.json", { runs: {} }, isHistory).runs[key] ?? [];
  }
  /** Request keys with runs, most recently run last. */
  keys(): string[] {
    return Object.keys(this.read("history.json", { runs: {} }, isHistory).runs);
  }
  /** Adds a run under `key`, dropping the oldest beyond `keep` runs and the least recently used keys beyond the cap. */
  record(key: string, run: Omit<Run, "n" | "at">, keep: number): Run {
    const history = this.read("history.json", { runs: {} }, isHistory);
    const list = history.runs[key] ?? [];
    // Runs are numbered per request, so "run #2" means that request's second run.
    const stored: Run = { ...run, n: (list.at(-1)?.n ?? 0) + 1, at: Date.now() };
    Reflect.deleteProperty(history.runs, key);
    history.runs[key] = [...list, stored].slice(-keep);
    for (const old of Object.keys(history.runs).slice(0, -LIMITS.keys))
      Reflect.deleteProperty(history.runs, old);
    this.write("history.json", history);
    return stored;
  }
  forget(key: string) {
    const history = this.read("history.json", { runs: {} }, isHistory);
    if (history.runs[key] === undefined) return;
    Reflect.deleteProperty(history.runs, key);
    this.write("history.json", history);
  }
}

/** The history key of a saved request, and of one-off calls to a URL (query and fragment left out). */
export const savedKey = (collection: string, name: string) => `saved:${collection}/${name}`;
export function adhocKey(method: string, url: string): string {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  return `call:${method} ${parsed ? `${parsed.origin}${parsed.pathname}` : url}`;
}
