import assert from "node:assert/strict";
import test from "node:test";

const react = await import("@sytui/react");
const metadata = await import("@sytui/react/package.json", { with: { type: "json" } });

test("compiled React adapter entrypoint exposes the supported public operations", () => {
  for (const name of ["mountReact", "tryMountReact", "reactPrimitive"]) {
    assert.equal(typeof react[name], "function", `missing compiled @sytui/react export: ${name}`);
  }
  assert.deepEqual(react.REACT_EXPERIMENT_COMPATIBILITY, {
    maturity: "experimental",
    publishable: false,
    react: "19.2.8",
    reconciler: "0.33.0",
    rendererApi: "react-reconciler/public-host-config",
  });
  assert.deepEqual(Object.keys(react).toSorted(), [
    "REACT_EXPERIMENT_COMPATIBILITY",
    "mountReact",
    "reactPrimitive",
    "tryMountReact",
  ]);
});

test("compiled React package rejects private implementation subpaths", async () => {
  await assert.rejects(import("@sytui/react/dist/index.js"), {
    code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
  });
  await assert.rejects(import("@sytui/react/renderer"), {
    code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
  });
});

test("compiled React adapter entrypoint keeps host internals private", () => {
  for (const name of ["createReactHostRoot", "ReactMount", "ReactAdapterException"]) {
    assert.equal(name in react, false, `private implementation leaked from @sytui/react: ${name}`);
  }
});

test("compiled React package keeps its packed entrypoint metadata explicit", () => {
  assert.deepEqual(metadata.default, {
    ...metadata.default,
    name: "@sytui/react",
    version: "0.0.0",
    private: true,
    files: ["dist", "README.md", "LICENSE", "THIRD-PARTY-NOTICES"],
    exports: {
      ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
      "./package.json": "./package.json",
    },
  });
});
