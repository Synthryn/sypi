import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { buildClientSchema, buildSchema, type GraphQLSchema } from "graphql";
import type { Configuration } from "./config.ts";
import { endpointOf, Refusal } from "./host.ts";
import { introspect, type Post } from "./introspect.ts";
import { clip } from "./nodes.ts";

/** A place a schema comes from: a workspace file or folder, or the endpoint (introspection). */
export interface Source {
  readonly name: string;
  readonly kind: "file" | "endpoint";
}
export interface Loaded {
  readonly source: Source;
  readonly schema: GraphQLSchema;
  /** How it was read: from a file, from the endpoint now, or from the saved copy of an earlier introspection. */
  readonly how: "file" | "introspected" | "saved";
}

export const ENDPOINT = "endpoint";
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const SDL = /\.(?:graphqls?|gql)$/iu;
const CANDIDATE =
  /^(?:(?:schema|introspection|supergraph)\.(?:graphqls?|gql|json)|.*\.graphqls)$/iu;
const SKIPPED = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", "target"]);

/** A path inside the workspace, resolved through symlinks; anything outside is refused. */
export function inside(workspace: string, path: string): { full: string; rel: string } {
  let full: string;
  try {
    full = realpathSync(resolve(workspace, path));
  } catch {
    throw new Refusal(`No file or folder ${clip(path, 120)} in the workspace.`);
  }
  const rel = relative(realpathSync(workspace), full);
  if (rel.startsWith("..") || isAbsolute(rel))
    throw new Refusal("Only files inside the workspace can be read.");
  return { full, rel: rel === "" ? "." : rel };
}

/** Schema files by walking the workspace a few levels deep (a bounded number of entries). */
function discover(root: string): string[] {
  const found: string[] = [];
  let seen = 0;
  let level = [""];
  for (let depth = 0; depth < 4 && level.length > 0 && seen < 3000; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      let entries;
      try {
        entries = readdirSync(join(root, dir), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
        seen++;
        const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
        if (entry.isDirectory() && !SKIPPED.has(entry.name) && !entry.name.startsWith("."))
          next.push(rel);
        else if (entry.isFile() && CANDIDATE.test(entry.name)) found.push(rel);
      }
    }
    level = next;
  }
  return found;
}

/** SDL text of a folder: every schema file in it, in name order. */
function folderText(full: string): string {
  const files = readdirSync(full)
    .filter((name) => SDL.test(name))
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, 64);
  if (files.length === 0)
    throw new Refusal("That folder holds no .graphql, .graphqls or .gql files.");
  return files.map((name) => readFileSync(join(full, name), "utf8")).join("\n");
}

/** A schema from SDL or from an introspection result (the JSON of a query's answer or its data). */
export function fromText(text: string, name: string): GraphQLSchema {
  try {
    if (text.trimStart().startsWith("{")) {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const data = (parsed["data"] ?? parsed) as Record<string, unknown>;
      if (!data["__schema"])
        throw new Refusal(`${name} is JSON without an introspection result (__schema).`);
      return buildClientSchema(data as never);
    }
    return buildSchema(text, { assumeValidSDL: true });
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(`${name} is not a GraphQL schema: ${clip(String(error), 300)}`);
  }
}

/** Schemas by source, kept until the file changes or the person refreshes. */
export class Library {
  private readonly files = new Map<string, { stamp: string; schema: GraphQLSchema }>();
  private readonly endpoints = new Map<string, GraphQLSchema>();
  constructor(
    readonly workspace: string,
    private readonly data: string,
    private readonly clock: () => number = Date.now,
  ) {
    mkdirSync(data, { recursive: true });
  }

  /** The sources on offer: the configured file, files opened by path, files found in the workspace, then the endpoint (a file costs no request). */
  list(config: Configuration, extra: readonly string[]): Source[] {
    const out: Source[] = [];
    const add = (source: Source) => {
      if (!out.some((item) => item.name === source.name)) out.push(source);
    };
    if (config.schemaFile !== "") add({ name: config.schemaFile, kind: "file" });
    for (const path of extra) add({ name: path, kind: "file" });
    for (const path of discover(this.workspace).slice(0, 16)) {
      if (path.toLowerCase().endsWith(".json") && !this.holdsIntrospection(path)) continue;
      add({ name: path, kind: "file" });
    }
    if (endpointOf(config) !== "") add({ name: ENDPOINT, kind: "endpoint" });
    return out;
  }
  private holdsIntrospection(path: string): boolean {
    try {
      const full = join(this.workspace, path);
      return (
        statSync(full).size <= MAX_FILE_BYTES && readFileSync(full, "utf8").includes('"__schema"')
      );
    } catch {
      return false;
    }
  }

  private cachePath(config: Configuration) {
    const key = createHash("sha256")
      .update(`${endpointOf(config)}|${config.descriptions}`)
      .digest("hex")
      .slice(0, 24);
    return join(this.data, `introspection-${key}.json`);
  }

  private file(path: string): GraphQLSchema {
    const { full, rel } = inside(this.workspace, path);
    const info = statSync(full);
    const stamp = `${info.mtimeMs}:${info.size}`;
    const known = this.files.get(full);
    if (known?.stamp === stamp) return known.schema;
    let text: string;
    if (info.isDirectory()) text = folderText(full);
    else if (info.size > MAX_FILE_BYTES) throw new Refusal(`${rel} is larger than 8 MB.`);
    else text = readFileSync(full, "utf8");
    const schema = fromText(text, rel);
    if (this.files.size > 16) this.files.clear();
    this.files.set(full, { stamp, schema });
    return schema;
  }

  /** The schema of `source`; the endpoint's is introspected unless a saved copy is fresh enough or `fresh` is set. */
  async load(source: Source, config: Configuration, post: Post, fresh = false): Promise<Loaded> {
    if (source.kind === "file") return { source, schema: this.file(source.name), how: "file" };
    const key = endpointOf(config);
    const memory = this.endpoints.get(key);
    if (memory && !fresh && config.cacheMinutes > 0)
      return { source, schema: memory, how: "saved" };
    const path = this.cachePath(config);
    if (!fresh && config.cacheMinutes > 0) {
      try {
        if (this.clock() - statSync(path).mtimeMs < config.cacheMinutes * 60000) {
          const schema = buildClientSchema(JSON.parse(readFileSync(path, "utf8")));
          this.endpoints.set(key, schema);
          return { source, schema, how: "saved" };
        }
      } catch {
        // No usable saved copy: ask the endpoint.
      }
    }
    const result = await introspect(post, config.descriptions);
    let schema: GraphQLSchema;
    try {
      schema = buildClientSchema(result);
    } catch (error) {
      throw new Refusal(`The endpoint's introspection is not usable: ${clip(String(error), 300)}`);
    }
    const text = JSON.stringify(result);
    if (text.length <= MAX_FILE_BYTES) {
      writeFileSync(`${path}.tmp`, text);
      renameSync(`${path}.tmp`, path);
    }
    this.endpoints.set(key, schema);
    return { source, schema, how: "introspected" };
  }
}
