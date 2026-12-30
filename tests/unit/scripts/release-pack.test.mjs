import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  installScripts,
  publishOrder,
  sdkManifest,
  sytuiDependency,
} from "../../../scripts/release-pack.mjs";

void test("pinning SyTUI needs a version", () => {
  const dependencies = { sytui: "file:x.tgz" };
  for (const bad of [undefined, "", "--release", "latest"])
    assert.throws(() => sytuiDependency(dependencies, bad), /needs a version/u);
  assert.deepEqual(sytuiDependency(dependencies, "1.2.3-rc.1"), [
    "sytui",
    "npm:@synthryn/sytui@1.2.3-rc.1",
  ]);
});

void test("a nightly publishes the app and the SDK only", () => {
  assert.deepEqual(publishOrder("app", "sdk", ["a", "b"], true), ["app", "sdk"]);
  assert.deepEqual(publishOrder("app", "sdk", ["a", "b"], false), ["app", "sdk", "a", "b"]);
});

void test("finds installed packages that would run a script at install", () => {
  const modules = mkdtempSync(join(tmpdir(), "sypi-install-scripts-"));
  const write = (path, text) => {
    mkdirSync(dirname(join(modules, path)), { recursive: true });
    writeFileSync(join(modules, path), text);
  };
  try {
    write("clean/package.json", JSON.stringify({ scripts: { test: "x" } }));
    // Not a package of its own: npm never runs it.
    write("clean/fixtures/package.json", JSON.stringify({ scripts: { install: "x" } }));
    write("a/node_modules/@s/deep/package.json", JSON.stringify({ scripts: { postinstall: "x" } }));
    write("@s/gyp/binding.gyp", "{}");
    assert.deepEqual(installScripts(modules).toSorted(), [
      "@s/gyp (binding.gyp)",
      "a/node_modules/@s/deep (postinstall)",
    ]);
  } finally {
    rmSync(modules, { recursive: true, force: true });
  }
});

void test("the SDK is not published with a script that runs on install", () => {
  assert.throws(
    () => sdkManifest({ name: "@synthryn/sypi-plugin-sdk", scripts: { postinstall: "node x.js" } }),
    /runs package scripts: postinstall/u,
  );
  assert.equal(sdkManifest({ scripts: { build: "tsc" } }).private, undefined);
});
