import assert from "node:assert/strict";
import test from "node:test";

const solid = await import("@sytui/solid");
const metadata = await import("@sytui/solid/package.json", { with: { type: "json" } });

test("compiled Solid adapter entrypoint exposes the supported public operations", () => {
  for (const name of [
    "mountSolid",
    "tryMountSolid",
    "createSolidHostRenderer",
    "projectElement",
    "normalizeProjectedScene",
    "deriveSceneArtifacts",
  ]) {
    assert.equal(typeof solid[name], "function", `missing compiled @sytui/solid export: ${name}`);
  }
});

test("compiled Solid adapter entrypoint keeps host internals private", () => {
  for (const name of ["SolidMount", "SolidAdapterException", "createRenderContext"]) {
    assert.equal(name in solid, false, `private implementation leaked from @sytui/solid: ${name}`);
  }
});

test("compiled Solid package keeps its packed entrypoint metadata explicit", () => {
  assert.deepEqual(metadata.default, {
    ...metadata.default,
    name: "@sytui/solid",
    version: "0.0.0",
    private: true,
    files: ["dist", "README.md", "LICENSE", "THIRD-PARTY-NOTICES"],
    exports: {
      ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
      "./package.json": "./package.json",
    },
  });
});
