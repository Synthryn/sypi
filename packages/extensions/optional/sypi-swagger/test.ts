import { describe, expect, it } from "vitest";
import type { ExtensionContext, SafeHttpRequest } from "@synthryn/sypi-coding-agent/extension-api";
import { createSwaggerCache, type SwaggerCacheStorage } from "./src/cache.ts";
import {
  MAX_SWAGGER_BYTES,
  MAX_SWAGGER_DEPTH,
  MAX_SWAGGER_LIMIT,
  readSwaggerConfig,
} from "./src/config.ts";
import { fetchSpec, discoverSpecUrl } from "./src/discovery.ts";
import { loadSwagger } from "./src/index.ts";

import { ingest } from "./src/parser.ts";
import { endpoint, listEndpoints, listSchemas, schema } from "./src/query.ts";

type SafeHttpContext = Pick<ExtensionContext, "safeHttpGet">;

function memoryStorage(): SwaggerCacheStorage {
  const contents = new Map<string, string>();
  return {
    read: (name) => contents.get(name),
    write: (name, value) => {
      contents.set(name, value);
    },
  };
}

describe("sypi-swagger package", () => {
  it("uses host-scoped settings and keeps query output compact", async () => {
    expect(readSwaggerConfig({ defaultLimit: 2, maxBytes: 64 })).toMatchObject({
      defaultLimit: 2,
      maxBytes: 64,
    });
    const parsed = await ingest(
      JSON.stringify({
        openapi: "3.1.0",
        paths: { "/pets": { get: { summary: "pets" } } },
        components: { schemas: { Pet: { type: "object" } } },
      }),
      false,
    );
    expect(listEndpoints(parsed.doc)).toEqual([{ method: "GET", path: "/pets", summary: "pets" }]);
    expect(listSchemas(parsed.doc)).toEqual(["Pet"]);
    expect(endpoint(parsed.doc, "GET", "/pets")).toEqual({
      method: "GET",
      path: "/pets",
      summary: "pets",
    });
  });

  it("caps every configurable resource with safe integers", () => {
    expect(
      readSwaggerConfig({
        maxBytes: Number.MAX_SAFE_INTEGER,
        defaultLimit: Number.MAX_SAFE_INTEGER,
        maxLimit: Number.MAX_SAFE_INTEGER,
        maxDepth: Number.MAX_SAFE_INTEGER,
      }),
    ).toEqual({
      maxBytes: MAX_SWAGGER_BYTES,
      defaultLimit: MAX_SWAGGER_LIMIT,
      maxLimit: MAX_SWAGGER_LIMIT,
      maxDepth: MAX_SWAGGER_DEPTH,
    });
    expect(readSwaggerConfig({ defaultLimit: 50, maxLimit: 2 })).toMatchObject({
      defaultLimit: 2,
      maxLimit: 2,
    });
  });

  it("partitions cached specs and current selection by project and authorization", async () => {
    const storage = memoryStorage();
    const projectA = createSwaggerCache("/workspace/a", storage);
    const projectB = createSwaggerCache("/workspace/b", storage);
    let requests = 0;
    const ctx = {
      cwd: "/workspace/a",
      readScopedSettings: (): Readonly<Record<string, unknown>> => ({}),
      safeHttpGet: async () => {
        requests += 1;
        return {
          url: "https://api.example/openapi.json",
          status: 200,
          body: new TextEncoder().encode('{"openapi":"3.1.0","paths":{}}'),
          headers: new Headers({ etag: "v1" }),
        };
      },
    };
    const params = { url: "https://api.example/openapi.json", auth: "Bearer first" };
    const first = await loadSwagger(ctx, params, undefined, projectA, () => 100);
    const again = await loadSwagger(ctx, params, undefined, projectA, () => 101);
    const otherCredential = await loadSwagger(
      ctx,
      { ...params, auth: "Bearer second" },
      undefined,
      projectA,
      () => 102,
    );

    expect(first.doc).toEqual(again.doc);
    expect(otherCredential.doc).toEqual(first.doc);
    expect(requests).toBe(2);
    expect(projectA.readCurrent("Bearer first")?.source).toBe(params.url);
    expect(projectA.readCurrent("Bearer second")?.source).toBe(params.url);
    expect(projectB.readEntry(params.url, "Bearer first")).toBeUndefined();
    expect(projectB.readCurrent("Bearer first")).toBeUndefined();
  });

  it("elides at the configured nesting depth rather than the built-in default", async () => {
    const parsed = await ingest(
      JSON.stringify({
        openapi: "3.1.0",
        paths: { "/pets": { get: { responses: { "200": { description: "ok" } } } } },
        components: { schemas: { Pet: { properties: { tag: { type: "string" } } } } },
      }),
      false,
    );
    const { maxDepth } = readSwaggerConfig({ maxDepth: 1 });
    expect(maxDepth).toBe(1);
    expect(schema(parsed.doc, "Pet", maxDepth)).toEqual({
      properties: { tag: "…(depth budget reached)" },
    });
    expect(endpoint(parsed.doc, "GET", "/pets", maxDepth)).toEqual({
      method: "GET",
      path: "/pets",
      responses: { "200": "…(depth budget reached)" },
    });
  });

  it("refuses external references unless explicitly requested", async () => {
    await expect(
      ingest(
        JSON.stringify({
          openapi: "3.1.0",
          paths: {},
          components: { schemas: { Pet: { $ref: "file:///private.json" } } },
        }),
        false,
      ),
    ).rejects.toThrow("external/file");
  });

  it("uses the host safe HTTP capability for bounded authenticated fetches", async () => {
    const calls: SafeHttpRequest[] = [];
    const ctx: SafeHttpContext = {
      safeHttpGet: async (request) => {
        calls.push(request);
        return {
          url: "https://api.example/openapi.json",
          status: 200,
          body: new TextEncoder().encode('{"openapi":"3.1.0"}'),
          headers: new Headers({ etag: "v1" }),
        };
      },
    };
    await expect(
      fetchSpec(ctx, "https://api.example/openapi.json", 1024, "Bearer token"),
    ).resolves.toMatchObject({ etag: "v1" });
    expect(calls).toEqual([
      {
        url: "https://api.example/openapi.json",
        maxBytes: 1024,
        headers: { authorization: "Bearer token" },
      },
    ]);
  });

  it("refuses a cross-host redirect returned by the host-safe HTTP boundary", async () => {
    const ctx: SafeHttpContext = {
      safeHttpGet: async () => ({
        url: "https://other.example/spec.json",
        status: 200,
        body: new Uint8Array(),
        headers: new Headers(),
      }),
    };
    await expect(fetchSpec(ctx, "https://api.example/spec.json", 1024)).rejects.toThrow(
      "cross-host redirect",
    );
  });

  it("surfaces the host refusal before a private-DNS target can load", async () => {
    const ctx: SafeHttpContext = {
      safeHttpGet: async () => {
        throw new Error("blocked: api.example resolves to 10.0.0.7 (private)");
      },
    };
    await expect(fetchSpec(ctx, "https://api.example/spec.json", 1024)).rejects.toThrow("10.0.0.7");
  });

  it("forwards authorization from discovery base to convention probe", async () => {
    const calls: SafeHttpRequest[] = [];
    const ctx: SafeHttpContext = {
      safeHttpGet: async (request) => {
        calls.push(request);
        const spec = request.url.endsWith("/openapi.json");
        return {
          url: request.url,
          status: 200,
          body: new TextEncoder().encode(spec ? '{"openapi":"3.1.0"}' : "{}"),
          headers: new Headers(),
        };
      },
    };
    await expect(
      discoverSpecUrl(ctx, "https://api.example", 1024, undefined, "Bearer token", async (text) =>
        text.includes("openapi"),
      ),
    ).resolves.toBe("https://api.example/openapi.json");
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.headers?.authorization === "Bearer token")).toBe(true);
  });
});
