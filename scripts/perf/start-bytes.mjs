// JavaScript the client reads before its first frame: everything statically imported by the built
// `main.js`, the client and the late features, which `client.ts` imports before it mounts. A module
// that moves back onto that path shows here, whatever the machine's load.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Static `import`/`export … from` of a built chunk; `import(` has no space before its paren. */
const STATIC = /^(?:import|export)\b(?:[^;"']*?\bfrom)?\s*["'](\.[^"']+)["']/gmu;

export function startModules(directory) {
  const chunks = join(directory, "chunks");
  const one = (name) => {
    const found = readdirSync(chunks).find((file) =>
      new RegExp(`^${name}-[\\w-]{8}\\.js$`, "u").test(file),
    );
    if (found === undefined) throw new Error(`no ${name} chunk in ${chunks}; build first`);
    return join(chunks, found);
  };
  const seen = new Set();
  const queue = [join(directory, "main.js"), one("client"), one("late-features")];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, spec] of readFileSync(file, "utf8").matchAll(STATIC))
      queue.push(resolve(dirname(file), spec));
  }
  return [...seen];
}

export const startBytes = (directory) =>
  startModules(directory).reduce((total, file) => total + statSync(file).size, 0);

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = resolve(process.argv[2] ?? "dist/apps/sypi/src");
  const files = startModules(directory)
    .map((file) => [statSync(file).size, file.slice(directory.length + 1)])
    .toSorted((a, b) => b[0] - a[0]);
  for (const [size, file] of files.slice(0, 15)) console.log(size, file);
  console.log(`${files.length} files, ${startBytes(directory)} bytes before the first frame`);
}
