/**
 * sypi-swagger tests — mock-loop against the fake pi/ctx harness.
 *
 * The core guarantee is version-agnostic querying: the same API expressed as
 * Swagger 2.0, OpenAPI 3.0, and OpenAPI 3.1 must yield identical list/schema
 * results after ingest. Also covered: compact list output, one-level ref
 * resolution with a circular schema (link, not infinite loop), pagination,
 * search, the external-$ref refusal, cache reuse, and the SSRF scheme guard.
 * The fetcher is an injected fake — no test touches a socket.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeProfile } from "../../core/profile.ts";
import type { WebIO } from "../../core/ssrf.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { createSwaggerFetcher, defaultFetcher, SwaggerError } from "./net.ts";
import { readSwaggerConfig } from "./config.ts";
import { registerSwagger, type SwaggerDeps } from "./index.ts";
import type { FetchedSpec, SpecFetcher } from "./net.ts";

// --- fixtures: one API, three spec versions -------------------------------

const V2 = {
  swagger: "2.0",
  info: { title: "Pets", version: "1.0.0" },
  paths: {
    "/pets": {
      get: {
        summary: "List pets",
        tags: ["pets"],
        operationId: "listPets",
        responses: { "200": { description: "ok" } },
      },
      post: {
        summary: "Create pet",
        tags: ["pets"],
        operationId: "createPet",
        parameters: [
          { name: "body", in: "body", required: true, schema: { $ref: "#/definitions/Pet" } },
        ],
        responses: { "201": { description: "created" } },
      },
    },
    "/pets/{id}": {
      get: {
        summary: "Get pet",
        tags: ["pets"],
        operationId: "getPet",
        parameters: [{ name: "id", in: "path", required: true, type: "integer" }],
        responses: { "200": { description: "ok", schema: { $ref: "#/definitions/Pet" } } },
      },
    },
  },
  definitions: {
    Pet: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } },
  },
  securityDefinitions: { apiKey: { type: "apiKey", name: "X-API-Key", in: "header" } },
};

const V3_0 = {
  openapi: "3.0.0",
  info: { title: "Pets", version: "1.0.0" },
  paths: {
    "/pets": {
      get: {
        summary: "List pets",
        tags: ["pets"],
        operationId: "listPets",
        responses: { "200": { description: "ok" } },
      },
      post: {
        summary: "Create pet",
        tags: ["pets"],
        operationId: "createPet",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
        },
        responses: { "201": { description: "created" } },
      },
    },
    "/pets/{id}": {
      get: {
        summary: "Get pet",
        tags: ["pets"],
        operationId: "getPet",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Pet: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } },
    },
    securitySchemes: { apiKey: { type: "apiKey", name: "X-API-Key", in: "header" } },
  },
};

const V3_1 = { ...V3_0, openapi: "3.1.0" };

/** A fake fetcher over a url→spec map that counts calls. */
function fakeFetcher(map: Record<string, unknown>): { fetcher: SpecFetcher; calls: () => number } {
  let count = 0;
  const fetcher: SpecFetcher = (url) => {
    count += 1;
    const spec = map[url];
    if (spec === undefined) return Promise.reject(new SwaggerError(`no fake for ${url}`));
    return Promise.resolve({ text: JSON.stringify(spec), etag: `"etag-${url}"` });
  };
  return { fetcher, calls: () => count };
}

function deps(fetcher: SpecFetcher, now = 1000): SwaggerDeps {
  return { fetcher, now: () => now, ttlMs: 60_000 };
}

async function setup(
  map: Record<string, unknown>,
  now = 1000,
): Promise<{ h: Harness; calls: () => number }> {
  const h = createHarness();
  const { fetcher, calls } = fakeFetcher(map);
  await h.load((pi) => registerSwagger(pi, deps(fetcher, now)));
  return { h, calls };
}

/** A route the discovery fetcher answers: a body plus optional headers. */
type Route = { text: string; etag?: string; linkHeader?: string };

/** A fetcher over a url→route table; unknown URLs reject (a 404), like the real one. */
function routedFetcher(routes: Record<string, Route>): SpecFetcher {
  return (url) => {
    const route = routes[url];
    if (route === undefined) return Promise.reject(new SwaggerError(`no route for ${url}`));
    const out: FetchedSpec = { text: route.text };
    if (route.etag !== undefined) out.etag = route.etag;
    if (route.linkHeader !== undefined) out.linkHeader = route.linkHeader;
    return Promise.resolve(out);
  };
}

function guardedNetwork(
  routes: Record<string, { status: number; location?: string }>,
  resolve: (hostname: string) => Promise<string[]>,
): { fetcher: SpecFetcher; requests: string[] } {
  const requests: string[] = [];
  const io: WebIO = {
    transport: async (url) => {
      requests.push(url);
      const route = routes[url];
      if (route === undefined) throw new Error(`no route for ${url}`);
      const init =
        route.location === undefined
          ? { status: route.status }
          : { status: route.status, headers: { location: route.location } };
      return new Response("{}", init);
    },
    resolve,
  };
  return { fetcher: createSwaggerFetcher(io), requests };
}

async function setupFetcher(fetcher: SpecFetcher, now = 1000): Promise<Harness> {
  const h = createHarness();
  await h.load((pi) => registerSwagger(pi, deps(fetcher, now)));
  return h;
}

function payload(result: { content: Array<{ text?: string }> }): unknown {
  return JSON.parse(result.content[0]?.text ?? "null");
}

describe("sypi-swagger", () => {
  it("2.0 / 3.0 / 3.1 produce identical list-endpoints and get-schema", async () => {
    const results: Record<string, { endpoints: unknown; pet: unknown }> = {};
    for (const [name, spec] of [
      ["v2", V2],
      ["v30", V3_0],
      ["v31", V3_1],
    ] as const) {
      const { h } = await setup({ [`http://x/${name}`]: spec });
      const load = await h.callTool("swagger", { op: "load", url: `http://x/${name}` });
      expect(load.isError).toBeUndefined();
      const eps = payload(await h.callTool("swagger", { op: "list-endpoints" }));
      const pet = payload(await h.callTool("swagger", { op: "get-schema", name: "Pet" }));
      results[name] = {
        endpoints: (eps as { endpoints: unknown }).endpoints,
        pet: (pet as { schema: unknown }).schema,
      };
    }
    expect(results["v30"]).toEqual(results["v2"]);
    expect(results["v31"]).toEqual(results["v2"]);
    // And the shared shape is what we expect.
    expect(results["v2"]?.pet).toEqual({
      type: "object",
      properties: { id: { type: "integer" }, name: { type: "string" } },
    });
  });

  it("load reports the source version and counts", async () => {
    const { h } = await setup({ "http://x/v2": V2 });
    const summary = payload(await h.callTool("swagger", { op: "load", url: "http://x/v2" })) as {
      sourceVersion: string;
      endpoints: number;
      schemas: number;
      title: string;
    };
    expect(summary.sourceVersion).toBe("swagger 2.0");
    expect(summary.endpoints).toBe(3);
    expect(summary.schemas).toBe(1);
    expect(summary.title).toBe("Pets");
  });

  it("list-endpoints is compact — no bodies or responses", async () => {
    const { h } = await setup({ "http://x/v31": V3_1 });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    const result = await h.callTool("swagger", { op: "list-endpoints" });
    const text = result.content[0]?.text ?? "";
    expect(text).not.toContain("requestBody");
    expect(text).not.toContain("responses");
    expect(text).not.toContain("content");
  });

  it("list-endpoints filters by tag and paginates", async () => {
    const { h } = await setup({ "http://x/v31": V3_1 });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    const page = payload(
      await h.callTool("swagger", { op: "list-endpoints", tag: "pets", offset: 1, limit: 1 }),
    ) as { total: number; returned: number; endpoints: unknown[] };
    expect(page.total).toBe(3);
    expect(page.returned).toBe(1);
    expect(page.endpoints).toHaveLength(1);
  });

  it("honors swagger.defaultLimit and swagger.maxLimit from the profile", async () => {
    const { h } = await setup({ "http://x/v31": V3_1 });
    writeProfile({ name: "personal", swagger: { defaultLimit: 1, maxLimit: 2 } });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    const page = payload(await h.callTool("swagger", { op: "list-endpoints" })) as {
      returned: number;
    };
    expect(page.returned).toBe(1);
    const clamped = payload(await h.callTool("swagger", { op: "list-endpoints", limit: 50 })) as {
      returned: number;
    };
    expect(clamped.returned).toBe(2);
  });

  it("honors project limits only when trusted", () => {
    const h = createHarness();
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir);
    writeFileSync(join(dir, "profile.json"), JSON.stringify({ swagger: { maxLimit: 3 } }));
    expect(readSwaggerConfig(h.cwd, false).maxLimit).toBe(200);
    expect(readSwaggerConfig(h.cwd, true).maxLimit).toBe(3);
  });

  it("describe-endpoint returns one operation", async () => {
    const { h } = await setup({ "http://x/v31": V3_1 });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    const op = payload(
      await h.callTool("swagger", { op: "describe-endpoint", method: "get", path: "/pets/{id}" }),
    ) as { summary: string; method: string };
    expect(op.summary).toBe("Get pet");
    expect(op.method).toBe("GET");
    const missing = await h.callTool("swagger", {
      op: "describe-endpoint",
      method: "get",
      path: "/nope",
    });
    expect(missing.isError).toBe(true);
  });

  it("get-schema on a circular schema emits a link, never loops", async () => {
    const circular = {
      openapi: "3.1.0",
      info: { title: "Tree", version: "1" },
      paths: {},
      components: {
        schemas: {
          Node: {
            type: "object",
            properties: { value: { type: "string" }, next: { $ref: "#/components/schemas/Node" } },
          },
        },
      },
    };
    const { h } = await setup({ "http://x/tree": circular });
    await h.callTool("swagger", { op: "load", url: "http://x/tree" });
    const result = payload(await h.callTool("swagger", { op: "get-schema", name: "Node" })) as {
      schema: { properties: { next: { properties: { next: { $ref: string } } } } };
    };
    // One level resolved (outer next → Node), the level below is a link.
    expect(result.schema.properties.next.properties.next).toEqual({
      $ref: "#/components/schemas/Node",
    });
  });

  it("search finds endpoints and schemas", async () => {
    const { h } = await setup({ "http://x/v31": V3_1 });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    const hits = payload(await h.callTool("swagger", { op: "search", query: "pet" })) as {
      hits: Array<{ kind: string; ref: string }>;
    };
    expect(hits.hits.some((x) => x.kind === "endpoint")).toBe(true);
    expect(hits.hits.some((x) => x.kind === "schema" && x.ref === "Pet")).toBe(true);
  });

  it("list-security surfaces the scheme", async () => {
    const { h } = await setup({ "http://x/v31": V3_1 });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    const sec = payload(await h.callTool("swagger", { op: "list-security" })) as {
      schemes: Record<string, unknown>;
    };
    expect(Object.keys(sec.schemes)).toContain("apiKey");
  });

  it("refuses external $refs by default, opts in with the flag", async () => {
    const external = {
      openapi: "3.1.0",
      info: { title: "Ext", version: "1" },
      paths: {
        "/x": {
          get: {
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": { schema: { $ref: "https://evil.example/schema.json#/Foo" } },
                },
              },
            },
          },
        },
      },
      components: { schemas: {} },
    };
    const { h } = await setup({ "http://x/ext": external });
    const refused = await h.callTool("swagger", { op: "load", url: "http://x/ext" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text ?? "").toContain("external");
    const allowed = await h.callTool("swagger", {
      op: "load",
      url: "http://x/ext",
      allowExternalRefs: true,
    });
    expect(allowed.isError).toBeUndefined();
  });

  describe("malformed specs", () => {
    /** Load `body` verbatim (no JSON.stringify) so the text can be junk. */
    async function loadText(body: string): Promise<{ h: Harness; error: string }> {
      const h = await setupFetcher(routedFetcher({ "http://x/spec": { text: body } }));
      const result = await h.callTool("swagger", { op: "load", url: "http://x/spec" });
      expect(result.isError).toBe(true);
      return { h, error: result.content[0]?.text ?? "" };
    }

    it("rejects a body that is not a document at all", async () => {
      const { error } = await loadText("<html><body>404 Not Found</body></html>");
      expect(error).toContain("did not parse to an object");
    });

    it("rejects a JSON scalar", async () => {
      const { error } = await loadText("42");
      expect(error).toContain("did not parse to an object");
    });

    it("rejects unparseable JSON", async () => {
      const { error } = await loadText('{"openapi": "3.1.0", ');
      expect(error).not.toBe("");
    });

    it("rejects a document with no swagger/openapi discriminator", async () => {
      const { error } = await loadText(JSON.stringify({ info: { title: "Nope" }, paths: {} }));
      expect(error).toContain("discriminator");
    });

    it("leaves no spec loaded after a failed load", async () => {
      const { h } = await loadText("not a spec");
      const query = await h.callTool("swagger", { op: "list-endpoints" });
      expect(query.isError).toBe(true);
      expect(query.content[0]?.text ?? "").toContain("load");
    });

    it("a failed load does not evict the spec already loaded", async () => {
      const h = await setupFetcher(
        routedFetcher({
          "http://x/good": { text: JSON.stringify(V3_1) },
          "http://x/bad": { text: "not a spec" },
        }),
      );
      await h.callTool("swagger", { op: "load", url: "http://x/good" });
      expect((await h.callTool("swagger", { op: "load", url: "http://x/bad" })).isError).toBe(true);
      const eps = payload(await h.callTool("swagger", { op: "list-endpoints" })) as {
        endpoints: unknown[];
      };
      expect(eps.endpoints).toHaveLength(3);
    });

    it("loads a spec that violates the schema, surfacing warnings instead of failing", async () => {
      // Right discriminator, wrong shapes: `validate` must report, not throw,
      // so a mildly broken vendor spec stays queryable.
      const h = await setupFetcher(
        routedFetcher({
          "http://x/loose": {
            text: JSON.stringify({
              openapi: "3.1.0",
              info: { title: "Loose" },
              paths: { "/x": { get: { responses: { "200": {} } } } },
            }),
          },
        }),
      );
      const result = await h.callTool("swagger", { op: "load", url: "http://x/loose" });
      expect(result.isError).toBeUndefined();
      const summary = payload(result) as { validationWarnings?: string[] };
      expect(summary.validationWarnings ?? []).toContain(
        "/paths/~1x/get/responses/200: must have required property 'description'",
      );
      const eps = payload(await h.callTool("swagger", { op: "list-endpoints" })) as {
        endpoints: unknown[];
      };
      expect(eps.endpoints).toHaveLength(1);
    });

    it("reports a missing local file as a read error, not a parse error", async () => {
      const h = await setupFetcher(routedFetcher({}));
      const result = await h.callTool("swagger", { op: "load", path: "/no/such/spec.json" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text ?? "").toContain("could not read");
    });
  });

  it("query before load errors", async () => {
    const { h } = await setup({});
    const result = await h.callTool("swagger", { op: "list-endpoints" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text ?? "").toContain("load");
  });

  it("get-schema for an unknown name errors", async () => {
    const { h } = await setup({ "http://x/v31": V3_1 });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    const result = await h.callTool("swagger", { op: "get-schema", name: "Ghost" });
    expect(result.isError).toBe(true);
  });

  it("reuses the cache within TTL, re-fetches on refresh", async () => {
    const { h, calls } = await setup({ "http://x/v31": V3_1 });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    await h.callTool("swagger", { op: "load", url: "http://x/v31" });
    expect(calls()).toBe(1);
    await h.callTool("swagger", { op: "load", url: "http://x/v31", refresh: true });
    expect(calls()).toBe(2);
  });

  it("discover:true resolves a base URL via a convention path", async () => {
    const fetcher = routedFetcher({
      "http://api/openapi.json": { text: JSON.stringify(V3_1) },
      // The base itself returns a non-spec landing body — discovery must fall through.
      "http://api": { text: "<html>hello</html>" },
    });
    const h = await setupFetcher(fetcher);
    const summary = payload(
      await h.callTool("swagger", { op: "load", url: "http://api", discover: true }),
    ) as { loaded: string; endpoints: number };
    expect(summary.loaded).toBe("http://api/openapi.json");
    expect(summary.endpoints).toBe(3);
    // And the loaded spec is queryable without ever naming the path.
    const eps = payload(await h.callTool("swagger", { op: "list-endpoints" })) as { total: number };
    expect(eps.total).toBe(3);
  });

  it("discover:true forwards auth to base and spec probes", async () => {
    const calls: Array<{ url: string; auth: string | undefined }> = [];
    const fetcher: SpecFetcher = async (url, options) => {
      calls.push({ url, auth: options.auth });
      if (url === "https://secure.example") {
        return { text: "<html>login</html>" };
      }
      if (url === "https://secure.example/openapi.json") {
        return { text: JSON.stringify(V3_1) };
      }
      throw new SwaggerError(`no route for ${url}`);
    };
    const h = await setupFetcher(fetcher);
    const result = await h.callTool("swagger", {
      op: "load",
      url: "https://secure.example",
      auth: "Bearer secret",
      discover: true,
    });
    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([
      { url: "https://secure.example", auth: "Bearer secret" },
      { url: "https://secure.example/openapi.json", auth: "Bearer secret" },
      { url: "https://secure.example/openapi.json", auth: "Bearer secret" },
    ]);
  });

  it("discover:true honors an RFC 8631 service-desc link header", async () => {
    const fetcher = routedFetcher({
      // Base advertises the spec via a Link header, its own body is not a spec.
      "http://api": {
        text: "{}",
        linkHeader: '</static/spec.json>; rel="service-desc"; type="application/openapi+json"',
      },
      "http://api/static/spec.json": { text: JSON.stringify(V3_1) },
      // A convention path also exists; the link header must win over it.
      "http://api/openapi.json": { text: JSON.stringify(V2) },
    });
    const h = await setupFetcher(fetcher);
    const summary = payload(
      await h.callTool("swagger", { op: "load", url: "http://api", discover: true }),
    ) as { loaded: string; sourceVersion: string };
    expect(summary.loaded).toBe("http://api/static/spec.json");
    expect(summary.sourceVersion).toBe("openapi 3.1.0");
  });

  it("discover:true ignores a cross-host Link candidate (SSRF/credential-leak guard)", async () => {
    const fetcher = routedFetcher({
      // A compromised/MITM'd base advertises an attacker-hosted spec. If followed,
      // loadSpec would re-fetch it WITH the user's auth — must be dropped.
      "http://api": {
        text: "{}",
        linkHeader: '<http://attacker.evil/openapi.json>; rel="service-desc"',
      },
      "http://attacker.evil/openapi.json": { text: JSON.stringify(V3_1) },
    });
    const h = await setupFetcher(fetcher);
    const result = await h.callTool("swagger", { op: "load", url: "http://api", discover: true });
    // No same-origin candidate resolves, so discovery fails rather than fetching the attacker host.
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text ?? "").toContain("could not discover");
  });

  it("discover:true fails cleanly when nothing resolves", async () => {
    const fetcher = routedFetcher({
      "http://api": { text: "<html>no spec here</html>" },
    });
    const h = await setupFetcher(fetcher);
    const result = await h.callTool("swagger", { op: "load", url: "http://api", discover: true });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text ?? "").toContain("could not discover");
  });

  it("discover:true rejects a `path` (it resolves URLs, not files)", async () => {
    const h = await setupFetcher(routedFetcher({}));
    const result = await h.callTool("swagger", {
      op: "load",
      url: "http://api",
      path: "/tmp/spec.json",
      discover: true,
    });
    expect(result.isError).toBe(true);
  });

  it("the default fetcher refuses non-http schemes (SSRF/LFI guard)", async () => {
    await expect(defaultFetcher("file:///etc/passwd", {})).rejects.toThrow(SwaggerError);
    await expect(defaultFetcher("ftp://host/spec.yaml", {})).rejects.toThrow(/only http/);
  });

  it("refuses private, metadata, multicast, IPv6, and encoded literal targets before transport", async () => {
    const { fetcher, requests } = guardedNetwork({}, async () => ["93.184.216.34"]);
    for (const url of [
      "http://127.0.0.1/spec.json",
      "http://10.0.0.1/spec.json",
      "http://169.254.169.254/latest/meta-data",
      "http://224.0.0.1/spec.json",
      "http://[::1]/spec.json",
      "http://[fc00::1]/spec.json",
      "http://[ff02::1]/spec.json",
      "http://0177.0.0.1/spec.json",
      "http://0x7f.0.0.1/spec.json",
    ]) {
      await expect(fetcher(url, {}), url).rejects.toThrow(SwaggerError);
    }
    expect(requests).toEqual([]);
  });

  it("rejects DNS answers for private networks before the request", async () => {
    const { fetcher, requests } = guardedNetwork(
      { "https://api.example/spec.json": { status: 200 } },
      async () => ["93.184.216.34", "10.0.0.7"],
    );
    await expect(fetcher("https://api.example/spec.json", {})).rejects.toThrow(/10\.0\.0\.7/);
    expect(requests).toEqual([]);
  });

  it("rechecks same-host redirect DNS before the next request, refusing a rebinding", async () => {
    let resolutions = 0;
    const { fetcher, requests } = guardedNetwork(
      { "https://api.example/spec.json": { status: 302, location: "/rebinding.json" } },
      async () => {
        resolutions += 1;
        return resolutions === 1 ? ["93.184.216.34"] : ["192.168.1.3"];
      },
    );
    await expect(fetcher("https://api.example/spec.json", {})).rejects.toThrow(/192\.168\.1\.3/);
    expect(resolutions).toBe(2);
    expect(requests).toEqual(["https://api.example/spec.json"]);
  });

  it("checks a redirect target before transport even when it is private", async () => {
    const { fetcher, requests } = guardedNetwork(
      {
        "https://api.example/spec.json": {
          status: 302,
          location: "http://169.254.169.254/latest/meta-data",
        },
      },
      async () => ["93.184.216.34"],
    );
    await expect(fetcher("https://api.example/spec.json", {})).rejects.toThrow(/169\.254/);
    expect(requests).toEqual(["https://api.example/spec.json"]);
  });
});
