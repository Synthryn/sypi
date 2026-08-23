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
  assert.deepEqual(Object.keys(vue).toSorted(), [
    "deriveSceneArtifacts",
    "mountVue",
    "normalizeProjectedScene",
    "projectElement",
    "tryMountVue",
  ]);
});

test("compiled Vue package rejects private implementation subpaths", async () => {
  await assert.rejects(import("@sytui/vue/dist/index.js"), {
    code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
  });
  await assert.rejects(import("@sytui/vue/renderer"), {
    code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
  });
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
