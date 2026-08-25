import type * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildExtensionSummaries } from "../src/core/extensions/extension-summary.ts";
import type { Extension } from "../src/core/extensions/types.ts";
import {
  PackageResourceResolver,
  type PathMetadata,
} from "../src/core/package-resource-resolver.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../src/core/source-info.ts";

const readFileSync = vi.hoisted(() => vi.fn<typeof fs.readFileSync>());
const realFs = vi.hoisted(() => ({
  readFileSync: undefined as typeof fs.readFileSync | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  realFs.readFileSync = actual.readFileSync;
  return { ...actual, readFileSync };
});

const roots: string[] = [];

beforeEach(() => {
  readFileSync.mockReset();
  readFileSync.mockImplementation((...args) => {
    if (!realFs.readFileSync) throw new Error("node:fs readFileSync mock not wired");
    return realFs.readFileSync(...args);
  });
});

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function readCount(path: string): number {
  return readFileSync.mock.calls.filter(([candidate]) => candidate === path).length;
}

function loadedExtension(resolvedPath: string): Extension {
  return {
    path: resolvedPath,
    resolvedPath,
    sourceInfo: createSyntheticSourceInfo(resolvedPath, { source: "local" }),
    handlers: new Map(),
    tools: new Map(),
    messageRenderers: new Map(),
    commands: new Map(),
    settingsRoutes: new Map(),
    flags: new Map(),
    shortcuts: new Map(),
  };
}

describe("loading operation counts", () => {
  it("parses a filtered package manifest once for all resource types", () => {
    const packageRoot = mkdtempSync(join(tmpdir(), "sypi-resource-loading-"));
    roots.push(packageRoot);
    const packageJsonPath = join(packageRoot, "package.json");
    const extensionPath = join(packageRoot, "extension.ts");
    const skillPath = join(packageRoot, "skill", "SKILL.md");
    const promptPath = join(packageRoot, "prompt.md");
    const themePath = join(packageRoot, "theme.json");
    mkdirSync(join(packageRoot, "skill"));
    writeFileSync(extensionPath, "export default function extension() {}");
    writeFileSync(skillPath, "---\ndescription: test\n---\n");
    writeFileSync(promptPath, "prompt");
    writeFileSync(themePath, "{}");
    writeFileSync(
      packageJsonPath,
      JSON.stringify({
        name: "resource-loading-test",
        sypi: {
          extensionApi: "0.1",
          extensions: ["extension.ts"],
          skills: ["skill/SKILL.md"],
          prompts: ["prompt.md"],
          themes: ["theme.json"],
        },
      }),
    );

    const resolver = new PackageResourceResolver(
      packageRoot,
      packageRoot,
      SettingsManager.inMemory({}, { projectTrusted: false }),
      () => {},
    );
    const accumulator = resolver.createAccumulator();
    const metadata: PathMetadata = {
      source: packageRoot,
      scope: "temporary",
      origin: "package",
    };

    resolver.collectPackageResources(
      packageRoot,
      accumulator,
      {
        extensions: ["**"],
        skills: ["**"],
        prompts: ["**"],
        themes: ["**"],
      },
      metadata,
    );

    expect(readCount(packageJsonPath)).toBe(1);
    expect([...accumulator.extensions.keys()]).toEqual([extensionPath]);
    expect([...accumulator.skills.keys()]).toEqual([skillPath]);
    expect([...accumulator.prompts.keys()]).toEqual([promptPath]);
    expect([...accumulator.themes.keys()]).toEqual([themePath]);
  });

  it("reads shared extension package directories once per summary build", () => {
    const packageRoot = mkdtempSync(join(tmpdir(), "sypi-summary-loading-"));
    roots.push(packageRoot);
    const nestedDir = join(packageRoot, "tasks");
    const packageJsonPath = join(packageRoot, "package.json");
    const nestedPackageJsonPath = join(nestedDir, "package.json");
    const firstPath = join(nestedDir, "first.js");
    const secondPath = join(nestedDir, "second.js");
    mkdirSync(nestedDir);
    writeFileSync(firstPath, "export default function first() {}");
    writeFileSync(secondPath, "export default function second() {}");
    writeFileSync(
      packageJsonPath,
      JSON.stringify({ name: "shared-package", description: "shared description" }),
    );

    const summaries = buildExtensionSummaries([
      loadedExtension(firstPath),
      loadedExtension(secondPath),
    ]);

    expect(summaries.map(({ name, description }) => ({ name, description }))).toEqual([
      { name: "shared-package", description: "shared description" },
      { name: "shared-package", description: "shared description" },
    ]);
    expect(readCount(nestedPackageJsonPath)).toBe(1);
    expect(readCount(packageJsonPath)).toBe(1);
  });
});
