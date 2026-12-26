import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkLicences, NOTICES, writePluginNotices } from "../../../scripts/notices.mjs";

const YAML = "node_modules/.pnpm/yaml@2.9.0/node_modules/yaml";

function plugin(t, bundle, files = {}) {
  const directory = mkdtempSync(join(tmpdir(), "sypi-notices-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [path, text] of Object.entries({ "dist/main.js": bundle, ...files })) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  }
  return directory;
}

void test("a plugin carries the licence of each package its bundle inlines", (t) => {
  const directory = plugin(t, `// src/main.ts\n  // ${YAML}/dist/nodes/identity.js\nlet a;\n`, {
    [`${YAML}/package.json`]: '{"version":"2.9.0"}',
    [`${YAML}/LICENSE`]: "Copyright Eemeli Aro",
  });
  assert.throws(() => checkLicences(directory), /no LICENSE file/u);
  assert.deepEqual(writePluginNotices(directory), ["LICENSE", NOTICES]);
  assert.match(
    readFileSync(join(directory, NOTICES), "utf8"),
    /## yaml\n\nVersion 2\.9\.0\n\n```text\nCopyright Eemeli Aro\n```/u,
  );
  checkLicences(directory);
  rmSync(join(directory, NOTICES));
  assert.throws(() => checkLicences(directory), /lacks yaml/u);
});

void test("a bundled package without a licence file stops the pack", (t) => {
  const directory = plugin(t, `// ${YAML}/dist/index.js\n`, {
    [`${YAML}/package.json`]: '{"version":"2.9.0"}',
  });
  assert.throws(() => writePluginNotices(directory), /yaml is bundled but ships no licence file/u);
});

void test("a plugin that draws with the SDK's font carries the font licence", (t) => {
  const directory = plugin(t, "// ../../packages/plugin-sdk/src/draw/glyphs.ts\n");
  writePluginNotices(directory);
  assert.match(
    readFileSync(join(directory, NOTICES), "utf8"),
    /SIL OPEN FONT LICENSE Version 1\.1/u,
  );
  checkLicences(directory);
});

void test("a notice from an earlier build goes when nothing is inlined any more", (t) => {
  const directory = plugin(t, "// src/main.ts\n", { [NOTICES]: "## yaml\n" });
  assert.deepEqual(writePluginNotices(directory), ["LICENSE"]);
  assert.equal(readdirSync(directory).includes(NOTICES), false);
});

// Plugins install without a lockfile, so a range would let two builds of one commit differ.
void test("plugins name exact versions of what they build with", () => {
  const plugins = new URL("../../../plugins/", import.meta.url);
  const ranged = [];
  for (const entry of readdirSync(plugins, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const { dependencies, devDependencies, optionalDependencies } = JSON.parse(
      readFileSync(new URL(`${entry.name}/package.json`, plugins), "utf8"),
    );
    for (const [name, spec] of Object.entries({
      ...dependencies,
      ...devDependencies,
      ...optionalDependencies,
    }))
      if (!/^(?:\d+\.\d+\.\d+(?:-[\w.]+)?|file:.+)$/u.test(spec))
        ranged.push(`${entry.name}: ${name} ${spec}`);
  }
  assert.deepEqual(ranged, []);
});
