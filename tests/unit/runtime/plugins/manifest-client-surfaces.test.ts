import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

const identity = {
  origin: "local:viewer",
  id: "viewer",
  version: "1.0.0",
  digest: `sha256:${"c".repeat(64)}`,
};
const base = {
  manifestVersion: 1,
  identity,
  hostProtocol: "^1.0.0",
  platforms: ["darwin-arm64"],
  dependencies: [],
  entry: { kind: "declarative" },
  runtimes: [],
  commands: [{ id: "viewer", name: "review", description: "Review changes" }],
  tools: [],
  hooks: [],
  ui: { portable: true, surfaces: [] },
  state: { schema: 1, concurrentGenerationWrites: false },
  requestedCapabilities: [],
  impact: {
    staticPrompt: [],
    conditionalPrompt: [],
    modelCalls: { beforeInvocation: "none", afterInvocation: "workflow-dependent" },
    contextBytes: { status: "unknown" },
    tokens: { status: "unknown" },
  },
};
async function disclose(clientSurfaces: unknown) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-surfaces-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, clientSurfaces }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const surfaces = {
  version: 1,
  module: "stats-page",
  pages: [{ id: "stats", title: "Stats", slash: ["stats"], icon: "chart" }],
  terminals: [{ id: "lazygit", title: "lazygit" }],
};

it("carries pages and terminals to the disclosed manifest", async () => {
  const result = await disclose(surfaces);
  expect(result.status).toBe("disclosed");
  expect(result.status === "disclosed" ? result.manifests[0]?.clientSurfaces : undefined).toEqual(
    surfaces,
  );
});

it("refuses an invalid page or terminal declaration", async () => {
  for (const bad of [
    { ...surfaces, version: 2 },
    { ...surfaces, module: "Stats Page" },
    { ...surfaces, pages: [], terminals: [] },
    { ...surfaces, extra: true },
    { ...surfaces, pages: [{ id: "Stats", title: "Stats", slash: [] }] },
    { ...surfaces, pages: [{ id: "stats", title: "", slash: [] }] },
    { ...surfaces, pages: [{ id: "stats", title: "Stats", slash: ["a b"] }] },
    { ...surfaces, pages: [{ id: "stats", title: "Stats", slash: [], run: "x" }] },
    { ...surfaces, pages: [{ id: "stats", title: "Stats", slash: [], icon: "Bad icon" }] },
    { ...surfaces, pages: [surfaces.pages[0], surfaces.pages[0]] },
    { ...surfaces, terminals: [{ id: "nvim" }] },
    {
      ...surfaces,
      terminals: [
        { id: "nvim", title: "n" },
        { id: "nvim", title: "m" },
      ],
    },
    { ...surfaces, pages: [{ ...surfaces.pages[0], view: "" }] },
    // Without a client module every page must name the view the host draws.
    { version: 1, pages: [surfaces.pages[0]], terminals: [] },
    Array.from({ length: 9 }, (_, at) => at),
  ]) {
    expect((await disclose(bad)).status).not.toBe("disclosed");
  }
});

it("accepts a package with no client module whose pages name a view", async () => {
  const pagesOnly = {
    version: 1,
    pages: [{ id: "board", title: "Board", slash: ["board"], view: "board-view" }],
    terminals: [{ id: "shell", title: "Shell" }],
  };
  const result = await disclose(pagesOnly);
  expect(result.status).toBe("disclosed");
  expect(result.status === "disclosed" ? result.manifests[0]?.clientSurfaces : undefined).toEqual(
    pagesOnly,
  );
});
