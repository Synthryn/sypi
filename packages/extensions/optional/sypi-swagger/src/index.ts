import { readFileSync } from "node:fs";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";
import {
  DEFAULT_TTL_MS,
  authorizationContext,
  canonicalSource,
  createSwaggerCache,
  isFresh,
  type SwaggerCache,
  type CacheEntry,
} from "./cache.ts";
import { readSwaggerConfig } from "./config.ts";
import { discoverSpecUrl, fetchSpec } from "./discovery.ts";
import { ingest } from "./parser.ts";
import {
  endpoint,
  listEndpoints,
  listSchemas,
  listSecurity,
  schema,
  search,
  SwaggerError,
} from "./query.ts";

function result(
  text: string,
  isError = false,
): { content: Array<{ type: "text"; text: string }>; details: undefined; isError?: boolean } {
  return { content: [{ type: "text", text }], details: undefined, ...(isError ? { isError } : {}) };
}

const MAX_LOAD_WARNINGS = 10;

/** A spec that fails validation still loads; the result has to say so, bounded. */
function loadWarnings(warnings: readonly string[]): string[] {
  const shown = warnings.slice(0, MAX_LOAD_WARNINGS);
  return warnings.length > shown.length
    ? [...shown, `+${warnings.length - shown.length} more`]
    : shown;
}

type SwaggerContext = Pick<ExtensionContext, "cwd" | "readScopedSettings" | "safeHttpGet">;

export async function loadSwagger(
  ctx: SwaggerContext,
  params: {
    url?: string;
    path?: string;
    auth?: string;
    refresh?: boolean;
    discover?: boolean;
    allowExternalRefs?: boolean;
  },
  signal: AbortSignal | undefined,
  cache: SwaggerCache = createSwaggerCache(ctx.cwd),
  now: () => number = Date.now,
): Promise<CacheEntry> {
  const config = readSwaggerConfig(ctx.readScopedSettings("swagger"));
  let url = params.url?.trim();
  const path = params.path?.trim();
  if (params.discover === true) {
    if (url === undefined || url === "" || (path !== undefined && path !== ""))
      throw new SwaggerError("discover needs a base url and no path");
    url = await discoverSpecUrl(ctx, url, config.maxBytes, signal, params.auth, async (text) => {
      try {
        await ingest(text, true);
        return true;
      } catch {
        return false;
      }
    });
  }
  if ((url === undefined || url === "") === (path === undefined || path === ""))
    throw new SwaggerError("load needs exactly one url or path");
  const source = url === undefined || url === "" ? (path as string) : url;
  const canonical = canonicalSource(source);
  const cached = cache.readEntry(canonical, params.auth);
  if (cached !== undefined && !params.refresh && isFresh(cached, DEFAULT_TTL_MS, now()))
    return cached;
  let text: string;
  let etag: string | undefined;
  if (url !== undefined && url !== "") {
    const fetched = await fetchSpec(ctx, url, config.maxBytes, params.auth, cached?.etag, signal);
    if (fetched === "not-modified" && cached !== undefined) {
      const { authorizationContext: _authorizationContext, ...bumped } = {
        ...cached,
        fetchedAt: now(),
      };
      cache.writeEntry(bumped, params.auth);
      return { ...bumped, authorizationContext: cached.authorizationContext };
    }
    if (fetched === "not-modified") throw new SwaggerError("server said 304 but no cache exists");
    text = fetched.text;
    etag = fetched.etag;
  } else {
    try {
      text = readFileSync(source, "utf8");
    } catch (error) {
      throw new SwaggerError(
        `could not read ${source}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const parsed = await ingest(text, params.allowExternalRefs === true);
  const entry: CacheEntry = {
    source: canonical,
    authorizationContext: authorizationContext(params.auth),
    fetchedAt: now(),
    sourceVersion: parsed.sourceVersion,
    warnings: parsed.warnings,
    doc: parsed.doc,
    ...(etag === undefined ? {} : { etag }),
  };
  cache.writeEntry(entry, params.auth);
  return entry;
}

export default function swagger(api: ExtensionAPI): void {
  api.registerTool({
    name: "swagger",
    label: "OpenAPI query",
    description: "Load and query a bounded OpenAPI document.",
    parameters: Type.Object({
      op: Type.Union([
        Type.Literal("load"),
        Type.Literal("list-endpoints"),
        Type.Literal("get-schema"),
        Type.Literal("describe-endpoint"),
        Type.Literal("list-schemas"),
        Type.Literal("list-security"),
        Type.Literal("search"),
      ]),
      url: Type.Optional(Type.String()),
      path: Type.Optional(Type.String()),
      auth: Type.Optional(Type.String()),
      refresh: Type.Optional(Type.Boolean()),
      discover: Type.Optional(Type.Boolean()),
      allowExternalRefs: Type.Optional(Type.Boolean()),
      name: Type.Optional(Type.String()),
      method: Type.Optional(Type.String()),
      tag: Type.Optional(Type.String()),
      offset: Type.Optional(Type.Integer()),
      limit: Type.Optional(Type.Integer()),
      query: Type.Optional(Type.String()),
      in: Type.Optional(
        Type.Union([Type.Literal("endpoints"), Type.Literal("schemas"), Type.Literal("all")]),
      ),
    }),
    async execute(_id, params, signal, _update, ctx) {
      try {
        if (params.op === "load") {
          const entry = await loadSwagger(ctx, params, signal ?? undefined);
          return result(
            JSON.stringify(
              {
                loaded: entry.source,
                sourceVersion: entry.sourceVersion,
                endpoints: listEndpoints(entry.doc).length,
                schemas: listSchemas(entry.doc).length,
                ...(entry.warnings.length === 0 ? {} : { warnings: loadWarnings(entry.warnings) }),
              },
              null,
              2,
            ),
          );
        }
        const current = createSwaggerCache(ctx.cwd).readCurrent(params.auth);
        if (current === undefined) throw new SwaggerError("no spec loaded — run op:'load' first");
        const config = readSwaggerConfig(ctx.readScopedSettings("swagger"));
        if (params.op === "list-endpoints") {
          const tag = params.tag?.trim();
          const rows =
            tag === undefined || tag === ""
              ? listEndpoints(current.doc)
              : listEndpoints(current.doc).filter(
                  (row) => Array.isArray(row["tags"]) && row["tags"].includes(tag),
                );
          const offset =
            typeof params.offset === "number" && Number.isSafeInteger(params.offset)
              ? Math.min(Math.max(0, params.offset), rows.length)
              : 0;
          const limit = Math.max(
            1,
            Math.min(
              config.maxLimit,
              typeof params.limit === "number" && Number.isSafeInteger(params.limit)
                ? params.limit
                : config.defaultLimit,
            ),
          );
          return result(
            JSON.stringify(
              {
                total: rows.length,
                offset,
                limit,
                returned: rows.slice(offset, offset + limit).length,
                endpoints: rows.slice(offset, offset + limit),
              },
              null,
              2,
            ),
          );
        }
        if (params.op === "list-schemas")
          return result(JSON.stringify({ schemas: listSchemas(current.doc) }, null, 2));
        if (params.op === "list-security")
          return result(JSON.stringify(listSecurity(current.doc), null, 2));
        if (params.op === "search") {
          if (params.query === undefined || params.query.trim() === "")
            return result("search needs query", true);
          return result(
            JSON.stringify(
              {
                query: params.query,
                in: params.in ?? "all",
                hits: search(current.doc, params.query, params.in ?? "all"),
              },
              null,
              2,
            ),
          );
        }
        if (params.op === "get-schema") {
          const value =
            params.name === undefined
              ? undefined
              : schema(current.doc, params.name, config.maxDepth);
          return value === undefined
            ? result("schema not found", true)
            : result(JSON.stringify(value, null, 2));
        }
        const value =
          params.method === undefined || params.path === undefined
            ? undefined
            : endpoint(current.doc, params.method, params.path, config.maxDepth);
        return value === undefined
          ? result("endpoint not found", true)
          : result(JSON.stringify(value, null, 2));
      } catch (error) {
        return result(
          error instanceof Error ? `swagger: ${error.message}` : "swagger: unavailable",
          true,
        );
      }
    },
  });
}
