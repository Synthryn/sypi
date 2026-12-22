// The OpenAPI document model, as the openapi plugin has them: plugins ship standalone, so api-mock keeps its own copy.
import { parse as parseYaml } from "yaml";

export type Obj = Record<string, unknown>;
export const isObj = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Why a document is not usable; its message reaches the person and the model. */
export class Refusal extends Error {}

export interface Param {
  readonly name: string;
  readonly in: "path" | "query" | "header" | "cookie";
  readonly required: boolean;
  readonly deprecated: boolean;
  readonly description: string;
  /** A schema object (for Swagger 2 the parameter itself). */
  readonly schema: unknown;
  readonly example: unknown;
}
export interface Content {
  readonly type: string;
  readonly schema: unknown;
  /** The example the document gives, `undefined` when it gives none. */
  readonly example: unknown;
}
export interface Body {
  readonly required: boolean;
  readonly description: string;
  readonly contents: readonly Content[];
}
export interface Reply {
  readonly status: string;
  readonly description: string;
  readonly contents: readonly Content[];
}
export interface Operation {
  /** `GET /pets/{id}`: unique in a document. */
  readonly key: string;
  /** The operationId, or the key when the document gives none. */
  readonly id: string;
  readonly named: boolean;
  readonly method: string;
  readonly path: string;
  readonly tags: readonly string[];
  readonly summary: string;
  readonly description: string;
  readonly deprecated: boolean;
  readonly params: readonly Param[];
  readonly body: Body | undefined;
  readonly replies: readonly Reply[];
  readonly security: readonly string[];
  readonly servers: readonly string[];
}
export interface Scheme {
  readonly kind: "bearer" | "basic" | "header" | "query" | "other";
  /** The header or query name of an API key. */
  readonly name: string;
  readonly label: string;
}
export interface Spec {
  readonly name: string;
  /** Workspace-relative file, or "" for a spec loaded from a URL. */
  readonly path: string;
  /** Where relative server addresses start: the spec's own URL, or "". */
  readonly origin: string;
  readonly kind: string;
  readonly title: string;
  readonly version: string;
  readonly description: string;
  readonly servers: readonly string[];
  readonly tags: readonly string[];
  readonly operations: readonly Operation[];
  readonly schemes: Readonly<Record<string, Scheme>>;
  /** The parsed document, for $ref resolution and linting. */
  readonly root: Obj;
}

/** Parses JSON or YAML (YAML reads JSON too, but JSON.parse is exact and quick). */
export function parseDocument(source: string, json: boolean): unknown {
  return json ? JSON.parse(source) : parseYaml(source, { maxAliasCount: 50 });
}

const unescape = (part: string): string => {
  let decoded = part;
  try {
    decoded = decodeURIComponent(part);
  } catch {
    // keep the raw segment
  }
  return decoded.replaceAll("~1", "/").replaceAll("~0", "~");
};

/** The node a `#/a/b` reference names, `undefined` for a missing target or a reference to another document. */
function pointer(root: unknown, ref: string): unknown {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = root;
  for (const part of ref.slice(2).split("/")) {
    const key = unescape(part);
    if (Array.isArray(node)) node = node[Number(key)];
    else if (isObj(node) && Object.hasOwn(node, key)) node = node[key];
    else return undefined;
  }
  return node;
}

/** Follows `$ref` links (a chain is followed, a cycle gives up); `undefined` when one does not resolve. */
export function resolve(root: unknown, node: unknown): unknown {
  let current = node;
  for (let hops = 0; isObj(current) && typeof current["$ref"] === "string"; hops++) {
    if (hops > 16) return undefined;
    current = pointer(root, current["$ref"]);
  }
  return current;
}
