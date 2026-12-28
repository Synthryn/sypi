import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rolldown } from "rolldown";
import { settingTexts } from "../../../scripts/setting-texts.mjs";

const CACHE = fileURLToPath(new URL("../../../.cache", import.meta.url));
const DEFINITIONS = fileURLToPath(
  new URL("../../../apps/sypi/src/config/definitions.ts", import.meta.url),
);

const build = async (directory, plugins) => {
  const bundle = await rolldown({
    input: DEFINITIONS,
    platform: "node",
    external: [/^[^./]/u],
    plugins,
    logLevel: "silent",
  });
  await bundle.write({ dir: directory, format: "esm" });
  await bundle.close();
  const file = join(directory, "definitions.js");
  const { SETTINGS } = await import(pathToFileURL(file));
  return { code: await readFile(file, "utf8"), definitions: SETTINGS.definitions };
};

/** What a user reads of a setting, and what a refused value says. */
const seen = (list) =>
  list.map((d) => [
    d.id,
    d.default,
    d.description,
    d.ui.label,
    d.scopes,
    d.sensitive,
    d.parse(Symbol()),
  ]);

void test("the built settings keep their wording out of the JavaScript", async () => {
  // Under the repository, so the built file finds the installed packages.
  await mkdir(CACHE, { recursive: true });
  const directory = await mkdtemp(join(CACHE, "setting-texts-"));
  try {
    const plain = await build(join(directory, "plain"), []);
    const split = await build(join(directory, "split"), [settingTexts(plain.definitions)]);
    assert.ok((await readdir(join(directory, "split"))).includes("setting-texts.json"));
    // Everything a user reads is unchanged.
    assert.deepEqual(seen(split.definitions), seen(plain.definitions));
    // Wording from a helper the plugin cannot see into shows here.
    const inline = plain.definitions.filter(
      (d) =>
        d.description.length >= 30 &&
        split.code.includes(JSON.stringify(d.description).slice(1, -1)),
    );
    // Wording from a new helper the plugin cannot see into shows here.
    assert.deepEqual(
      inline.map((d) => d.id),
      [],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
