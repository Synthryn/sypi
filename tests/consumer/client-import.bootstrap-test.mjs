import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DIST = join(ROOT, "dist");

void test("interactive client import does not load headless startup or history migration", () => {
  // The client starts itself on import, so a refused command line is the smallest complete load of
  // its static import graph: it must end in the usage error, not in a forbidden module.
  const refused = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
    import { registerHooks } from "node:module";
    import { pathToFileURL } from "node:url";
    const forbidden = [
      "/packages/runtime/src/main.js",
      "/packages/runtime/src/service/application.js",
      "/packages/runtime/src/plugins/runtime.js",
      "/packages/runtime/src/migration/history/cli.js",
    ];
    registerHooks({
      load(url, context, next) {
        if (forbidden.some((suffix) => url.endsWith(suffix)))
          throw new Error("interactive import loaded headless-only module: " + url);
        return next(url, context);
      },
    });
    const entry = process.argv[1];
    process.argv.splice(1, 1, entry, "--refused-option");
    await import(pathToFileURL(entry).href);
  `,
      join(DIST, "apps/sypi/src/main.js"),
    ],
    { cwd: ROOT, timeout: 60_000, encoding: "utf8" },
  );
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /unknown flag "--refused-option"/u);
  assert.doesNotMatch(refused.stderr, /headless-only module/u);
});
