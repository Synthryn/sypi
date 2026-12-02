import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "scenarios");

/** Every scenario in tests/e2e/core/scenarios/*.mjs (each file's default export is an array), validated. */
export async function loadScenarios() {
  const all = [];
  for (const file of readdirSync(DIR)
    .filter((name) => name.endsWith(".mjs"))
    .toSorted()) {
    const list = (await import(pathToFileURL(join(DIR, file)).href)).default;
    for (const scenario of list) all.push(scenario);
  }
  const seen = new Set();
  for (const s of all) {
    if (!s.id?.startsWith(`${s.area}.`) || typeof s.run !== "function" || !s.title)
      throw new Error(`scenario ${s.id}: needs id "<area>.<name>", area, title, run`);
    if (seen.has(s.id)) throw new Error(`duplicate scenario id ${s.id}`);
    seen.add(s.id);
  }
  return all;
}
