import { afterEach, expect, it } from "vitest";
import {
  app,
  cleanup,
  firstCells,
  homeFiles,
  REGISTRIES,
  registry,
  settings,
  WORKSPACE,
} from "./helpers.ts";

afterEach(cleanup);

const MS_META = JSON.stringify({
  name: "ms",
  version: "2.1.3",
  description: "Tiny millisecond conversion utility",
  types: "./index.d.ts",
});
const ROUTES = {
  "registry.npmjs.org/ms/2.1.3": { body: MS_META },
  "cdn.jsdelivr.net/npm/ms@2.1.3/README.md": {
    body: "# ms\n\nConvert time strings.\n\n## Usage\n\nCall `ms('2 days')` to get milliseconds.\n",
  },
  "cdn.jsdelivr.net/npm/ms@2.1.3/index.d.ts": {
    body: "/** Converts a string to ms. */\nexport declare function ms(value: string): number;\n",
  },
  "docs.rs/tokio/1.37.0/tokio/": {
    body: "<html><main><h1>Crate tokio</h1><p>An event-driven runtime.</p><h2>Spawning</h2><p>Use <code>tokio::spawn</code> to start tasks.</p></main></html>",
  },
  "pypi.org/pypi/Flask/3.0.0/json": {
    body: JSON.stringify({
      info: {
        name: "Flask",
        version: "3.0.0",
        summary: "Micro web framework",
        description: `# Flask\n\nA micro framework.\n\n## Routing\n\nUse @app.route.\n${"padding ".repeat(200)}`,
      },
    }),
  },
  "pkg.go.dev/golang.org/x/text@v0.14.0": {
    body: "<main><h1>text</h1><h2>Index</h2><p>Package text provides language tooling.</p></main>",
  },
};
const MS_REQUESTS = [
  "registry.npmjs.org/ms/2.1.3",
  "cdn.jsdelivr.net/npm/ms@2.1.3/README.md",
  "cdn.jsdelivr.net/npm/ms@2.1.3/index.d.ts",
];
const meta = (result: Record<string, unknown>, key: string) =>
  (result["meta"] as { key: string; value: string }[]).find((m) => m.key === key)?.value;

async function machine(config: unknown = settings(), cap?: number, clock?: () => number) {
  const fake = await registry(ROUTES);
  const t = app(
    WORKSPACE,
    config,
    { base: fake.base, ...(cap === undefined ? {} : { cap }) },
    clock,
  );
  homeFiles(t.home);
  return { t, fake };
}

it("fetches the README and types of a package that is not installed, at the version the manifest pins", async () => {
  const { t, fake } = await machine();
  const out = await t.call("docs.search", { package: "ms", query: "milliseconds" });
  expect(fake.seen).toEqual(MS_REQUESTS);
  expect(firstCells(out)).toEqual(["readme/usage"]);
  expect(meta(out, "Source")).toBe("registry");
  expect(meta(out, "README")).toBe("https://cdn.jsdelivr.net/npm/ms@2.1.3/README.md");
  expect(out["notes"]).toContain("ms has no copy installed here; documentation is for 2.1.3.");
  const read = await t.call("docs.read", { package: "ms", section: "function ms" });
  expect(read["text"]).toContain("Converts a string to ms.");
});

it("serves the second lookup from the cache, and fetches again on refresh", async () => {
  const { t, fake } = await machine();
  await t.call("docs.read", { package: "ms" });
  const again = await t.call("docs.read", { package: "ms" });
  expect(fake.seen).toHaveLength(3);
  expect(meta(again, "Source")).toBe("registry (cached)");
  await t.call("docs.read", { package: "ms", refresh: true });
  expect(fake.seen).toHaveLength(6);
});

it("fetches again once a cached answer is older than the time to live", async () => {
  let now = 1_000_000;
  const { t, fake } = await machine(settings({ cacheTtlHours: 1 }), undefined, () => now);
  await t.call("docs.read", { package: "ms" });
  now += 30 * 60_000;
  await t.call("docs.read", { package: "ms" });
  expect(fake.seen).toHaveLength(3);
  now += 40 * 60_000;
  await t.call("docs.read", { package: "ms" });
  expect(fake.seen).toHaveLength(6);
});

it("keeps no more cached answers than the entry cap", async () => {
  const { t } = await machine(settings({ cacheMaxEntries: 2 }));
  await t.call("docs.read", { package: "ms" });
  expect(t.cache.stats().entries).toBe(2);
});

it("does not cache an answer larger than the byte cap, so it is fetched each time", async () => {
  const huge = {
    "registry.npmjs.org/ms/2.1.3": {
      body: `${MS_META.slice(0, -1)},"readme":"${"x".repeat(70_000)}"}`,
    },
  };
  const big = await registry({ ...ROUTES, ...huge });
  const t = app(WORKSPACE, settings({ cacheMaxBytes: 65_536 }), { base: big.base, cap: 100_000 });
  await t.call("docs.read", { package: "ms" });
  await t.call("docs.read", { package: "ms" });
  expect(big.seen.filter((path) => path === "registry.npmjs.org/ms/2.1.3")).toHaveLength(2);
  expect(big.seen.filter((path) => path.endsWith("README.md"))).toHaveLength(1);
  expect(t.cache.stats().bytes).toBeLessThanOrEqual(65_536);
});

it("reads crate docs from an HTML page, headings becoming sections", async () => {
  const { t } = await machine();
  const out = await t.call("docs.search", { package: "tokio", query: "spawn tasks" });
  expect(firstCells(out)).toEqual(["docsrs/spawning"]);
  expect(meta(out, "Package")).toBe("tokio 1.37.0 (cargo)");
  const read = await t.call("docs.read", { package: "tokio", section: "spawning" });
  expect(read["text"]).toBe("Use `tokio::spawn` to start tasks.");
});

it("reads a Go module's page and a PyPI description, even when the JSON was cut at the response cap", async () => {
  const { t } = await machine(settings(), 700);
  const go = await t.call("docs.read", { package: "golang.org/x/text", section: "index" });
  expect(go["text"]).toContain("language tooling");
  const flask = await t.call("docs.read", { package: "Flask", section: "routing" });
  expect(flask["text"]).toContain("Use @app.route.");
  expect(flask["notes"]).toEqual(expect.arrayContaining([expect.stringContaining("response cap")]));
});

it("says how to connect a registry when no destination covers the request, and which are covered", async () => {
  const none = await machine({});
  await expect(none.t.call("docs.read", { package: "ms" })).rejects.toThrow(
    "No registry is connected",
  );
  const partial = await machine(settings({}, [REGISTRIES[2] as string]));
  await expect(partial.t.call("docs.read", { package: "ms" })).rejects.toThrow(
    "Covered: https://docs.rs/",
  );
  expect(partial.fake.seen).toEqual([]);
});

it("reports a package the registries do not know", async () => {
  const { t } = await machine();
  await expect(t.call("docs.read", { package: "ghost", ecosystem: "npm" })).rejects.toThrow(
    "No documentation for ghost from the registries. https://registry.npmjs.org/ghost/latest: HTTP 404",
  );
});

it("goes to the network only when local files are missing, or when asked to", async () => {
  const auto = await machine();
  homeFiles(auto.t.home);
  await auto.t.call("docs.read", { package: "zod" });
  expect(auto.fake.seen).toEqual([]);
  await auto.t.call("docs.read", { package: "ms" });
  expect(auto.fake.seen).toEqual(MS_REQUESTS);
  const forced = await machine();
  await expect(forced.t.call("docs.read", { package: "ms", source: "local" })).rejects.toThrow(
    "no copy of it is installed in this workspace",
  );
  expect(forced.fake.seen).toEqual([]);
});

it("asks the mirrors a person configures instead of the public registries", async () => {
  const fake = await registry({
    "mirror.example/npm/ms/2.1.3": { body: MS_META },
    "mirror.example/files/ms@2.1.3/README.md": { body: "# ms mirrored\n\nServed by the mirror." },
    "mirror.example/files/ms@2.1.3/index.d.ts": { body: "export declare const mirrored: 1;" },
  });
  const config = settings(
    { registries: { npm: "https://mirror.example/npm", files: "https://mirror.example/files/" } },
    ["https://mirror.example/"],
  );
  const t = app(WORKSPACE, config, { base: fake.base });
  const out = await t.call("docs.search", { package: "ms", query: "mirror" });
  expect(fake.seen).toEqual([
    "mirror.example/npm/ms/2.1.3",
    "mirror.example/files/ms@2.1.3/README.md",
    "mirror.example/files/ms@2.1.3/index.d.ts",
  ]);
  expect(out["count"]).toBe(2);
});
