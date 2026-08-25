import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const temporaryRoots: string[] = [];

function linkDependency(root: string, name: string): void {
  const target = join(ROOT, "node_modules", ...name.split("/"));
  const destination = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-doctor package", () => {
  it("ships one runtime file per src module, with no repository-private imports", () => {
    const runtimeFiles = readdirSync(join(PACKAGE_DIR, "runtime"))
      .filter((path) => path.endsWith(".js"))
      .map((path) => `runtime/${path}`)
      .toSorted();
    expect(runtimeFiles).toEqual(
      readdirSync(join(PACKAGE_DIR, "src"))
        .filter((path) => path.endsWith(".ts"))
        .map((path) => `runtime/${path.replace(/\.ts$/u, ".js")}`)
        .toSorted(),
    );
    for (const path of runtimeFiles) {
      expect(readFileSync(join(PACKAGE_DIR, path), "utf8")).not.toMatch(/(?:\.\.\/)+core\//u);
    }
  });

  it("loads from a copied package without repository-private imports", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-doctor-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "doctor");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of ["@synthryn/sypi-coding-agent", "@synthryn/sypi-tui", "typebox"])
      linkDependency(root, dependency);
    const loaded = await import(
      `${pathToFileURL(join(copy, "runtime", "index.js")).href}?copy=${Date.now()}`
    );
    let commands = 0;
    const api = {
      registerCommand: (): void => {
        commands += 1;
      },
    } as unknown as ExtensionAPI;
    (loaded.default as (host: ExtensionAPI) => void)(api);
    expect(commands).toBe(1);
  });
});
