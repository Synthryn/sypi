import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const publicSourceRoots = [
  join(repositoryRoot, "packages/sytui/src"),
  join(repositoryRoot, "packages/sytui-ui/src"),
];

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    else if (/\.(?:ts|tsx)$/u.test(entry.name)) files.push(path);
  }
  return files;
}

test("public runtime sources do not import the deferred primitives prototype", async () => {
  const files = (await Promise.all(publicSourceRoots.map((root) => sourceFiles(root)))).flat();
  for (const path of files) {
    const source = await readFile(path, "utf8");
    assert.doesNotMatch(source, /@sytui\/primitives/u, path);
  }
});
