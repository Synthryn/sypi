import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, describe, expect, it } from "vitest";

interface PackReport {
  readonly files: readonly { readonly path: string }[];
}

interface ExtensionManifest {
  readonly files?: unknown;
  readonly main?: unknown;
  readonly peerDependencies?: unknown;
  readonly sypi?: { readonly extensions?: unknown };
}

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const PACKAGE_RUNTIME_MODULES = ["config", "index"] as const;
const PACKED_FILES = [
  "LICENSE",
  "README.md",
  "THIRD-PARTY-NOTICES",
  "package.json",
  ...PACKAGE_RUNTIME_MODULES.flatMap((module) => [`${module}.ts`, `${module}.js`]),
].toSorted();
// npm adds LICENSE to the tarball unconditionally, but the manifest's `files`
// list only names the files it must not miss; the notice file is that entry.
const MANIFEST_FILES = PACKED_FILES.filter((file) => file !== "package.json" && file !== "LICENSE");
const ENTRYPOINT_IMPORTS = ["@synthryn/sypi-coding-agent/extension-api"] as const;
const IMPORT_SPECIFIER = /\bfrom\s*["']([^"']+)["']/gu;
const temporaryRoots: string[] = [];

function manifestAt(path: URL): ExtensionManifest {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("checkpoint: invalid package manifest");
  }
  return parsed as ExtensionManifest;
}

function packedRuntimeFiles(): readonly string[] {
  const cache = mkdtempSync(join(tmpdir(), "sypi-checkpoint-pack-"));
  try {
    const output = execFileSync(
      "npm",
      ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline", "--cache", cache],
      { cwd: PACKAGE_DIR, encoding: "utf8" },
    );
    const parsed: unknown = JSON.parse(output);
    if (!Array.isArray(parsed) || parsed.length !== 1)
      throw new Error("checkpoint: invalid pack report");
    const report = parsed[0];
    if (report === null || typeof report !== "object" || !("files" in report)) {
      throw new Error("checkpoint: missing pack files");
    }
    const files = (report as PackReport).files;
    if (!Array.isArray(files) || files.some((file) => typeof file.path !== "string")) {
      throw new Error("checkpoint: invalid packed files");
    }
    return files
      .map((file) => file.path)
      .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

function linkDependency(root: string, name: string): void {
  const target = join(ROOT, "node_modules", ...name.split("/"));
  const destination = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

function stubApi(): { api: ExtensionAPI; commands: string[]; tools: string[] } {
  const commands: string[] = [];
  const tools: string[] = [];
  const api = {
    registerCommand: (name: string): void => {
      commands.push(name);
    },
    registerTool: (definition: { name: string }): void => {
      tools.push(definition.name);
    },
    appendEntry: (): void => undefined,
    exec: (): undefined => undefined,
    getActiveTools: (): [] => [],
    sendMessage: (): void => undefined,
  } as unknown as ExtensionAPI;
  return { api, commands, tools };
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-checkpoint package artifact", () => {
  it("packs source plus adjacent compiled outputs without a root absorption shim", () => {
    expect(packedRuntimeFiles()).toEqual(PACKED_FILES);
  });

  it("ships a self-contained optional entrypoint rather than a root compatibility path", () => {
    const packageManifest = manifestAt(new URL("package.json", import.meta.url));
    const rootManifest = manifestAt(
      new URL(
        "../../../../packages/coding-agent/dist/bundled-extensions/package.json",
        import.meta.url,
      ),
    );

    expect(packageManifest.files).toEqual(MANIFEST_FILES);
    expect(packageManifest.main).toBe("./index.js");
    expect(packageManifest.sypi?.extensions).toEqual(["index.js"]);
    expect(rootManifest.sypi?.extensions).not.toContain("sypi-checkpoint/index.ts");
    expect(existsSync(new URL("../../../../core/checkpoint.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../../../../core/review.ts", import.meta.url))).toBe(false);

    for (const module of PACKAGE_RUNTIME_MODULES) {
      const imports = [
        ...readFileSync(new URL(`${module}.ts`, import.meta.url), "utf8").matchAll(
          IMPORT_SPECIFIER,
        ),
      ].map((match) => match[1]);
      expect(
        imports.some((specifier) => specifier?.startsWith("../") === true),
        module,
      ).toBe(false);
    }
  });

  it("keeps the packed review entrypoint on declared public package seams", () => {
    const packageManifest = manifestAt(new URL("package.json", import.meta.url));
    const entrypoint = readFileSync(new URL("index.js", import.meta.url), "utf8");
    const imports = [...entrypoint.matchAll(IMPORT_SPECIFIER)].map((match) => match[1]);

    expect(imports).toContain("@synthryn/sypi-coding-agent/extension-api");
    expect(imports.filter((specifier) => specifier?.startsWith("@synthryn/") === true)).toEqual(
      ENTRYPOINT_IMPORTS,
    );
    expect(imports.some((specifier) => specifier?.startsWith("../") === true)).toBe(false);
    expect(packageManifest.peerDependencies).toMatchObject({
      "@synthryn/sypi-coding-agent": "0.4.0",
      "@synthryn/sypi-tui": "0.4.0",
      typebox: "^1",
    });
  });

  it("loads the compiled entry from a copied package", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-checkpoint-copy-"));
    temporaryRoots.push(root);
    const copy = join(root, "checkpoint");
    cpSync(PACKAGE_DIR, copy, {
      recursive: true,
      filter: (source) => !source.endsWith("test.ts") && !source.endsWith("package.test.ts"),
    });
    for (const dependency of ["@synthryn/sypi-coding-agent", "@synthryn/sypi-tui", "typebox"])
      linkDependency(root, dependency);
    const loaded = await import(`${pathToFileURL(join(copy, "index.js")).href}?copy=${Date.now()}`);
    const { api, commands, tools } = stubApi();
    (loaded.default as (host: ExtensionAPI) => void)(api);
    expect(commands).toEqual(expect.arrayContaining(["review", "undo"]));
    expect(tools).toContain("checkpoint");
  });
});
