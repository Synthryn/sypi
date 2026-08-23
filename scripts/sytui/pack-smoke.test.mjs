#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";

import {
  ADAPTER_PACKAGE_NAMES,
  CORE_PUBLIC_PACKAGE_NAMES,
  PUBLIC_PACKAGE_NAMES,
  REQUIRED_PUBLIC_IMPORTS,
  assertPackageInventory,
  assertPackedEntryMetadata,
  assertPackedExportTargets,
  assertRuntimeDependencyGraph,
  assertTarballDigests,
  packageBuildOrder,
  packageRuntimeClosure,
  publicExportSubpaths,
  publicExportTargets,
  tarballDigests,
} from "./pack-smoke.mjs";
import { packageEntries } from "./pack-smoke-support.mjs";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../..");

void test("packs every extraction manifest into offline consumer coverage", () => {
  assert.deepEqual(REQUIRED_PUBLIC_IMPORTS, ["@sytui/spec", "@sytui/core", "@sytui/ui", "sytui"]);
  assert.equal(PUBLIC_PACKAGE_NAMES.length, 14);
  assert.deepEqual(ADAPTER_PACKAGE_NAMES, ["@sytui/react", "@sytui/solid", "@sytui/vue"]);
  assert.equal(CORE_PUBLIC_PACKAGE_NAMES.length, 11);
  assert.ok(PUBLIC_PACKAGE_NAMES.includes("sytui"));
  for (const entry of packageEntries().values()) {
    assert.equal(typeof entry.manifest.scripts?.["pack:check"], "string", entry.manifest.name);
  }

  const order = packageBuildOrder();
  assert.equal(new Set(order).size, order.length);
  assert.deepEqual(new Set(order), new Set(PUBLIC_PACKAGE_NAMES));
  assert.ok(order.indexOf("@sytui/spec") < order.indexOf("@sytui/core"));
  assert.ok(order.indexOf("@sytui/core") < order.indexOf("sytui"));
});

void test("rejects a pack set mutation that drops a declared runtime edge", () => {
  const withoutSpec = PUBLIC_PACKAGE_NAMES.filter((name) => name !== "@sytui/spec");
  assert.throws(
    () => assertPackageInventory(withoutSpec),
    /expected 13 extraction manifests, found 14/,
  );
  assert.throws(
    () => assertRuntimeDependencyGraph(withoutSpec),
    /declares a dependency outside the pack set: @sytui\/spec/,
  );
});

void test("keeps each package install closed to its local runtime dependencies", () => {
  const entries = packageEntries();
  for (const name of PUBLIC_PACKAGE_NAMES) {
    const closure = packageRuntimeClosure(name, entries);
    assert.equal(closure.at(-1), name);
    const dependencies = new Set(closure);
    for (const packageName of closure) {
      const manifest = entries.get(packageName)?.manifest;
      assert.ok(manifest);
      for (const dependency of Object.keys(manifest.dependencies ?? {})) {
        assert.ok(dependencies.has(dependency), `${name} closure omits ${dependency}`);
      }
    }
  }
});

void test("keeps root consumers independent of the prototype primitives package", () => {
  const entries = packageEntries();
  for (const name of ["sytui", "@sytui/ui"]) {
    const closure = packageRuntimeClosure(name, entries);
    assert.equal(closure.includes("@sytui/primitives"), false, name);
  }
});

void test("keeps attribution assets declared and byte-identical in every package", () => {
  const rootAssets = ["LICENSE", "THIRD-PARTY-NOTICES"].map((name) =>
    readFileSync(join(REPOSITORY_ROOT, name)),
  );
  for (const entry of packageEntries().values()) {
    for (const [index, name] of ["LICENSE", "THIRD-PARTY-NOTICES"].entries()) {
      assert.ok(entry.manifest.files?.includes(name), `${entry.manifest.name} omits ${name}`);
      assert.deepEqual(readFileSync(join(entry.directory, name)), rootAssets[index]);
    }
  }
});

void test("locks packed manifests, engines, and every exported artifact target", () => {
  for (const entry of packageEntries().values()) {
    const { manifest } = entry;
    const targets = publicExportTargets(manifest.exports);
    const archiveEntries = new Set(targets.map(({ target }) => `package/${target.slice(2)}`));
    assert.deepEqual(
      publicExportSubpaths(manifest.exports),
      Object.keys(manifest.exports).toSorted(),
    );
    assert.doesNotThrow(() => assertPackedEntryMetadata(manifest.name, manifest, manifest));
    assert.doesNotThrow(() => assertPackedExportTargets(manifest.name, manifest, archiveEntries));
    const changedEngines = { ...manifest, engines: { node: ">=99" } };
    assert.throws(
      () => assertPackedEntryMetadata(manifest.name, manifest, changedEngines),
      /engines entry/,
    );
  }
});

void test("rejects an exported subpath whose packed target is absent", () => {
  const manifest = {
    name: "@sytui/example",
    exports: {
      ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
      "./package.json": "./package.json",
    },
  };
  assert.deepEqual(publicExportTargets(manifest.exports), [
    { subpath: ".", target: "./dist/index.d.ts" },
    { subpath: ".", target: "./dist/index.js" },
    { subpath: "./package.json", target: "./package.json" },
  ]);
  assert.throws(
    () =>
      assertPackedExportTargets(
        manifest.name,
        manifest,
        new Set(["package/package.json", "package/dist/index.js"]),
      ),
    /missing \.\/dist\/index\.d\.ts/u,
  );
});

void test("binds every packed consumer to immutable tarball bytes", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-pack-digest-"));
  const tarball = join(directory, "fixture.tgz");
  try {
    writeFileSync(tarball, Buffer.from("packed fixture bytes\n"));
    const expected = tarballDigests(tarball);
    assert.deepEqual(assertTarballDigests("fixture", tarball, expected), expected);
    writeFileSync(tarball, Buffer.from("changed fixture bytes\n"));
    assert.throws(
      () => assertTarballDigests("fixture", tarball, expected),
      /packed fixture tarball (?:sha256|sha1|sha512|integrity) digest changed/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("does not mask peer resolution in packed consumer installers", () => {
  for (const path of [
    join(REPOSITORY_ROOT, "scripts/sytui/pack-smoke.mjs"),
    join(REPOSITORY_ROOT, "packages/sytui/scripts/pack-check.mjs"),
  ]) {
    const source = readFileSync(path, "utf8");
    assert.doesNotMatch(source, /--omit=peer|--legacy-peer-deps/u, path);
    assert.match(source, /--registry=/u, path);
  }
});
