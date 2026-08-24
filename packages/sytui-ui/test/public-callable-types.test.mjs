import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { resolve } from "node:path";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const TYPESCRIPT_CLI = resolve(REPOSITORY_ROOT, "node_modules/typescript/bin/tsc");
const FIXTURE = resolve(import.meta.dirname, "fixtures/public-callable-types.ts");

test("compiled public component callables reject unknown props", () => {
  const result = spawnSync(
    process.execPath,
    [
      TYPESCRIPT_CLI,
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "Bundler",
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--isolatedModules",
      FIXTURE,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );

  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});
