import assert from "node:assert/strict";
import test from "node:test";

const vue = await import("@sytui/vue");
const metadata = await import("@sytui/vue/package.json", { with: { type: "json" } });

test("compiled Vue adapter entrypoint exposes the supported public operations", () => {
  for (const name of [
    "mountVue",
    "tryMountVue",
    "projectElement",
    "normalizeProjectedScene",
    "deriveSceneArtifacts",
  ]) {
    assert.equal(typeof vue[name], "function", `missing compiled @sytui/vue export: ${name}`);
  }
});

test("compiled Vue adapter entrypoint keeps host internals private", () => {
  for (const name of ["VueMount", "VueAdapterException", "createVueHostRenderer"]) {
    assert.equal(name in vue, false, `private implementation leaked from @sytui/vue: ${name}`);
  }
});

test("compiled Vue package keeps its packed entrypoint metadata explicit", () => {
  assert.deepEqual(metadata.default, {
    ...metadata.default,
    name: "@sytui/vue",
    version: "0.0.0",
    private: true,
    files: ["dist", "README.md", "LICENSE", "THIRD-PARTY-NOTICES"],
    exports: {
      ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
      "./package.json": "./package.json",
    },
  });
});
