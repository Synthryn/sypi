import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});

it("carries the /stats page of the former stats package", () => {
  expect(manifest.clientSurfaces.module).toBe("usage-stats");
  expect(manifest.clientSurfaces.pages.flatMap((page) => page.slash)).toEqual(["stats"]);
  expect(manifest.commands.map(({ name }) => name)).toEqual(["insights"]);
});

const surfaces = manifest.clientSurfaces;
const withSurfaces = (changed: unknown) => ({ ...manifest, clientSurfaces: changed }) as never;

it("rejects a page or terminal the host cannot draw", () => {
  for (const bad of [
    { ...surfaces, module: "not-shipped" },
    { ...surfaces, version: 2 },
    { ...surfaces, pages: [{ id: "Stats", title: "Stats", slash: ["stats"] }] },
    { ...surfaces, pages: [{ id: "stats", title: "Stats", slash: ["help"] }] },
    { ...surfaces, pages: [], terminals: [] },
    { ...surfaces, terminals: [{ id: "nvim" }] },
  ])
    expect(() => checkManifest(withSurfaces(bad))).toThrow(/./u);
});
