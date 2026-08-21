import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const TYPESCRIPT = join(ROOT, "node_modules/typescript/bin/tsc");

function collectTypeScriptFiles(directory: string): readonly string[] {
  const files: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "dist" || entry.name === "node_modules") continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        files.push(resolve(path));
      }
    }
  };
  visit(directory);
  return files.toSorted();
}

function packageSourceFiles(): readonly string[] {
  const packages = join(ROOT, "packages");
  return readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("sytui-"))
    .flatMap((entry) => collectTypeScriptFiles(join(packages, entry.name)));
}

function rootTestFiles(): readonly string[] {
  return readdirSync(join(ROOT, "test"))
    .filter((name) => /^sytui-.*\.test\.(?:ts|tsx)$/u.test(name))
    .map((name) => resolve(ROOT, "test", name));
}

function sytuiInventory(): readonly string[] {
  return [
    ...packageSourceFiles(),
    ...collectTypeScriptFiles(join(ROOT, "scripts/sytui")),
    ...collectTypeScriptFiles(join(ROOT, "benchmarks/sytui")),
    ...collectTypeScriptFiles(join(ROOT, "examples/sytui-third-party")),
    ...collectTypeScriptFiles(join(ROOT, "examples/sytui-second-consumer")),
    ...collectTypeScriptFiles(join(ROOT, "spec/sytui")),
    ...rootTestFiles(),
  ].toSorted();
}

function compilerFiles(config: string): ReadonlySet<string> {
  const output = execFileSync(
    process.execPath,
    [TYPESCRIPT, "-p", config, "--noEmit", "--listFilesOnly"],
    { cwd: ROOT, encoding: "utf8" },
  );
  return new Set(
    output
      .split(/\r?\n/u)
      .filter((path) => path.length > 0)
      .map((path) => resolve(ROOT, path)),
  );
}

describe("SyTUI typecheck topology", () => {
  it("keeps every SyTUI TypeScript surface in the nested project", () => {
    const inventory = sytuiInventory();
    const nestedFiles = compilerFiles("tsconfig.sytui.json");
    const missing = inventory.filter((path) => !nestedFiles.has(path));

    expect(inventory.length, "the SyTUI TypeScript inventory must not be empty").toBeGreaterThan(0);
    expect(missing.map((path) => relative(ROOT, path))).toEqual([]);
  });

  it("keeps SyTUI TypeScript surfaces out of the SyPi root project", () => {
    const rootConfig = readFileSync(join(ROOT, "tsconfig.json"), "utf8");
    expect(rootConfig).toContain('"scripts/sytui/**"');

    const rootFiles = compilerFiles("tsconfig.json");
    const leaked = sytuiInventory().filter((path) => rootFiles.has(path));
    expect(leaked.map((path) => relative(ROOT, path))).toEqual([]);
  });
});
