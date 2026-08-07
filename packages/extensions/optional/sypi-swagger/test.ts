import { describe, expect, it } from "vitest";
import type { ExtensionContext, SafeHttpRequest } from "@synthryn/sypi-coding-agent/extension-api";
import { readSwaggerConfig } from "./src/config.ts";
import { fetchSpec } from "./src/discovery.ts";
import { discoverSpecUrl } from "./src/discovery.ts";
import { ingest } from "./src/parser.ts";
import { endpoint, listEndpoints, listSchemas, schema } from "./src/query.ts";

type SafeHttpContext = Pick<ExtensionContext, "safeHttpGet">;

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
        const spec = String(request.url).endsWith("/openapi.json");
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
