import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  settleCompileCache,
  unsupportedNode,
} from "../../../../apps/sypi/src/config/node-runtime.ts";

/** The suite runs from another folder than a single file does. */
const client = new URL("../../../../apps/sypi/", import.meta.url);
const made: string[] = [];
const folder = () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "sypi-node-")));
  made.push(path);
  return path;
};
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

it("refuses a Node outside the range the package declares", () => {
  expect(unsupportedNode("20.19.0")).toMatch(/^sypi: Node 20\.19\.0 is not supported\. Use .*\n$/);
  const { engines } = JSON.parse(readFileSync(new URL("package.json", client), "utf8")) as {
    engines: { node: string };
  };
  const oldest = [...engines.node.matchAll(/>=(\d+)\.(\d+)\.(\d+)/g)].map(
    ([, major, minor, patch]) => ({ major, minor, patch: Number(patch) }),
  );
  const at = (patch: (given: number) => number) =>
    oldest.map((r) => unsupportedNode(`${r.major}.${r.minor}.${patch(r.patch)}`) === undefined);
  expect(oldest).toHaveLength(3);
  expect(at((patch) => patch)).toEqual([true, true, true]);
  expect(at((patch) => patch - 1)).toEqual([false, false, false]);
  expect(unsupportedNode("23.1.0")).toBeDefined();
});

it("gives a child the folder this process was given, not the version folder inside it", () => {
  const cache = folder();
  const source = new URL("src/config/node-runtime.ts", client).href;
  const script = `const m = await import(${JSON.stringify(source)});
m.startCompileCache(${JSON.stringify(cache)});
console.log(m.compileCacheEnvironment().NODE_COMPILE_CACHE);`;
  const env = { ...process.env };
  delete env["NODE_COMPILE_CACHE"];
  delete env["NODE_DISABLE_COMPILE_CACHE"];
  const said = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env });
  expect(said.toString().trim()).toBe(cache);
});

it("drops the folders of other Node versions and keeps the rest", () => {
  const cache = folder();
  for (const name of ["v1.0.0-arm64-x-501", `${process.version}-arm64-y-501`, "note"])
    mkdirSync(join(cache, name));
  settleCompileCache(cache);
  expect(readdirSync(cache).toSorted()).toEqual(["note", `${process.version}-arm64-y-501`]);
});
