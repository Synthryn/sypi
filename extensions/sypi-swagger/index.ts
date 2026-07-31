/**
 * sypi-swagger — query an OpenAPI/Swagger spec without drowning in it.
 *
 * ONE tool, every behavior behind `op:`. `load` fetches a spec (SSRF-safe:
 * http(s) only, size-capped, host-pinned, external `$ref`s refused by default),
 * normalizes 2.0/3.0/3.1 → 3.1 so the query ops are version-agnostic, and caches
 * the result at `~/.sypi/swagger/`. The list ops return names +
 * summaries only; the detail ops resolve `$ref` exactly one level and leave
 * deeper refs as links, which keeps output compact and circular schemas safe.
 */
import { readFileSync } from "node:fs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import { readSwaggerConfig, type SwaggerConfig } from "./config.ts";
import { discoverSpecUrl } from "./discover.ts";
import { defaultFetcher, type SpecFetcher, SwaggerError } from "./net.ts";
import {
  describeEndpoint,
  getSchema,
  ingest,
  listEndpoints,
  listSchemas,
  listSecurity,
  search,
  type SearchScope,
} from "./spec.ts";
import {
  type CacheEntry,
  DEFAULT_TTL_MS,
  isFresh,
  keyOf,
  readCurrent,
  readEntry,
  writeEntry,
} from "./store.ts";

type ToolResult = {
  content: { type: "text"; text: string }[];
  details: unknown;
  isError?: boolean;
};

function ok(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function json(value: unknown): ToolResult {
  return ok(JSON.stringify(value, null, 2));
}

/** Injected effects so the whole tool tests without a socket. */
export interface SwaggerDeps {
  fetcher: SpecFetcher;
  now: () => number;
  ttlMs: number;
}

async function loadSpec(
  params: {
    url?: string;
    path?: string;
    auth?: string;
    refresh?: boolean;
    allowExternalRefs?: boolean;
    discover?: boolean;
  },
  deps: SwaggerDeps,
  signal: AbortSignal | undefined,
): Promise<CacheEntry> {
  const path = params.path?.trim();
  let url = params.url?.trim();
  // Autodiscovery: treat `url` as a base and resolve the actual spec URL first,
  // then fall through to the normal fetch/cache/ingest path on the result.
  if (params.discover === true) {
    if (url === undefined || url === "") {
      throw new SwaggerError("op:'load' with discover:true needs a base `url`");
    }
    if (path !== undefined && path !== "") {
      throw new SwaggerError("discover resolves a URL — pass a base `url`, not `path`");
    }
    url = await discoverSpecUrl(url, deps.fetcher, signal, params.auth);
  }
  if ((url === undefined || url === "") && (path === undefined || path === "")) {
    throw new SwaggerError("op:'load' needs `url` or `path`");
  }
  if (url !== undefined && url !== "" && path !== undefined && path !== "") {
    throw new SwaggerError("pass either `url` or `path`, not both");
  }
  const source = url !== undefined && url !== "" ? url : (path as string);
  const refresh = params.refresh === true;
  const cached = readEntry(keyOf(source));
  if (cached !== undefined && !refresh && isFresh(cached, deps.ttlMs, deps.now())) {
    return cached;
  }

  const allowExternalRefs = params.allowExternalRefs === true;
  let text: string;
  let etag: string | undefined;
  if (url !== undefined && url !== "") {
    const result = await deps.fetcher(url, {
      ...(params.auth !== undefined ? { auth: params.auth } : {}),
      ...(cached?.etag !== undefined ? { ifNoneMatch: cached.etag } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });
    if (result === "not-modified" && cached !== undefined) {
      const bumped: CacheEntry = { ...cached, fetchedAt: deps.now() };
      writeEntry(bumped);
      return bumped;
    }
    if (result === "not-modified") throw new SwaggerError("server said 304 but no cache exists");
    text = result.text;
    etag = result.etag;
  } else {
    // A local file path is user-supplied and read directly; the `file:`/external
    // refusal applies to `$ref`s *inside* a spec, not to the entrypoint itself.
    try {
      text = readFileSync(source, "utf8");
    } catch (error) {
      throw new SwaggerError(
        `could not read ${source}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const parsed = await ingest(text, { allowExternalRefs });
  const entry: CacheEntry = {
    source,
    fetchedAt: deps.now(),
    sourceVersion: parsed.sourceVersion,
    warnings: parsed.warnings,
    doc: parsed.doc,
    ...(etag !== undefined ? { etag } : {}),
  };
  writeEntry(entry);
  return entry;
}

function requireCurrent(): CacheEntry {
  const entry = readCurrent();
  if (entry === undefined) throw new SwaggerError("no spec loaded — run op:'load' first");
  return entry;
}

function clampLimit(limit: number | undefined, config: SwaggerConfig): number {
  if (limit === undefined) return config.defaultLimit;
  return Math.max(1, Math.min(config.maxLimit, Math.trunc(limit)));
}

/** Register the tool. Deps are injected so tests never hit the network. */
export function registerSwagger(pi: ExtensionAPI, deps: SwaggerDeps): void {
  pi.registerTool({
    ...toolCardRenderers(
      "swagger",
      genericToolCard({
        // header target: the op plus its url/path/name/query, e.g. `load example.com`
        target: (args: unknown): string => {
          const op = strArg(args, "op") ?? "";
          const detail =
            strArg(args, "url") ??
            strArg(args, "path") ??
            strArg(args, "name") ??
            strArg(args, "query") ??
            "";
          return op !== "" && detail !== "" ? `${op} ${detail}` : op || detail;
        },
      }),
    ),
    name: "swagger",
    label: "OpenAPI query",
    description:
      "Query an OpenAPI/Swagger spec without loading the whole thing into context. " +
      "First op:'load' a spec by url or path (2.0/3.0/3.1 all supported); pass discover:true to " +
      "resolve a base URL to its spec automatically. Then op:'list-endpoints', " +
      "op:'describe-endpoint', op:'get-schema', op:'search', op:'list-schemas', or op:'list-security'. " +
      "List ops return names + summaries; detail ops resolve $ref one level and leave deeper refs as links.",
    parameters: Type.Object({
      op: Type.Union(
        [
          Type.Literal("load"),
          Type.Literal("list-endpoints"),
          Type.Literal("describe-endpoint"),
          Type.Literal("get-schema"),
          Type.Literal("search"),
          Type.Literal("list-schemas"),
          Type.Literal("list-security"),
        ],
        { description: "Which query to run against the loaded spec." },
      ),
      url: Type.Optional(Type.String({ description: "op:'load' — spec URL (http/https only)." })),
      path: Type.Optional(
        Type.String({
          description:
            "op:'load' — local spec file path. For op:'describe-endpoint' — the endpoint path, e.g. '/pets/{id}'.",
        }),
      ),
      auth: Type.Optional(
        Type.String({
          description: "op:'load' — Authorization header value for a protected spec URL.",
        }),
      ),
      refresh: Type.Optional(
        Type.Boolean({ description: "op:'load' — bypass the cache/TTL and re-fetch." }),
      ),
      allowExternalRefs: Type.Optional(
        Type.Boolean({
          description: "op:'load' — opt in to specs with external/file $refs (refused by default).",
        }),
      ),
      discover: Type.Optional(
        Type.Boolean({
          description:
            "op:'load' — treat `url` as a base URL and auto-resolve the spec: RFC 8631 " +
            "service-desc/describedby link header, else /openapi.json, /openapi.yaml, /swagger.json.",
        }),
      ),
      method: Type.Optional(
        Type.String({ description: "op:'describe-endpoint' — HTTP method, e.g. 'get'." }),
      ),
      name: Type.Optional(
        Type.String({ description: "op:'get-schema' — schema name from components." }),
      ),
      query: Type.Optional(
        Type.String({ description: "op:'search' — case-insensitive substring." }),
      ),
      in: Type.Optional(
        Type.Union([Type.Literal("endpoints"), Type.Literal("schemas"), Type.Literal("all")], {
          description: "op:'search' — scope (default all).",
        }),
      ),
      tag: Type.Optional(Type.String({ description: "op:'list-endpoints' — filter to one tag." })),
      offset: Type.Optional(
        Type.Integer({ description: "op:'list-endpoints' — pagination offset." }),
      ),
      limit: Type.Optional(
        Type.Integer({ description: "op:'list-endpoints' — page size (default 50, max 200)." }),
      ),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<ToolResult> {
      const config = readSwaggerConfig(ctx.cwd, ctx.isProjectTrusted());
      try {
        if (params.op === "load") {
          const entry = await loadSpec(params, deps, signal ?? undefined);
          const endpoints = listEndpoints(entry.doc).length;
          const schemas = listSchemas(entry.doc).length;
          const info = asRecord(entry.doc["info"]);
          const summary = {
            loaded: entry.source,
            sourceVersion: entry.sourceVersion,
            title: info !== undefined ? info["title"] : undefined,
            apiVersion: info !== undefined ? info["version"] : undefined,
            endpoints,
            schemas,
            ...(entry.warnings.length > 0
              ? { validationWarnings: entry.warnings.slice(0, 10) }
              : {}),
          };
          return json(summary);
        }

        const entry = requireCurrent();
        const doc = entry.doc;

        if (params.op === "list-endpoints") {
          let rows = listEndpoints(doc);
          const tag = params.tag?.trim();
          if (tag !== undefined && tag !== "") {
            rows = rows.filter((r) => (r.tags ?? []).includes(tag));
          }
          const offset = Math.max(0, Math.trunc(params.offset ?? 0));
          const limit = clampLimit(params.limit, config);
          const page = rows.slice(offset, offset + limit);
          return json({
            total: rows.length,
            offset,
            limit,
            returned: page.length,
            endpoints: page,
          });
        }

        if (params.op === "describe-endpoint") {
          const method = params.method?.trim();
          const path = params.path?.trim();
          if (method === undefined || method === "")
            return fail("op:'describe-endpoint' needs `method`");
          if (path === undefined || path === "") return fail("op:'describe-endpoint' needs `path`");
          const result = describeEndpoint(doc, method, path, config.maxDepth);
          if (result === undefined) return fail(`no ${method.toUpperCase()} ${path} in the spec`);
          return json(result);
        }

        if (params.op === "get-schema") {
          const name = params.name?.trim();
          if (name === undefined || name === "") return fail("op:'get-schema' needs `name`");
          const result = getSchema(doc, name, config.maxDepth);
          if (result === undefined) return fail(`no schema named '${name}'`);
          return json({ name, schema: result });
        }

        if (params.op === "search") {
          const query = params.query?.trim();
          if (query === undefined || query === "") return fail("op:'search' needs `query`");
          const scope: SearchScope = params.in ?? "all";
          return json({ query, in: scope, hits: search(doc, query, scope) });
        }

        if (params.op === "list-schemas") {
          return json({ schemas: listSchemas(doc) });
        }

        // list-security
        return json(listSecurity(doc));
      } catch (error) {
        if (error instanceof SwaggerError) return fail(error.message);
        return fail(`swagger: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export default function (pi: ExtensionAPI): void {
  registerSwagger(pi, { fetcher: defaultFetcher, now: () => Date.now(), ttlMs: DEFAULT_TTL_MS });
}
