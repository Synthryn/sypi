import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest the host accepts, whose page slash name and client module nothing else holds", () => {
  expect(() => checkManifest(manifest as never)).not.toThrow(/./u);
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
