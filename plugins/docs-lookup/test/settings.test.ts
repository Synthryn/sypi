import { afterEach, expect, it } from "vitest";
import { app, cleanup, homeFiles, registry, settings, WORKSPACE, type App } from "./helpers.ts";

afterEach(cleanup);

const MANY = {
  ...WORKSPACE,
  "package.json": JSON.stringify({
    dependencies: Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`dep${n}`, "1.0.0"])),
  }),
  "node_modules/dep1/package.json": '{"version":"1.0.0","types":"index.d.ts"}',
  "node_modules/dep1/index.d.ts": "/** Alpha thing. */\nexport declare function alpha(): void;",
  "node_modules/dep1/README.md": `# Intro\n\n${Array.from({ length: 12 }, (_, n) => `## Part ${n}\n\nalpha text ${"filler ".repeat(40)}\n${Array.from({ length: 30 }, (_x, l) => `line ${l} about alpha`).join("\n")}`).join("\n\n")}`,
};
type Probe = (t: App) => Promise<unknown>;
const rows = async (t: App, tool: string, input: Record<string, unknown>) =>
  ((await t.call(tool, input))["rows"] as string[][]).length;
const listed = (t: App) =>
  t
    .nodes()
    .flatMap((node) => (node.kind === "choice" && node.nodeId === "pick" ? node.options : []));

/** Each setting, two values, and something it changes: every value must change what is drawn or returned. */
const CASES: [string, number | boolean | string, number | boolean | string, Probe][] = [
  [
    "readChars",
    500,
    3000,
    async (t) =>
      ((await t.call("docs.read", { package: "dep1", section: "readme/part-3" }))["text"] as string)
        .length,
  ],
  ["searchResults", 2, 9, (t) => rows(t, "docs.search", { package: "dep1", query: "alpha" })],
  [
    "snippetChars",
    40,
    300,
    async (t) =>
      (
        (await t.call("docs.search", { package: "dep1", query: "alpha" }))["rows"] as string[][]
      )[0]?.[2]?.length,
  ],
  ["sectionsShown", 5, 20, (t) => rows(t, "docs.read", { package: "dep1" })],
  ["depsShown", 5, 30, (t) => rows(t, "docs.resolve", {})],
  ["includeTypes", false, true, (t) => rows(t, "docs.read", { package: "dep1", ecosystem: "npm" })],
  ["localFileBytes", 4096, 262_144, (t) => rows(t, "docs.read", { package: "dep1" })],
  [
    "panelLines",
    5,
    60,
    async (t) => {
      await t.open("dep1");
      await t.choose("section", "s2");
      return t
        .texts()
        .find((text) => text.startsWith("alpha text"))
        ?.split("\n").length;
    },
  ],
];

it.each(CASES)(
  "%s changes what is returned or drawn when its value changes",
  async (name, low, high, probe) => {
    const outcome = async (value: unknown) => {
      const t = app(MANY, { [name]: value });
      homeFiles(t.home);
      return probe(t);
    };
    expect(await outcome(low)).not.toEqual(await outcome(high));
  },
);

it("timeoutSeconds is the time the host is given for each registry request", async () => {
  const fake = await registry({});
  const asked = async (seconds: number) => {
    const t = app(WORKSPACE, settings({ timeoutSeconds: seconds }), { base: fake.base });
    await t.call("docs.read", { package: "ms" }).catch(() => undefined);
    return t.admitted
      .filter((entry) => (entry["effect"] as { kind: string }).kind === "network.request")
      .map((entry) => entry["remainingMs"]);
  };
  expect((await asked(5))[0]).toBe(5000);
  expect((await asked(60))[0]).toBe(60_000);
});

it("source decides where documentation comes from: local only, registries only, or local first", async () => {
  const fake = await registry({
    "registry.npmjs.org/zod/3.22.4": { body: '{"version":"3.22.4"}' },
    "cdn.jsdelivr.net/npm/zod@3.22.4/README.md": {
      body: "# Zod from the registry\n\nremote only text",
    },
  });
  const read = async (source: string) => {
    const t = app(WORKSPACE, settings({ source }), { base: fake.base });
    return t.call("docs.search", { package: "zod", query: "remote only" });
  };
  expect((await read("registry"))["count"]).toBe(1);
  expect((await read("auto"))["count"]).toBe(0);
  expect((await read("local"))["count"]).toBe(0);
});

it("a call's source overrides the setting", async () => {
  const t = app(WORKSPACE, settings({ source: "registry" }));
  const out = await t.call("docs.read", { package: "zod", source: "local" });
  expect(out["summary"]).toContain("zod 3.22.4 (npm)");
  expect(t.gets).toEqual([]);
});

it("the settings the panel reads are the profile's current ones", async () => {
  const t = app(MANY, { depsShown: 5 });
  await t.open();
  expect(listed(t)).toHaveLength(5);
  t.nextConfig({ depsShown: 20 });
  await t.press("refresh");
  expect(listed(t)).toHaveLength(20);
});
