// What the entry asks of the Node it runs on. It loads on any Node, so the namespace import matters:
// a named import of something an older Node lacks fails before the version is checked.
import { readdirSync, rmSync, mkdirSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, join } from "node:path";

/** `engines.node` of package.json: each supported major with its oldest supported release. */
const SUPPORTED: readonly (readonly [number, number, number])[] = [
  [22, 22, 3],
  [24, 15, 0],
  [26, 0, 0],
];

/** The line to print on a Node that SyPi cannot run on, or `undefined` on one it can. */
export function unsupportedNode(version: string): string | undefined {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) => parseInt(part, 10));
  const fits = SUPPORTED.some(
    ([m, n, p]) => major === m && (minor > n || (minor === n && patch >= p)),
  );
  if (fits) return undefined;
  const range = SUPPORTED.map((release) => `${release.join(".")} or newer ${release[0]}.x`);
  return `sypi: Node ${version} is not supported. Use Node ${range.join(", ")}.\n`;
}

export function startCompileCache(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 }); // a first run creates the home: keep it private
  nodeModule.enableCompileCache(directory);
}

/** The variables a Node child needs to share this process's compile cache. */
export function compileCacheEnvironment(): Readonly<Record<string, string>> {
  // Node reports its own version's folder inside the one it was given; a child makes that again.
  const own = nodeModule.getCompileCacheDir();
  return own === undefined ? {} : { NODE_COMPILE_CACHE: dirname(own) };
}

/** Writes what has been compiled so far, for windows opened alongside, and drops other Nodes' folders. */
export function settleCompileCache(directory: string): void {
  try {
    nodeModule.flushCompileCache();
    for (const name of readdirSync(directory))
      if (/^v\d/.test(name) && !name.startsWith(`${process.version}-`))
        rmSync(join(directory, name), { recursive: true, force: true });
  } catch {
    // Only the speed-up is at stake.
  }
}
