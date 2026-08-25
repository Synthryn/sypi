import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DefaultPackageManager,
  bundledCorePackageSource,
  defaultCorePackages,
  resolveBundledCoreDir,
  resolveBundledCorePackageSources,
  type MaterializationDecision,
  type MaterializationHandler,
  type MaterializationRequest,
  type MaterializationRequirements,
  type ProgressEvent,
  type ResolvedResource,
} from "../src/core/package-manager.ts";
import type * as ConfigModule from "../src/config.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import type { GitSource } from "../src/utils/git.ts";

// The bundled-kit materializer only runs inside a compiled binary, so the
// config flag that gates it is pinned on for this suite; the deployment
// override still takes precedence where it is set.
vi.mock("../src/config.ts", async () => {
  const actual = await vi.importActual<typeof ConfigModule>("../src/config.ts");
  return { ...actual, isBunBinary: true };
});

function acceptMaterialization(
  request: MaterializationRequest,
  requirements: MaterializationRequirements = { kind: "unknown" },
): MaterializationDecision {
  return {
    action: "install",
    evidence: {
      request,
      requirements,
      acceptance: { type: "accepted", request, requirements },
    },
  };
}

function normalizeForMatch(value: string): string {
  return value.replace(/\\/g, "/");
}

function pathEndsWith(actualPath: string, suffix: string): boolean {
  return normalizeForMatch(actualPath).endsWith(normalizeForMatch(suffix));
}

function toArrayBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

class MockSpawnedProcess extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();

  kill(): boolean {
    this.emit("close", null, "SIGTERM");
    return true;
  }
}

interface PackageManagerInternals {
  runCommand(command: string, args: string[], options?: { cwd?: string }): Promise<void>;
  runCommandCapture(
    command: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> },
  ): Promise<string>;
  getLocalGitUpdateTarget(
    installedPath: string,
  ): Promise<{ ref: string; head: string; fetchArgs: string[] }>;
  updateGit(
    source: {
      type: "git";
      repo: string;
      host: string;
      path: string;
      pinned: boolean;
      ref?: string;
    },
    scope: "user" | "project" | "temporary",
  ): Promise<void>;
  parseSource(
    source: string,
  ):
    | { type: "npm"; spec: string; name: string; pinned: boolean }
    | { type: "git"; repo: string; host: string; path: string; pinned: boolean; ref?: string }
    | { type: "local"; path: string };
  getNpmInstallPath(
    source: { type: "npm"; spec: string; name: string; pinned: boolean },
    scope: "user" | "project" | "temporary",
  ): string;
  getGitInstallPath(
    source: {
      type: "git";
      repo: string;
      host: string;
      path: string;
      pinned: boolean;
      ref?: string;
    },
    scope: "user" | "project" | "temporary",
  ): string;
  installParsedSource(
    source: ReturnType<PackageManagerInternals["parseSource"]>,
    scope: "user" | "project" | "temporary",
  ): Promise<void>;
  installGit(source: GitSource, scope: "user" | "project" | "temporary"): Promise<void>;
  getPackageIdentity(source: string, scope?: "user" | "project"): string;
  getLatestNpmVersion(packageSpec: string, range?: string): Promise<string>;
  gitHasAvailableUpdate(installedPath: string): Promise<boolean>;
  refreshTemporaryGitSource(
    source: {
      type: "git";
      repo: string;
      host: string;
      path: string;
      pinned: boolean;
      ref?: string;
    },
    sourceStr: string,
    onMaterialization: MaterializationHandler,
  ): Promise<void>;
}

// Helper to check if a resource is enabled
const isEnabled = (
  r: ResolvedResource,
  pathMatch: string,
  matchFn: "endsWith" | "includes" = "endsWith",
) => {
  const normalizedPath = normalizeForMatch(r.path);
  const normalizedMatch = normalizeForMatch(pathMatch);
  return matchFn === "endsWith"
    ? normalizedPath.endsWith(normalizedMatch) && r.enabled
    : normalizedPath.includes(normalizedMatch) && r.enabled;
};

const isDisabled = (
  r: ResolvedResource,
  pathMatch: string,
  matchFn: "endsWith" | "includes" = "endsWith",
) => {
  const normalizedPath = normalizeForMatch(r.path);
  const normalizedMatch = normalizeForMatch(pathMatch);
  return matchFn === "endsWith"
    ? normalizedPath.endsWith(normalizedMatch) && !r.enabled
    : normalizedPath.includes(normalizedMatch) && !r.enabled;
};

const stageGitInstall = (internals: PackageManagerInternals) =>
  vi.spyOn(internals, "installGit").mockImplementation(async (source: GitSource) => {
    const target = internals.getGitInstallPath(source, "user");
    mkdirSync(target, { recursive: true });
    writeFileSync(
      join(target, "package.json"),
      JSON.stringify({
        name: "missing-pkg",
        version: "1.0.0",
        sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
      }),
    );
    writeFileSync(join(target, "index.ts"), "export default function() {}");
  });

interface SpawnedCommand {
  command: string;
  args: string[];
}

/** The package-manager invocation among recorded commands, if one ran. */
function dependencyInstall(calls: SpawnedCommand[]): SpawnedCommand | undefined {
  return calls.find((call) => call.command !== "git" && call.args.includes("install"));
}

/**
 * Write a trusted project override catalog (`<cwd>/.sypi/ext/index.json`) so
 * install-time integrity lookups and the bundled-core set resolve determinis-
 * tically from the entries given, never from a developer's real state copy.
 */
function writeProjectCatalog(cwd: string, extensions: unknown[]): void {
  const dir = join(cwd, ".sypi", "ext");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.json"), JSON.stringify({ version: 2, extensions }));
}

// A real gzip envelope, because verification hashes both layers: the
// lockfile hash (over the compressed bytes) addresses the tarball in npm's
// cache, the catalog pin covers the decompressed tar stream.
const TAR_BYTES = Buffer.from("verify-me tar stream");
const TGZ_BYTES = gzipSync(TAR_BYTES);
const LOCKFILE_INTEGRITY = `sha512-${createHash("sha512").update(TGZ_BYTES).digest("base64")}`;
const TAR_INTEGRITY = `sha512-${createHash("sha512").update(TAR_BYTES).digest("base64")}`;
const TAMPERED_TAR_BYTES = Buffer.from("tampered tar stream");
const TAMPERED_TGZ_BYTES = gzipSync(TAMPERED_TAR_BYTES);
const TAMPERED_LOCKFILE_INTEGRITY = `sha512-${createHash("sha512")
  .update(TAMPERED_TGZ_BYTES)
  .digest("base64")}`;

/** Place tarball bytes at an integrity's address in a fake npm cache. */
function stageCachedTarball(cacheDir: string, integrity: string, bytes: Buffer): void {
  const hex = Buffer.from(integrity.slice("sha512-".length), "base64").toString("hex");
  const path = join(
    cacheDir,
    "_cacache",
    "content-v2",
    "sha512",
    hex.slice(0, 2),
    hex.slice(2, 4),
    hex.slice(4),
  );
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

const verifyMeEntry = (overrides: Record<string, unknown> = {}) => ({
  name: "verify-me",
  extension: "sypi-verify",
  summary: "an integrity-pinned npm entry",
  extensionApi: ">=0.3 <0.4",
  author: "unknown",
  source: {
    kind: "remote",
    spec: "npm:verify-me@1.0.0",
    integrity: TAR_INTEGRITY,
  },
  requirements: [{ kind: "system-tool", name: "npm" }],
  ...overrides,
});

describe("DefaultPackageManager", () => {
  let tempDir: string;
  let agentDir: string;
  let settingsManager: SettingsManager;
  let packageManager: DefaultPackageManager;
  let previousOfflineEnv: string | undefined;
  let previousAgentDirEnv: string | undefined;

  beforeEach(() => {
    previousOfflineEnv = process.env.SYPI_OFFLINE;
    delete process.env.SYPI_OFFLINE;
    previousAgentDirEnv = process.env.SYPI_CODING_AGENT_DIR;
    tempDir = join(tmpdir(), `pm-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    agentDir = join(tempDir, "agent");
    mkdirSync(agentDir, { recursive: true });
    // Catalog reads resolve the global state layer under the temp agent dir,
    // so install-time integrity lookups never touch real user state.
    process.env.SYPI_CODING_AGENT_DIR = agentDir;

    settingsManager = SettingsManager.inMemory();
    packageManager = new DefaultPackageManager({
      cwd: tempDir,
      agentDir,
      settingsManager,
    });
  });

  afterEach(() => {
    if (previousOfflineEnv === undefined) {
      delete process.env.SYPI_OFFLINE;
    } else {
      process.env.SYPI_OFFLINE = previousOfflineEnv;
    }
    if (previousAgentDirEnv === undefined) {
      delete process.env.SYPI_CODING_AGENT_DIR;
    } else {
      process.env.SYPI_CODING_AGENT_DIR = previousAgentDirEnv;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("resolve", () => {
    it("should return no package-sourced paths when no sources configured", async () => {
      const result = await packageManager.resolve();
      expect(result.extensions).toEqual([]);
      expect(result.providerAuth).toEqual([]);
      expect(result.prompts).toEqual([]);
      expect(result.themes).toEqual([]);
      expect(
        result.skills.every(
          (r) => r.metadata.source === "auto" && r.metadata.origin === "top-level",
        ),
      ).toBe(true);
    });

    it("should compare an indexed range after materialization", async () => {
      const source = "npm:indexed-extension@1.0.0";
      const indexedRange = ">=0.2 <0.3";
      settingsManager.setPackages([{ source, extensionApi: indexedRange }]);
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const parsed = managerWithInternals.parseSource(source);
      if (parsed.type !== "npm") throw new Error("Expected npm source");
      const installedPath = managerWithInternals.getNpmInstallPath(parsed, "user");
      vi.spyOn(managerWithInternals, "installParsedSource").mockImplementation(async () => {
        mkdirSync(installedPath, { recursive: true });
        writeFileSync(
          join(installedPath, "package.json"),
          JSON.stringify({
            name: "indexed-extension",
            version: "1.0.0",
            sypi: { extensionApi: "0.1", extensions: ["index.ts"] },
          }),
        );
        writeFileSync(join(installedPath, "index.ts"), "export default function() {}");
      });

      await expect(
        packageManager.resolve(async (request: MaterializationRequest) =>
          acceptMaterialization(request),
        ),
      ).rejects.toThrow(
        `${source} declares extension api 0.1 but the persisted index says ${indexedRange}`,
      );
    });

    it("should compare the persisted index range on every later load", async () => {
      const packageRoot = join(agentDir, "indexed-extension");
      const packageJsonPath = join(packageRoot, "package.json");
      const indexedRange = ">=0.2 <0.3";
      mkdirSync(packageRoot, { recursive: true });
      writeFileSync(join(packageRoot, "index.ts"), "export default function() {}");
      writeFileSync(
        packageJsonPath,
        JSON.stringify({
          name: "indexed-extension",
          sypi: { extensionApi: indexedRange, extensions: ["index.ts"] },
        }),
      );
      settingsManager.setPackages([{ source: "indexed-extension", extensionApi: indexedRange }]);

      const first = await packageManager.resolve();
      expect(
        first.extensions.some((resource) => resource.path === join(packageRoot, "index.ts")),
      ).toBe(true);

      writeFileSync(
        packageJsonPath,
        JSON.stringify({
          name: "indexed-extension",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
        }),
      );
      await expect(packageManager.resolve()).rejects.toThrow(
        `indexed-extension declares extension api >=0.3 <0.4 but the persisted index says ${indexedRange}`,
      );
    });

    it("should ignore an indexed local directory after its manifest is removed", async () => {
      const packageRoot = join(agentDir, "indexed-extension");
      mkdirSync(packageRoot, { recursive: true });
      settingsManager.setPackages([{ source: "indexed-extension", extensionApi: ">=0.2 <0.3" }]);

      const result = await packageManager.resolve();

      expect(result.extensions).toEqual([]);
    });

    it("should compare an indexed local file with its containing manifest", async () => {
      const packageRoot = join(agentDir, "indexed-extension");
      const extensionPath = join(packageRoot, "index.ts");
      mkdirSync(packageRoot, { recursive: true });
      writeFileSync(extensionPath, "export default function() {}");
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({
          name: "indexed-extension",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
        }),
      );
      settingsManager.setPackages([{ source: extensionPath, extensionApi: ">=0.2 <0.3" }]);

      await expect(packageManager.resolve()).rejects.toThrow(
        `${extensionPath} declares extension api >=0.3 <0.4 but the persisted index says >=0.2 <0.3`,
      );
    });

    it("should fail closed on malformed persisted index metadata", async () => {
      const packageRoot = join(agentDir, "indexed-extension");
      mkdirSync(packageRoot, { recursive: true });
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({
          name: "indexed-extension",
          sypi: { extensionApi: "0.1", extensions: ["index.ts"] },
        }),
      );
      settingsManager.setPackages([{ source: "indexed-extension", extensionApi: "anything" }]);

      await expect(packageManager.resolve()).rejects.toThrow(
        "indexed-extension has an invalid persisted index extension api",
      );
    });

    it("should resolve skill paths from settings", async () => {
      const skillDir = join(agentDir, "skills", "my-skill");
      mkdirSync(skillDir, { recursive: true });
      const skillFile = join(skillDir, "SKILL.md");
      writeFileSync(
        skillFile,
        `---
name: test-skill
description: A test skill
---
Content`,
      );

      settingsManager.setSkillPaths(["skills"]);

      const result = await packageManager.resolve();
      // Skills with SKILL.md are returned as file paths
      expect(result.skills.some((r) => r.path === skillFile && r.enabled)).toBe(true);
    });

    it("should auto-discover root markdown skills from .sypi skill dirs", async () => {
      const skillFile = join(agentDir, "skills", "single-file.md");
      mkdirSync(join(agentDir, "skills"), { recursive: true });
      writeFileSync(
        skillFile,
        `---
name: single-file
description: A root markdown skill
---
Content`,
      );

      const result = await packageManager.resolve();
      expect(result.skills.some((r) => r.path === skillFile && r.enabled)).toBe(true);
    });

    it("should auto-discover user prompts with overrides", async () => {
      const promptsDir = join(agentDir, "prompts");
      mkdirSync(promptsDir, { recursive: true });
      const promptPath = join(promptsDir, "auto.md");
      writeFileSync(promptPath, "Auto prompt");

      settingsManager.setPromptTemplatePaths(["!prompts/auto.md"]);

      const result = await packageManager.resolve();
      expect(result.prompts.some((r) => r.path === promptPath && !r.enabled)).toBe(true);
    });

    it("should resolve symlinked user and project resources once", async () => {
      const previousHome = process.env.HOME;
      process.env.HOME = tempDir;

      try {
        const sharedDir = join(tempDir, "shared-resources");
        const sharedExtensionsDir = join(sharedDir, "extensions");
        const sharedSkillsDir = join(sharedDir, "skills");
        const sharedPromptsDir = join(sharedDir, "prompts");
        const sharedThemesDir = join(sharedDir, "themes");
        mkdirSync(sharedExtensionsDir, { recursive: true });
        mkdirSync(sharedSkillsDir, { recursive: true });
        mkdirSync(sharedPromptsDir, { recursive: true });
        mkdirSync(sharedThemesDir, { recursive: true });

        writeFileSync(join(sharedExtensionsDir, "shared.ts"), "export default function() {}");
        mkdirSync(join(sharedSkillsDir, "shared-skill"), { recursive: true });
        writeFileSync(
          join(sharedSkillsDir, "shared-skill", "SKILL.md"),
          `---
name: shared-skill
description: Shared skill
---
Content`,
        );
        writeFileSync(join(sharedPromptsDir, "shared.md"), "Shared prompt");
        writeFileSync(
          join(sharedThemesDir, "shared.json"),
          JSON.stringify({ name: "shared-theme" }),
        );

        mkdirSync(join(agentDir), { recursive: true });
        mkdirSync(join(tempDir, ".sypi"), { recursive: true });
        symlinkSync(sharedExtensionsDir, join(agentDir, "extensions"), "dir");
        symlinkSync(sharedSkillsDir, join(agentDir, "skills"), "dir");
        symlinkSync(sharedPromptsDir, join(agentDir, "prompts"), "dir");
        symlinkSync(sharedThemesDir, join(agentDir, "themes"), "dir");
        symlinkSync(sharedExtensionsDir, join(tempDir, ".sypi", "extensions"), "dir");
        symlinkSync(sharedSkillsDir, join(tempDir, ".sypi", "skills"), "dir");
        symlinkSync(sharedPromptsDir, join(tempDir, ".sypi", "prompts"), "dir");
        symlinkSync(sharedThemesDir, join(tempDir, ".sypi", "themes"), "dir");

        const result = await packageManager.resolve();

        expect({
          extensions: result.extensions.length,
          skills: result.skills.length,
          prompts: result.prompts.length,
          themes: result.themes.length,
        }).toEqual({
          extensions: 0,
          skills: 1,
          prompts: 1,
          themes: 1,
        });

        // Project auto-discovered has higher precedence than user auto-discovered,
        // so the surviving entry should be scoped to project.
        expect(result.skills[0].metadata.scope).toBe("project");
        expect(result.prompts[0].metadata.scope).toBe("project");
        expect(result.themes[0].metadata.scope).toBe("project");
      } finally {
        if (previousHome === undefined) {
          delete process.env.HOME;
        } else {
          process.env.HOME = previousHome;
        }
      }
    });

    it("should auto-discover project prompts with overrides", async () => {
      const promptsDir = join(tempDir, ".sypi", "prompts");
      mkdirSync(promptsDir, { recursive: true });
      const promptPath = join(promptsDir, "is.md");
      writeFileSync(promptPath, "Is prompt");

      settingsManager.setProjectPromptTemplatePaths(["!prompts/is.md"]);

      const result = await packageManager.resolve();
      expect(result.prompts.some((r) => r.path === promptPath && !r.enabled)).toBe(true);
    });

    it("should resolve directory with package.json sypi.extensions in packages setting", async () => {
      // Create a package with sypi.extensions in package.json
      const pkgDir = join(tempDir, "my-extensions-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({
          name: "my-extensions-pkg",
          sypi: {
            extensionApi: "0.1",
            extensions: ["./extensions/clip.ts", "./extensions/cost.ts"],
          },
        }),
      );
      writeFileSync(join(pkgDir, "extensions", "clip.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "cost.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "helper.ts"), "export const x = 1;"); // Not in manifest, shouldn't be loaded

      settingsManager.setPackages([pkgDir]);

      const result = await packageManager.resolve();

      expect(
        result.extensions.some(
          (r) => r.path === join(pkgDir, "extensions", "clip.ts") && r.enabled,
        ),
      ).toBe(true);
      expect(
        result.extensions.some(
          (r) => r.path === join(pkgDir, "extensions", "cost.ts") && r.enabled,
        ),
      ).toBe(true);

      // Should NOT find helper.ts (not declared in manifest)
      expect(result.extensions.some((r) => pathEndsWith(r.path, "helper.ts"))).toBe(false);
    });
  });

  describe("auto-discovered skill metadata", () => {
    it("should use the agent dir as baseDir for user state skills", async () => {
      const skillPath = join(agentDir, "skills", "user-pi", "SKILL.md");
      mkdirSync(join(agentDir, "skills", "user-pi"), { recursive: true });
      writeFileSync(skillPath, "---\nname: user-pi\ndescription: user pi\n---\n");

      const result = await packageManager.resolve();
      const skill = result.skills.find((r) => r.path === skillPath);

      expect(skill?.metadata.source).toBe("auto");
      expect(skill?.metadata.scope).toBe("user");
      expect(skill?.metadata.baseDir).toBe(agentDir);
    });

    it("should use the project .sypi dir as baseDir for project skills", async () => {
      const projectBaseDir = join(tempDir, ".sypi");
      const skillPath = join(projectBaseDir, "skills", "project-pi", "SKILL.md");
      mkdirSync(join(projectBaseDir, "skills", "project-pi"), { recursive: true });
      writeFileSync(skillPath, "---\nname: project-pi\ndescription: project pi\n---\n");

      const result = await packageManager.resolve();
      const skill = result.skills.find((r) => r.path === skillPath);

      expect(skill?.metadata.source).toBe("auto");
      expect(skill?.metadata.scope).toBe("project");
      expect(skill?.metadata.baseDir).toBe(projectBaseDir);
    });

    it("never discovers or changes a pre-existing .pi skill", async () => {
      const legacyPath = join(tempDir, ".pi", "skills", "legacy", "SKILL.md");
      const body = "---\\nname: legacy\\ndescription: must stay private\\n---\\nnever load this\\n";
      mkdirSync(dirname(legacyPath), { recursive: true });
      writeFileSync(legacyPath, body);

      const result = await packageManager.resolve();

      expect(result.skills.some((skill) => skill.path === legacyPath)).toBe(false);
      expect(readFileSync(legacyPath, "utf8")).toBe(body);
    });

    it("should use ~/.agents as baseDir for user .agents skills", async () => {
      const previousHome = process.env.HOME;
      process.env.HOME = tempDir;

      try {
        const agentsBaseDir = join(tempDir, ".agents");
        const skillPath = join(agentsBaseDir, "skills", "user-agents", "SKILL.md");
        mkdirSync(join(agentsBaseDir, "skills", "user-agents"), { recursive: true });
        writeFileSync(skillPath, "---\nname: user-agents\ndescription: user agents\n---\n");

        const result = await packageManager.resolve();
        const skill = result.skills.find((r) => r.path === skillPath);

        expect(skill?.metadata.source).toBe("auto");
        expect(skill?.metadata.scope).toBe("user");
        expect(skill?.metadata.baseDir).toBe(agentsBaseDir);
      } finally {
        if (previousHome === undefined) {
          delete process.env.HOME;
        } else {
          process.env.HOME = previousHome;
        }
      }
    });

    it("should use each project .agents dir as baseDir for project .agents skills", async () => {
      const repoRoot = join(tempDir, "repo");
      const nestedCwd = join(repoRoot, "packages", "feature");
      mkdirSync(nestedCwd, { recursive: true });
      mkdirSync(join(repoRoot, ".git"), { recursive: true });

      const repoAgentsBaseDir = join(repoRoot, ".agents");
      const repoSkill = join(repoAgentsBaseDir, "skills", "repo", "SKILL.md");
      mkdirSync(join(repoAgentsBaseDir, "skills", "repo"), { recursive: true });
      writeFileSync(repoSkill, "---\nname: repo\ndescription: repo\n---\n");

      const packageAgentsBaseDir = join(repoRoot, "packages", ".agents");
      const packageSkill = join(packageAgentsBaseDir, "skills", "package", "SKILL.md");
      mkdirSync(join(packageAgentsBaseDir, "skills", "package"), { recursive: true });
      writeFileSync(packageSkill, "---\nname: package\ndescription: package\n---\n");

      const pm = new DefaultPackageManager({
        cwd: nestedCwd,
        agentDir,
        settingsManager,
      });

      const result = await pm.resolve();
      const resolvedRepoSkill = result.skills.find((r) => r.path === repoSkill);
      const resolvedPackageSkill = result.skills.find((r) => r.path === packageSkill);

      expect(resolvedRepoSkill?.metadata.source).toBe("auto");
      expect(resolvedRepoSkill?.metadata.scope).toBe("project");
      expect(resolvedRepoSkill?.metadata.baseDir).toBe(repoAgentsBaseDir);
      expect(resolvedPackageSkill?.metadata.source).toBe("auto");
      expect(resolvedPackageSkill?.metadata.scope).toBe("project");
      expect(resolvedPackageSkill?.metadata.baseDir).toBe(packageAgentsBaseDir);
    });
  });

  describe(".agents/skills auto-discovery", () => {
    it("should scan .agents/skills from cwd up to git repo root", async () => {
      const repoRoot = join(tempDir, "repo");
      const nestedCwd = join(repoRoot, "packages", "feature");
      mkdirSync(nestedCwd, { recursive: true });
      mkdirSync(join(repoRoot, ".git"), { recursive: true });

      const aboveRepoSkill = join(tempDir, ".agents", "skills", "above-repo", "SKILL.md");
      mkdirSync(join(tempDir, ".agents", "skills", "above-repo"), { recursive: true });
      writeFileSync(aboveRepoSkill, "---\nname: above-repo\ndescription: above\n---\n");

      const repoRootSkill = join(repoRoot, ".agents", "skills", "repo-root", "SKILL.md");
      mkdirSync(join(repoRoot, ".agents", "skills", "repo-root"), { recursive: true });
      writeFileSync(repoRootSkill, "---\nname: repo-root\ndescription: repo\n---\n");

      const nestedSkill = join(repoRoot, "packages", ".agents", "skills", "nested", "SKILL.md");
      mkdirSync(join(repoRoot, "packages", ".agents", "skills", "nested"), { recursive: true });
      writeFileSync(nestedSkill, "---\nname: nested\ndescription: nested\n---\n");

      const pm = new DefaultPackageManager({
        cwd: nestedCwd,
        agentDir,
        settingsManager,
      });

      const result = await pm.resolve();
      expect(result.skills.some((r) => r.path === repoRootSkill && r.enabled)).toBe(true);
      expect(result.skills.some((r) => r.path === nestedSkill && r.enabled)).toBe(true);
      expect(result.skills.some((r) => r.path === aboveRepoSkill)).toBe(false);
    });

    it("should scan .agents/skills up to filesystem root when not in a git repo", async () => {
      const nonRepoRoot = join(tempDir, "non-repo");
      const nestedCwd = join(nonRepoRoot, "a", "b");
      mkdirSync(nestedCwd, { recursive: true });

      const rootSkill = join(nonRepoRoot, ".agents", "skills", "root", "SKILL.md");
      mkdirSync(join(nonRepoRoot, ".agents", "skills", "root"), { recursive: true });
      writeFileSync(rootSkill, "---\nname: root\ndescription: root\n---\n");

      const middleSkill = join(nonRepoRoot, "a", ".agents", "skills", "middle", "SKILL.md");
      mkdirSync(join(nonRepoRoot, "a", ".agents", "skills", "middle"), { recursive: true });
      writeFileSync(middleSkill, "---\nname: middle\ndescription: middle\n---\n");

      const pm = new DefaultPackageManager({
        cwd: nestedCwd,
        agentDir,
        settingsManager,
      });

      const result = await pm.resolve();
      expect(result.skills.some((r) => r.path === rootSkill && r.enabled)).toBe(true);
      expect(result.skills.some((r) => r.path === middleSkill && r.enabled)).toBe(true);
    });

    it("should ignore root markdown files in .agents/skills", async () => {
      const agentsSkillsDir = join(tempDir, ".agents", "skills");
      mkdirSync(join(agentsSkillsDir, "nested-skill"), { recursive: true });
      const rootSkill = join(agentsSkillsDir, "root-file.md");
      const nestedSkill = join(agentsSkillsDir, "nested-skill", "SKILL.md");
      writeFileSync(rootSkill, "---\nname: root-file\ndescription: Root markdown file\n---\n");
      writeFileSync(nestedSkill, "---\nname: nested-skill\ndescription: Nested skill\n---\n");

      const pm = new DefaultPackageManager({
        cwd: join(tempDir, "work"),
        agentDir,
        settingsManager,
      });
      mkdirSync(join(tempDir, "work"), { recursive: true });

      const result = await pm.resolve();
      expect(result.skills.some((r) => r.path === rootSkill)).toBe(false);
      expect(result.skills.some((r) => r.path === nestedSkill && r.enabled)).toBe(true);
    });

    it("should keep ~/.agents/skills user-scoped when cwd is under home in a non-git directory", async () => {
      const previousHome = process.env.HOME;
      process.env.HOME = tempDir;

      try {
        const cwd = join(tempDir, "scratch", "nested");
        const localAgentDir = join(tempDir, ".sypi", "agent");
        const localSettingsManager = SettingsManager.inMemory();
        mkdirSync(cwd, { recursive: true });
        mkdirSync(localAgentDir, { recursive: true });

        const homeSkill = join(tempDir, ".agents", "skills", "home-skill", "SKILL.md");
        mkdirSync(join(tempDir, ".agents", "skills", "home-skill"), { recursive: true });
        writeFileSync(homeSkill, "---\nname: home-skill\ndescription: home\n---\n");

        const pm = new DefaultPackageManager({
          cwd,
          agentDir: localAgentDir,
          settingsManager: localSettingsManager,
        });

        const result = await pm.resolve();
        const matchingSkills = result.skills.filter((r) => r.path === homeSkill);
        expect(matchingSkills).toHaveLength(1);
        expect(matchingSkills[0]?.enabled).toBe(true);
        expect(matchingSkills[0]?.metadata.scope).toBe("user");
        expect(matchingSkills[0]?.metadata.source).toBe("auto");
      } finally {
        if (previousHome === undefined) {
          delete process.env.HOME;
        } else {
          process.env.HOME = previousHome;
        }
      }
    });

    it("should dedupe user skill entries when state skills are symlinked", async () => {
      const previousHome = process.env.HOME;
      process.env.HOME = tempDir;

      try {
        const agentSkillsDir = join(agentDir, "skills");
        const agentsSkillsDir = join(tempDir, ".agents", "skills");
        mkdirSync(agentsSkillsDir, { recursive: true });
        // Use junction on Windows to avoid EPERM when symlink privileges are unavailable.
        const directoryLinkType = process.platform === "win32" ? "junction" : "dir";
        symlinkSync(agentsSkillsDir, agentSkillsDir, directoryLinkType);

        const skillPath = join(agentsSkillsDir, "foo", "SKILL.md");
        mkdirSync(join(agentsSkillsDir, "foo"), { recursive: true });
        writeFileSync(skillPath, "---\nname: foo\ndescription: foo\n---\n");

        const result = await packageManager.resolve();
        const fooSkills = result.skills.filter((r) => pathEndsWith(r.path, "foo/SKILL.md"));

        expect(fooSkills).toHaveLength(1);
      } finally {
        if (previousHome === undefined) {
          delete process.env.HOME;
        } else {
          process.env.HOME = previousHome;
        }
      }
    });
  });

  describe("ignore files", () => {
    it("should respect .gitignore in skill directories", async () => {
      const skillsDir = join(agentDir, "skills");
      mkdirSync(skillsDir, { recursive: true });
      writeFileSync(join(skillsDir, ".gitignore"), "venv\n__pycache__\n");

      const goodSkillDir = join(skillsDir, "good-skill");
      mkdirSync(goodSkillDir, { recursive: true });
      writeFileSync(
        join(goodSkillDir, "SKILL.md"),
        "---\nname: good-skill\ndescription: Good\n---\nContent",
      );

      const ignoredSkillDir = join(skillsDir, "venv", "bad-skill");
      mkdirSync(ignoredSkillDir, { recursive: true });
      writeFileSync(
        join(ignoredSkillDir, "SKILL.md"),
        "---\nname: bad-skill\ndescription: Bad\n---\nContent",
      );

      settingsManager.setSkillPaths(["skills"]);

      const result = await packageManager.resolve();
      expect(result.skills.some((r) => r.path.includes("good-skill") && r.enabled)).toBe(true);
      expect(result.skills.some((r) => r.path.includes("venv") && r.enabled)).toBe(false);
    });

    it("should not apply parent .gitignore to .sypi auto-discovery", async () => {
      writeFileSync(join(tempDir, ".gitignore"), ".sypi\n");

      const skillDir = join(tempDir, ".sypi", "skills", "auto-skill");
      mkdirSync(skillDir, { recursive: true });
      const skillPath = join(skillDir, "SKILL.md");
      writeFileSync(skillPath, "---\nname: auto-skill\ndescription: Auto\n---\nContent");

      const result = await packageManager.resolve();
      expect(result.skills.some((r) => r.path === skillPath && r.enabled)).toBe(true);
    });
  });

  describe("resolveExtensionSources", () => {
    it("should not materialize missing remote sources without explicit authorization", async () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const installParsedSourceSpy = vi.spyOn(managerWithInternals, "installParsedSource");

      const result = await packageManager.resolveExtensionSources(["npm:remote-extension"], {
        temporary: true,
      });

      expect(result.extensions).toEqual([]);
      expect(installParsedSourceSpy).not.toHaveBeenCalled();
    });

    it("should materialize missing remote sources after exact authorization", async () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const installParsedSourceSpy = vi
        .spyOn(managerWithInternals, "installParsedSource")
        .mockResolvedValue();
      const authorize = vi.fn<MaterializationHandler>(async (request) =>
        acceptMaterialization(request, [{ kind: "system-tool", name: "npm" }]),
      );

      await packageManager.resolveExtensionSources(["npm:remote-extension"], {
        temporary: true,
        onMissing: authorize,
      });

      expect(authorize).toHaveBeenCalledWith({ source: "npm:remote-extension", reason: "missing" });
      expect(installParsedSourceSpy).toHaveBeenCalledTimes(1);
    });

    it("should resolve only the selected directory from a git monorepo source", async () => {
      const source = "git:github.com/example/repo@main#packages/extensions/sample";
      settingsManager.setPackages([source]);
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const parsed = managerWithInternals.parseSource(source);
      if (parsed.type !== "git") throw new Error("Expected git source");
      const checkout = managerWithInternals.getGitInstallPath(parsed, "user");
      const installParsedSourceSpy = vi
        .spyOn(managerWithInternals, "installParsedSource")
        .mockImplementation(async () => {
          const packageRoot = join(checkout, "packages", "extensions", "sample");
          mkdirSync(packageRoot, { recursive: true });
          writeFileSync(
            join(packageRoot, "package.json"),
            JSON.stringify({
              name: "sample",
              sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
            }),
          );
          writeFileSync(join(packageRoot, "index.ts"), "export default function() {}");
          mkdirSync(join(checkout, "other"), { recursive: true });
          writeFileSync(join(checkout, "other", "ignored.ts"), "export default function() {}");
        });

      const result = await packageManager.resolve(async (request: MaterializationRequest) =>
        acceptMaterialization(request),
      );

      expect(installParsedSourceSpy).toHaveBeenCalledTimes(1);
      expect(result.extensions.map((resource) => resource.path)).toEqual([
        join(checkout, "packages", "extensions", "sample", "index.ts"),
      ]);
    });

    it("should preserve structured skip and error decisions", async () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const installParsedSourceSpy = vi
        .spyOn(managerWithInternals, "installParsedSource")
        .mockResolvedValue();

      const skipped = await packageManager.resolveExtensionSources(["npm:remote-extension"], {
        temporary: true,
        onMissing: async () => ({ action: "skip" }),
      });
      expect(skipped.extensions).toEqual([]);

      await expect(
        packageManager.resolveExtensionSources(["npm:remote-extension"], {
          temporary: true,
          onMissing: async () => ({ action: "error" }),
        }),
      ).rejects.toThrow("missing source: npm:remote-extension");
      expect(installParsedSourceSpy).not.toHaveBeenCalled();
    });

    it("should keep a cached unpinned git source inert without a handler", async () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const source = "git:github.com/example/repo";
      const parsed = managerWithInternals.parseSource(source);
      if (parsed.type !== "git") throw new Error("Expected git source");
      const cachedDir = managerWithInternals.getGitInstallPath(parsed, "temporary");
      mkdirSync(join(cachedDir, "extensions"), { recursive: true });
      writeFileSync(join(cachedDir, "extensions", "cached.ts"), "export default function() {};");

      const runCommandSpy = vi.spyOn(managerWithInternals, "runCommand");
      const runCommandCaptureSpy = vi.spyOn(managerWithInternals, "runCommandCapture");

      const result = await packageManager.resolveExtensionSources([source], { temporary: true });

      expect(
        result.extensions.some((resource) => resource.path.endsWith("extensions/cached.ts")),
      ).toBe(true);
      expect(runCommandSpy).not.toHaveBeenCalled();
      expect(runCommandCaptureSpy).not.toHaveBeenCalled();
    });

    it("should gate cached unpinned git refresh on explicit decline", async () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const source = "git:github.com/example/repo";
      const parsed = managerWithInternals.parseSource(source);
      if (parsed.type !== "git") throw new Error("Expected git source");
      const cachedDir = managerWithInternals.getGitInstallPath(parsed, "temporary");
      mkdirSync(join(cachedDir, "extensions"), { recursive: true });
      writeFileSync(join(cachedDir, "extensions", "cached.ts"), "export default function() {};");

      const authorize = vi.fn<MaterializationHandler>(async () => ({
        action: "skip",
      }));
      const updateGitSpy = vi.spyOn(managerWithInternals, "updateGit").mockResolvedValue();
      const runCommandSpy = vi.spyOn(managerWithInternals, "runCommand");

      const result = await packageManager.resolveExtensionSources([source], {
        temporary: true,
        onMissing: authorize,
      });

      expect(authorize).toHaveBeenCalledWith({ source, reason: "refresh" });
      expect(
        result.extensions.some((resource) => resource.path.endsWith("extensions/cached.ts")),
      ).toBe(true);
      expect(updateGitSpy).not.toHaveBeenCalled();
      expect(runCommandSpy).not.toHaveBeenCalled();
    });

    it("should refresh a cached unpinned git source after explicit acceptance", async () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const source = "git:github.com/example/repo";
      const parsed = managerWithInternals.parseSource(source);
      if (parsed.type !== "git") throw new Error("Expected git source");
      const cachedDir = managerWithInternals.getGitInstallPath(parsed, "temporary");
      mkdirSync(join(cachedDir, "extensions"), { recursive: true });
      writeFileSync(join(cachedDir, "extensions", "cached.ts"), "export default function() {};");

      const authorize = vi.fn<MaterializationHandler>(async (request) =>
        acceptMaterialization(request),
      );
      const updateGitSpy = vi.spyOn(managerWithInternals, "updateGit").mockResolvedValue();

      await packageManager.resolveExtensionSources([source], {
        temporary: true,
        onMissing: authorize,
      });

      expect(authorize).toHaveBeenCalledWith({ source, reason: "refresh" });
      expect(updateGitSpy).toHaveBeenCalledWith(parsed, "temporary");
    });

    const refusedDecisions: Array<[string, (request: MaterializationRequest) => unknown]> = [
      ["raw install", () => "install"],
      ["missing evidence", () => ({ action: "install" })],
      [
        "malformed requirements",
        (request) => ({
          action: "install",
          evidence: {
            request,
            requirements: { kind: "unknown", extra: true },
            acceptance: { type: "accepted", request },
          },
        }),
      ],
      [
        "malformed nested requirement",
        (request) => ({
          action: "install",
          evidence: {
            request,
            requirements: [{ kind: "api-key", name: 7 }],
            acceptance: { type: "accepted", request },
          },
        }),
      ],
      [
        "source-mismatched evidence",
        (request) => ({
          action: "install",
          evidence: {
            request: { ...request, source: `${request.source}-other` },
            requirements: { kind: "unknown" },
            acceptance: {
              type: "accepted",
              request: { ...request, source: `${request.source}-other` },
            },
          },
        }),
      ],
      [
        "reason-mismatched evidence",
        (request) => ({
          action: "install",
          evidence: {
            request: { ...request, reason: "version-mismatch" },
            requirements: { kind: "unknown" },
            acceptance: { type: "accepted", request: { ...request, reason: "version-mismatch" } },
          },
        }),
      ],
      [
        "acceptance-mismatched source",
        (request) => ({
          action: "install",
          evidence: {
            request,
            requirements: { kind: "unknown" },
            acceptance: {
              type: "accepted",
              request: { ...request, source: `${request.source}-other` },
            },
          },
        }),
      ],
      [
        "acceptance-mismatched reason",
        (request) => ({
          action: "install",
          evidence: {
            request,
            requirements: { kind: "unknown" },
            acceptance: {
              type: "accepted",
              request: { ...request, reason: "refresh" },
            },
          },
        }),
      ],
      [
        "acceptance-mismatched requirements",
        (request) => ({
          action: "install",
          evidence: {
            request,
            requirements: { kind: "unknown" },
            acceptance: {
              type: "accepted",
              request,
              requirements: [{ kind: "system-tool", name: "npm" }],
            },
          },
        }),
      ],
    ];

    for (const [name, makeDecision] of refusedDecisions) {
      it(`should refuse ${name} before materialization`, async () => {
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const installParsedSourceSpy = vi
          .spyOn(managerWithInternals, "installParsedSource")
          .mockResolvedValue();
        const runCommandSpy = vi.spyOn(managerWithInternals, "runCommand").mockResolvedValue();

        const result = await packageManager.resolveExtensionSources(["npm:remote-extension"], {
          temporary: true,
          onMissing: async (request) => makeDecision(request) as MaterializationDecision,
        });

        expect(result.extensions).toEqual([]);
        expect(installParsedSourceSpy).not.toHaveBeenCalled();
        expect(runCommandSpy).not.toHaveBeenCalled();
      });
    }

    it("should resolve local paths", async () => {
      const extPath = join(tempDir, "ext.ts");
      writeFileSync(extPath, "export default function() {}");

      const result = await packageManager.resolveExtensionSources([extPath]);
      expect(result.extensions.some((r) => r.path === extPath && r.enabled)).toBe(true);
    });

    it("should handle directories with sypi manifest", async () => {
      const pkgDir = join(tempDir, "my-package");
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({
          name: "my-package",
          sypi: {
            extensionApi: "0.1",
            extensions: ["./src/index.ts"],
            skills: ["./skills"],
          },
        }),
      );
      mkdirSync(join(pkgDir, "src"), { recursive: true });
      writeFileSync(join(pkgDir, "src", "index.ts"), "export default function() {}");
      mkdirSync(join(pkgDir, "skills", "my-skill"), { recursive: true });
      writeFileSync(
        join(pkgDir, "skills", "my-skill", "SKILL.md"),
        "---\nname: my-skill\ndescription: Test\n---\nContent",
      );

      const result = await packageManager.resolveExtensionSources([pkgDir]);
      expect(
        result.extensions.some((r) => r.path === join(pkgDir, "src", "index.ts") && r.enabled),
      ).toBe(true);
      // Skills with SKILL.md are returned as file paths
      expect(
        result.skills.some(
          (r) => r.path === join(pkgDir, "skills", "my-skill", "SKILL.md") && r.enabled,
        ),
      ).toBe(true);
    });

    it("should keep sypi manifest entries with leading tilde package-relative", async () => {
      const pkgDir = join(tempDir, "tilde-manifest-package");
      const directExtensionPath = join(pkgDir, "~extensions", "main.ts");
      const slashExtensionPath = join(pkgDir, "~", "extensions", "alt.ts");
      const directSkillPath = join(pkgDir, "~skills", "direct-skill", "SKILL.md");
      const slashSkillPath = join(pkgDir, "~", "skills", "slash-skill", "SKILL.md");

      mkdirSync(join(pkgDir, "~extensions"), { recursive: true });
      mkdirSync(join(pkgDir, "~", "extensions"), { recursive: true });
      mkdirSync(join(pkgDir, "~skills", "direct-skill"), { recursive: true });
      mkdirSync(join(pkgDir, "~", "skills", "slash-skill"), { recursive: true });
      writeFileSync(directExtensionPath, "export default function() {}");
      writeFileSync(slashExtensionPath, "export default function() {}");
      writeFileSync(directSkillPath, "---\nname: direct-skill\ndescription: Direct\n---\nContent");
      writeFileSync(slashSkillPath, "---\nname: slash-skill\ndescription: Slash\n---\nContent");
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({
          name: "tilde-manifest-package",
          sypi: {
            extensionApi: "0.1",
            extensions: ["~extensions/main.ts", "~/extensions/alt.ts"],
            skills: ["~skills", "~/skills"],
          },
        }),
      );

      const result = await packageManager.resolveExtensionSources([pkgDir]);

      expect(result.extensions.some((r) => r.path === directExtensionPath && r.enabled)).toBe(true);
      expect(result.extensions.some((r) => r.path === slashExtensionPath && r.enabled)).toBe(true);
      expect(result.skills.some((r) => r.path === directSkillPath && r.enabled)).toBe(true);
      expect(result.skills.some((r) => r.path === slashSkillPath && r.enabled)).toBe(true);
    });

    it("should handle directories with auto-discovery layout", async () => {
      const pkgDir = join(tempDir, "auto-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      mkdirSync(join(pkgDir, "themes"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "main.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "themes", "dark.json"), "{}");

      const result = await packageManager.resolveExtensionSources([pkgDir]);
      expect(result.extensions.some((r) => pathEndsWith(r.path, "main.ts") && r.enabled)).toBe(
        true,
      );
      expect(result.themes.some((r) => pathEndsWith(r.path, "dark.json") && r.enabled)).toBe(true);
    });

    it("should stop recursing when a package skill directory contains SKILL.md", async () => {
      const pkgDir = join(tempDir, "skill-root-pkg");
      mkdirSync(join(pkgDir, "skills", "root-skill", "nested-skill"), { recursive: true });
      const rootSkill = join(pkgDir, "skills", "root-skill", "SKILL.md");
      const nestedSkill = join(pkgDir, "skills", "root-skill", "nested-skill", "SKILL.md");
      writeFileSync(rootSkill, "---\nname: root-skill\ndescription: Root skill\n---\n");
      writeFileSync(nestedSkill, "---\nname: nested-skill\ndescription: Nested skill\n---\n");

      const result = await packageManager.resolveExtensionSources([pkgDir]);
      expect(result.skills.some((r) => r.path === rootSkill && r.enabled)).toBe(true);
      expect(result.skills.some((r) => r.path === nestedSkill)).toBe(false);
    });
  });

  describe("progress callback", () => {
    it("reports no progress for a local path, which installs nothing", async () => {
      const events: ProgressEvent[] = [];
      packageManager.setProgressCallback((event) => events.push(event));

      const extPath = join(tempDir, "ext.ts");
      writeFileSync(extPath, "export default function() {}");

      await packageManager.resolveExtensionSources([extPath]);

      expect(events).toEqual([]);
    });
  });

  describe("command spawning", () => {
    it("should preserve argv entries containing spaces", async () => {
      const managerWithInternals = packageManager as unknown as {
        runCommandCapture(command: string, args: string[]): Promise<string>;
      };
      const valueWithSpace = "C:\\Users\\A B\\.sypi\\npm";
      const output = await managerWithInternals.runCommandCapture(process.execPath, [
        "-e",
        "console.log(process.argv[1])",
        valueWithSpace,
      ]);

      expect(output).toBe(valueWithSpace);
    });
  });

  describe("npm install failure reporting", () => {
    it("surfaces the failing command's own stderr text instead of only its exit code", async () => {
      // A hermetic stand-in for npm: no real npm/registry involved, just a
      // Node one-liner that fails the way a 404 from the registry would.
      const failingNpm = [
        process.execPath,
        "-e",
        "process.stderr.write(" +
          "'npm error 404 Not Found - GET https://registry.npmjs.org/left-pad\\n'" +
          "); process.exit(1);",
      ];
      settingsManager = SettingsManager.inMemory({ npmCommand: failingNpm });
      packageManager = new DefaultPackageManager({ cwd: tempDir, agentDir, settingsManager });

      await expect(packageManager.install("npm:left-pad")).rejects.toThrow(
        /npm error 404 Not Found/,
      );
    });

    it("redacts an npm registry auth token out of the surfaced failure reason", async () => {
      const failingNpm = [
        process.execPath,
        "-e",
        "process.stderr.write(" +
          "'npm error while resolving: //registry.npmjs.org/:_authToken=super-secret-token-value\\n'" +
          "); process.exit(1);",
      ];
      settingsManager = SettingsManager.inMemory({ npmCommand: failingNpm });
      packageManager = new DefaultPackageManager({ cwd: tempDir, agentDir, settingsManager });

      let caught: unknown;
      try {
        await packageManager.install("npm:left-pad");
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toContain("_authToken=[redacted]");
      expect(message).not.toContain("super-secret-token-value");
    });
  });

  describe("npmCommand", () => {
    it("should use npmCommand argv and write a SyPi-owned manifest for npm installs", async () => {
      settingsManager = SettingsManager.inMemory({
        npmCommand: ["mise", "exec", "node@20", "--", "npm"],
      });
      packageManager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });

      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.install("npm:@scope/pkg");

      expect(JSON.parse(readFileSync(join(agentDir, "npm", "package.json"), "utf8"))).toEqual({
        name: "sypi-extensions",
        private: true,
      });
      expect(runCommandSpy).toHaveBeenCalledWith(
        "mise",
        [
          "exec",
          "node@20",
          "--",
          "npm",
          "install",
          "@scope/pkg",
          "--prefix",
          join(agentDir, "npm"),
          "--legacy-peer-deps",
        ],
        undefined,
      );
    });

    it("should pass legacy peer deps when uninstalling npm packages", async () => {
      mkdirSync(join(agentDir, "npm"), { recursive: true });
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.remove("npm:@scope/pkg");

      expect(runCommandSpy).toHaveBeenCalledWith(
        "npm",
        ["uninstall", "@scope/pkg", "--prefix", join(agentDir, "npm"), "--legacy-peer-deps"],
        undefined,
      );
    });

    it("should use bun --cwd for npm package installs", async () => {
      settingsManager = SettingsManager.inMemory({
        npmCommand: ["mise", "exec", "bun@1", "--", "bun"],
      });
      packageManager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });

      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.install("npm:@scope/pkg");

      expect(runCommandSpy).toHaveBeenCalledWith(
        "mise",
        [
          "exec",
          "bun@1",
          "--",
          "bun",
          "install",
          "@scope/pkg",
          "--cwd",
          join(agentDir, "npm"),
          "--omit=peer",
        ],
        undefined,
      );
    });

    it("should install git package dependencies with --omit=dev", async () => {
      const source = "git:github.com/user/repo";
      const targetDir = join(agentDir, "git", "github.com", "user", "repo");
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockImplementation(async (...callArgs: unknown[]) => {
          const [command, args] = callArgs as [string, string[]];
          if (command === "git" && args[0] === "clone") {
            mkdirSync(targetDir, { recursive: true });
            writeFileSync(
              join(targetDir, "package.json"),
              JSON.stringify({ name: "repo", version: "1.0.0" }),
            );
          }
        });

      await packageManager.install(source);

      // The checkout is not catalog-pinned, so its lifecycle scripts stay off.
      expect(runCommandSpy).toHaveBeenCalledWith(
        "npm",
        ["install", "--omit=dev", "--ignore-scripts"],
        { cwd: targetDir },
      );
    });

    it.skipIf(process.platform === "win32")(
      "should refuse a git checkout node_modules symlink before dependency install",
      async () => {
        const source = "git:github.com/user/repo";
        const targetDir = join(agentDir, "git", "github.com", "user", "repo");
        const outside = join(tempDir, "outside-git-node-modules");
        const sentinel = join(outside, "sentinel.txt");
        mkdirSync(outside, { recursive: true });
        writeFileSync(sentinel, "untouched\n");
        const runCommandSpy = vi
          .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
          .mockImplementation(async (...callArgs: unknown[]) => {
            const [command, args] = callArgs as [string, string[]];
            if (command === "git" && args[0] === "clone") {
              mkdirSync(targetDir, { recursive: true });
              writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo" }));
              symlinkSync(outside, join(targetDir, "node_modules"), "dir");
            }
          });

        await expect(packageManager.install(source)).rejects.toThrow(
          "outside package install root",
        );
        expect(runCommandSpy.mock.calls.some(([command]) => command === "npm")).toBe(false);
        expect(readFileSync(sentinel, "utf8")).toBe("untouched\n");
      },
    );

    it("should remove a newly created checkout when git clone fails", async () => {
      const source = "git:github.com/user/repo";
      const targetDir = join(agentDir, "git", "github.com", "user", "repo");
      vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommand",
      ).mockImplementation(async (...callArgs: unknown[]) => {
        const [command, args] = callArgs as [string, string[]];
        if (command === "git" && args[0] === "clone") {
          mkdirSync(targetDir, { recursive: true });
          throw new Error("simulated git clone failure");
        }
      });

      await expect(packageManager.install(source)).rejects.toThrow("simulated git clone failure");

      expect(existsSync(targetDir)).toBe(false);
    });

    it("should remove a newly cloned checkout when dependency installation fails", async () => {
      const source = "git:github.com/user/repo";
      const targetDir = join(agentDir, "git", "github.com", "user", "repo");
      vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommand",
      ).mockImplementation(async (...callArgs: unknown[]) => {
        const [command, args] = callArgs as [string, string[]];
        if (command === "git" && args[0] === "clone") {
          mkdirSync(targetDir, { recursive: true });
          writeFileSync(
            join(targetDir, "package.json"),
            JSON.stringify({ name: "repo", version: "1.0.0" }),
          );
          return;
        }
        if (command === "npm") {
          throw new Error("simulated dependency install failure");
        }
      });

      await expect(packageManager.install(source)).rejects.toThrow(
        "simulated dependency install failure",
      );

      expect(existsSync(targetDir)).toBe(false);
    });

    it("should reconcile an existing git checkout to a pinned ref during install", async () => {
      const source = "git:github.com/user/repo@v2";
      const targetDir = join(agentDir, "git", "github.com", "user", "repo");
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(
        join(targetDir, "package.json"),
        JSON.stringify({ name: "repo", version: "1.0.0" }),
      );

      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(managerWithInternals, "runCommandCapture").mockImplementation(
        async (_command, args) => {
          if (args[0] === "rev-parse" && args[1] === "HEAD") {
            return "old-head";
          }
          if (args[0] === "rev-parse" && args[1] === "FETCH_HEAD^{commit}") {
            return "new-head";
          }
          throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
        },
      );
      const runCommandSpy = vi
        .spyOn(managerWithInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.install(source);

      expect(runCommandSpy).toHaveBeenCalledWith("git", ["fetch", "origin", "v2"], {
        cwd: targetDir,
      });
      expect(runCommandSpy).toHaveBeenCalledWith(
        "git",
        ["reset", "--hard", "FETCH_HEAD^{commit}"],
        {
          cwd: targetDir,
        },
      );
      expect(runCommandSpy).toHaveBeenCalledWith("git", ["clean", "-fdx"], { cwd: targetDir });
      expect(runCommandSpy).toHaveBeenCalledWith(
        "npm",
        ["install", "--omit=dev", "--ignore-scripts"],
        { cwd: targetDir },
      );
    });

    it("should reconcile an existing git checkout to its update target when installing without a ref", async () => {
      const source = "git:github.com/user/repo";
      const targetDir = join(agentDir, "git", "github.com", "user", "repo");
      const fetchArgs = [
        "fetch",
        "--prune",
        "--no-tags",
        "origin",
        "+refs/heads/main:refs/remotes/origin/main",
      ];
      mkdirSync(targetDir, { recursive: true });

      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(managerWithInternals, "getLocalGitUpdateTarget").mockResolvedValue({
        ref: "origin/HEAD",
        head: "new-head",
        fetchArgs,
      });
      vi.spyOn(managerWithInternals, "runCommandCapture").mockImplementation(
        async (_command, args) => {
          if (args[0] === "rev-parse" && args[1] === "HEAD") {
            return "old-head";
          }
          if (args[0] === "rev-parse" && args[1] === "origin/HEAD^{commit}") {
            return "new-head";
          }
          throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
        },
      );
      const runCommandSpy = vi
        .spyOn(managerWithInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.install(source);

      expect(runCommandSpy).toHaveBeenCalledWith("git", fetchArgs, { cwd: targetDir });
      expect(runCommandSpy).toHaveBeenCalledWith(
        "git",
        ["reset", "--hard", "origin/HEAD^{commit}"],
        {
          cwd: targetDir,
        },
      );
      expect(runCommandSpy).toHaveBeenCalledWith("git", ["clean", "-fdx"], { cwd: targetDir });
    });

    it("should use plain install for git package dependencies when npmCommand is configured", async () => {
      settingsManager = SettingsManager.inMemory({
        npmCommand: ["pnpm"],
      });
      packageManager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });

      const source = "git:github.com/user/repo";
      const targetDir = join(agentDir, "git", "github.com", "user", "repo");
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockImplementation(async (...callArgs: unknown[]) => {
          const [command, args] = callArgs as [string, string[]];
          if (command === "git" && args[0] === "clone") {
            mkdirSync(targetDir, { recursive: true });
            writeFileSync(
              join(targetDir, "package.json"),
              JSON.stringify({ name: "repo", version: "1.0.0" }),
            );
          }
        });

      await packageManager.install(source);

      expect(runCommandSpy).toHaveBeenCalledWith("pnpm", ["install", "--ignore-scripts"], {
        cwd: targetDir,
      });
    });

    it("should update git package dependencies with --omit=dev", async () => {
      const source = "git:github.com/user/repo";
      const targetDir = join(tempDir, ".sypi", "git", "github.com", "user", "repo");
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(
        join(targetDir, "package.json"),
        JSON.stringify({ name: "repo", version: "1.0.0" }),
      );
      settingsManager.setProjectPackages([source]);

      vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommandCapture",
      ).mockImplementation(async (...callArgs: unknown[]) => {
        const [_command, args] = callArgs as [string, string[]];
        if (args[0] === "rev-parse" && args[1] === "--abbrev-ref" && args[2] === "@{upstream}") {
          return "origin/main";
        }
        if (
          args[0] === "rev-parse" &&
          (args[1] === "@{upstream}" || args[1] === "@{upstream}^{commit}")
        ) {
          return "remote-head";
        }
        if (args[0] === "rev-parse" && args[1] === "HEAD") {
          return "local-head";
        }
        throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
      });
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.update(source);

      expect(runCommandSpy).toHaveBeenCalledWith(
        "npm",
        ["install", "--omit=dev", "--ignore-scripts"],
        { cwd: targetDir },
      );
    });

    it("should use plain install through npmCommand argv when updating git package dependencies", async () => {
      settingsManager = SettingsManager.inMemory({
        npmCommand: ["mise", "exec", "node@20", "--", "pnpm"],
      });
      packageManager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });

      const source = "git:github.com/user/repo";
      const targetDir = join(tempDir, ".sypi", "git", "github.com", "user", "repo");
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(
        join(targetDir, "package.json"),
        JSON.stringify({ name: "repo", version: "1.0.0" }),
      );
      settingsManager.setProjectPackages([source]);

      vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommandCapture",
      ).mockImplementation(async (...callArgs: unknown[]) => {
        const [_command, args] = callArgs as [string, string[]];
        if (args[0] === "rev-parse" && args[1] === "--abbrev-ref" && args[2] === "@{upstream}") {
          return "origin/main";
        }
        if (
          args[0] === "rev-parse" &&
          (args[1] === "@{upstream}" || args[1] === "@{upstream}^{commit}")
        ) {
          return "remote-head";
        }
        if (args[0] === "rev-parse" && args[1] === "HEAD") {
          return "local-head";
        }
        throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
      });
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.update(source);

      expect(runCommandSpy).toHaveBeenCalledWith(
        "mise",
        ["exec", "node@20", "--", "pnpm", "install", "--ignore-scripts"],
        {
          cwd: targetDir,
        },
      );
    });

    it("does not query a configured package manager's global root", () => {
      settingsManager = SettingsManager.inMemory({
        npmCommand: ["mise", "exec", "node@20", "--", "npm"],
      });
      packageManager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });

      const runCommandCaptureSpy = vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommandCapture",
      );

      expect(packageManager.getInstalledPath("npm:@scope/pkg", "user")).toBeUndefined();
      expect(runCommandCaptureSpy).not.toHaveBeenCalled();
    });

    it("should install user npm packages into the SyPi-managed npm root", async () => {
      settingsManager = SettingsManager.inMemory({
        npmCommand: ["pnpm"],
        packages: ["npm:pnpm-pkg"],
      });
      packageManager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });

      const packagePath = join(agentDir, "npm", "node_modules", "pnpm-pkg");
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockImplementation(async (...callArgs: unknown[]) => {
          const [command, args] = callArgs as [string, string[]];
          expect(command).toBe("pnpm");
          expect(args).toEqual([
            "install",
            "pnpm-pkg",
            "--prefix",
            join(agentDir, "npm"),
            "--config.auto-install-peers=false",
            "--config.strict-peer-dependencies=false",
            "--config.strict-dep-builds=false",
          ]);
          mkdirSync(join(packagePath, "extensions"), { recursive: true });
          writeFileSync(
            join(packagePath, "package.json"),
            JSON.stringify({ name: "pnpm-pkg", version: "1.0.0" }),
          );
          writeFileSync(
            join(packagePath, "extensions", "index.ts"),
            "export default function() {};",
          );
        });

      const first = await packageManager.resolve(async (request: MaterializationRequest) =>
        acceptMaterialization(request),
      );
      const second = await packageManager.resolve();

      expect(
        first.extensions.some(
          (r) => r.path === join(packagePath, "extensions", "index.ts") && r.enabled,
        ),
      ).toBe(true);
      expect(
        second.extensions.some(
          (r) => r.path === join(packagePath, "extensions", "index.ts") && r.enabled,
        ),
      ).toBe(true);
      expect(runCommandSpy).toHaveBeenCalledTimes(1);
      expect(packageManager.getInstalledPath("npm:pnpm-pkg", "user")).toBe(packagePath);
    });

    it("does not load a pnpm global package as user state", async () => {
      settingsManager = SettingsManager.inMemory({
        npmCommand: ["pnpm"],
        packages: ["npm:pnpm-pkg"],
      });
      packageManager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });

      const packagePath = join(
        tempDir,
        "pnpm",
        "global",
        "v11",
        "20-hash",
        "node_modules",
        "pnpm-pkg",
      );
      mkdirSync(join(packagePath, "extensions"), { recursive: true });
      writeFileSync(
        join(packagePath, "package.json"),
        JSON.stringify({ name: "pnpm-pkg", version: "1.0.0" }),
      );
      writeFileSync(join(packagePath, "extensions", "index.ts"), "export default function() {};");

      expect(packageManager.getInstalledPath("npm:pnpm-pkg", "user")).toBeUndefined();
      expect(existsSync(packagePath)).toBe(true);
    });
  });

  describe("source parsing", () => {
    it("should emit progress events on install attempt", async () => {
      const events: ProgressEvent[] = [];
      packageManager.setProgressCallback((event) => events.push(event));
      vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommand",
      ).mockRejectedValue(new Error("simulated npm install failure"));

      await expect(packageManager.install("npm:nonexistent-package@1.0.0")).rejects.toThrow(
        "simulated npm install failure",
      );

      expect(events.some((e) => e.type === "start" && e.action === "install")).toBe(true);
      expect(events.some((e) => e.type === "error")).toBe(true);
    });

    it("should recognize github URLs without git: prefix", async () => {
      const events: ProgressEvent[] = [];
      packageManager.setProgressCallback((event) => events.push(event));
      const runCommand = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockRejectedValue(new Error("simulated git clone failure"));
      const source = "https://github.com/nonexistent/repo";

      await expect(packageManager.install(source)).rejects.toThrow("simulated git clone failure");

      expect(runCommand).toHaveBeenCalledWith("git", ["clone", source, expect.any(String)]);
      expect(events.some((e) => e.type === "start" && e.action === "install")).toBe(true);
    });

    it("should parse package source types from docs examples", () => {
      const parseNpm = (source: string) => {
        const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(source);
        if (parsed.type !== "npm") {
          throw new Error(`Expected npm source: ${source}`);
        }
        return parsed;
      };

      expect(parseNpm("npm:@scope/pkg@1.2.3").pinned).toBe(true);
      expect(parseNpm("npm:@scope/pkg@^1.2.3").pinned).toBe(false);
      expect(parseNpm("npm:pkg").pinned).toBe(false);

      expect(
        (packageManager as unknown as PackageManagerInternals).parseSource(
          "git:github.com/user/repo@v1",
        ).type,
      ).toBe("git");
      expect(
        (packageManager as unknown as PackageManagerInternals).parseSource(
          "https://github.com/user/repo@v1",
        ).type,
      ).toBe("git");
      expect(
        (packageManager as unknown as PackageManagerInternals).parseSource(
          "git:git@github.com:user/repo@v1",
        ).type,
      ).toBe("git");
      expect(
        (packageManager as unknown as PackageManagerInternals).parseSource(
          "ssh://git@github.com/user/repo@v1",
        ).type,
      ).toBe("git");
      // git:// protocol URLs are a documented source scheme; the hosted-git-info
      // fallbacks must not swallow or mangle them (regression: unknown hosts
      // ended the parse in a refusal, known hosts gained a doubled-scheme repo).
      expect(
        (packageManager as unknown as PackageManagerInternals).parseSource(
          "git://github.com/user/repo@v1",
        ).type,
      ).toBe("git");
      const gitProtocol = (packageManager as unknown as PackageManagerInternals).parseSource(
        "git://localhost/user/repo@master",
      );
      expect(gitProtocol).toMatchObject({
        type: "git",
        repo: "git://localhost/user/repo",
        pinned: true,
      });

      expect(
        (packageManager as unknown as PackageManagerInternals).parseSource(
          "/absolute/path/to/package",
        ).type,
      ).toBe("local");
      expect(
        (packageManager as unknown as PackageManagerInternals).parseSource(
          "./relative/path/to/package",
        ).type,
      ).toBe("local");
      expect(
        (packageManager as unknown as PackageManagerInternals).parseSource(
          "../relative/path/to/package",
        ).type,
      ).toBe("local");
    });

    it("throws on an explicit git: source the parser rejects", () => {
      const internals = packageManager as unknown as PackageManagerInternals;
      expect(() => internals.parseSource("git:github.com/user/repo@--upload-pack=evil")).toThrow(
        "invalid git source",
      );
      expect(() => internals.parseSource("git:github.com/user/repo@../../escape")).toThrow(
        "invalid git source",
      );
    });

    it("throws on a rejected non-git-prefix spec instead of treating it as local", () => {
      const internals = packageManager as unknown as PackageManagerInternals;
      // github: shorthand is not a supported source form; it must not fall
      // through to a local install path.
      expect(() => internals.parseSource("github:user/repo")).toThrow("invalid git source");
      expect(() =>
        internals.parseSource("https://github.com/user/repo@--upload-pack=evil"),
      ).toThrow("invalid git source");
      expect(() =>
        internals.parseSource("ssh://git@github.com/user/repo@--upload-pack=evil"),
      ).toThrow("invalid git source");
    });

    it("should never parse dot-relative paths as git", () => {
      const dotSlash = (packageManager as unknown as PackageManagerInternals).parseSource(
        "./packages/agent-timers",
      );
      expect(dotSlash.type).toBe("local");
      if (dotSlash.type !== "local") throw new Error("Expected local source");
      expect(dotSlash.path).toBe("./packages/agent-timers");

      const dotDotSlash = (packageManager as unknown as PackageManagerInternals).parseSource(
        "../packages/agent-timers",
      );
      expect(dotDotSlash.type).toBe("local");
      if (dotDotSlash.type !== "local") throw new Error("Expected local source");
      expect(dotDotSlash.path).toBe("../packages/agent-timers");
    });
  });

  describe("npm install paths", () => {
    const parseNpm = (source: string) => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(source);
      if (parsed.type !== "npm") throw new Error(`Expected npm source: ${source}`);
      return parsed;
    };

    it("should reject npm names that escape the install root", () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;

      for (const spec of ["npm:../..", "npm:../../victim", "npm:..", "npm:@scope/../../victim"]) {
        for (const scope of ["user", "project", "temporary"] as const) {
          expect(() => managerWithInternals.getNpmInstallPath(parseNpm(spec), scope)).toThrow(
            "outside package install root",
          );
        }
      }
    });

    it("should refuse an escaping npm spec before the package manager runs", async () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const runCommandSpy = vi
        .spyOn(managerWithInternals, "runCommand")
        .mockResolvedValue(undefined);

      await expect(packageManager.install("npm:../../victim")).rejects.toThrow(
        "outside package install root",
      );
      expect(runCommandSpy).not.toHaveBeenCalled();
    });

    it("should still resolve ordinary and scoped npm names under node_modules", () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;

      expect(managerWithInternals.getNpmInstallPath(parseNpm("npm:left-pad@1.0.0"), "user")).toBe(
        join(agentDir, "npm", "node_modules", "left-pad"),
      );
      expect(managerWithInternals.getNpmInstallPath(parseNpm("npm:@scope/pkg"), "project")).toBe(
        join(tempDir, ".sypi", "npm", "node_modules", "@scope", "pkg"),
      );
    });
  });

  describe("git install paths", () => {
    it("should reject paths outside git install roots", () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const traversalSource = {
        type: "git" as const,
        repo: "git@evil.example:../../victim/repo",
        host: "evil.example",
        path: "../../victim/repo",
        pinned: false,
      };

      for (const scope of ["user", "project", "temporary"] as const) {
        expect(() => managerWithInternals.getGitInstallPath(traversalSource, scope)).toThrow(
          "outside package install root",
        );
      }
    });

    it.skipIf(process.platform === "win32")(
      "should refuse a symlinked checkout before git mutation",
      async () => {
        const source = "git:github.com/user/repo@v2";
        const targetDir = join(agentDir, "git", "github.com", "user", "repo");
        const outside = join(tempDir, "outside-repo");
        mkdirSync(dirname(targetDir), { recursive: true });
        mkdirSync(outside, { recursive: true });
        const sentinel = join(outside, "sentinel.txt");
        writeFileSync(sentinel, "untouched\n");
        symlinkSync(outside, targetDir, "dir");
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi
          .spyOn(managerWithInternals, "runCommand")
          .mockResolvedValue(undefined);

        await expect(packageManager.install(source)).rejects.toThrow(
          "outside package install root",
        );
        expect(runCommandSpy).not.toHaveBeenCalled();
        expect(readFileSync(sentinel, "utf8")).toBe("untouched\n");
      },
    );

    it.skipIf(process.platform === "win32")(
      "should refuse a symlinked checkout ancestor before cloning",
      async () => {
        const source = "git:github.com/user/repo";
        const gitRoot = join(agentDir, "git");
        const targetDir = join(gitRoot, "github.com", "user", "repo");
        const outside = join(tempDir, "outside-git");
        mkdirSync(gitRoot, { recursive: true });
        mkdirSync(outside, { recursive: true });
        symlinkSync(outside, join(gitRoot, "github.com"), "dir");
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi
          .spyOn(managerWithInternals, "runCommand")
          .mockResolvedValue(undefined);

        await expect(packageManager.install(source)).rejects.toThrow(
          "outside package install root",
        );
        expect(runCommandSpy).not.toHaveBeenCalled();
        expect(existsSync(targetDir)).toBe(false);
      },
    );

    it.skipIf(process.platform === "win32")(
      "should refuse a dangling checkout ancestor before cloning",
      async () => {
        const source = "git:github.com/user/repo";
        const gitRoot = join(agentDir, "git");
        const targetDir = join(gitRoot, "github.com", "user", "repo");
        const outsideBase = join(tempDir, "outside-git-base");
        const outsideTarget = join(outsideBase, "missing");
        mkdirSync(gitRoot, { recursive: true });
        mkdirSync(outsideBase, { recursive: true });
        symlinkSync(outsideTarget, join(gitRoot, "github.com"), "dir");
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi
          .spyOn(managerWithInternals, "runCommand")
          .mockResolvedValue(undefined);

        await expect(packageManager.install(source)).rejects.toThrow("unresolved symlink");
        expect(runCommandSpy).not.toHaveBeenCalled();
        expect(existsSync(outsideTarget)).toBe(false);
        expect(existsSync(targetDir)).toBe(false);
      },
    );

    it.skipIf(process.platform === "win32")(
      "should refuse a symlinked npm root before materialization",
      async () => {
        const npmRoot = join(agentDir, "npm");
        const outside = join(tempDir, "outside-npm");
        mkdirSync(outside, { recursive: true });
        symlinkSync(outside, npmRoot, "dir");
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi
          .spyOn(managerWithInternals, "runCommand")
          .mockResolvedValue(undefined);

        await expect(packageManager.install("npm:left-pad")).rejects.toThrow(
          "outside package install root",
        );
        expect(runCommandSpy).not.toHaveBeenCalled();
      },
    );

    it.skipIf(process.platform === "win32")(
      "should refuse a symlinked npm manifest before package-manager mutation",
      async () => {
        const npmRoot = join(agentDir, "npm");
        const outside = join(tempDir, "outside-package.json");
        mkdirSync(npmRoot, { recursive: true });
        writeFileSync(outside, '{"name":"sentinel"}\n');
        symlinkSync(outside, join(npmRoot, "package.json"));
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi
          .spyOn(managerWithInternals, "runCommand")
          .mockResolvedValue(undefined);

        await expect(packageManager.install("npm:left-pad")).rejects.toThrow(
          "outside package install root",
        );
        expect(runCommandSpy).not.toHaveBeenCalled();
        expect(readFileSync(outside, "utf8")).toBe('{"name":"sentinel"}\n');
      },
    );

    it.skipIf(process.platform === "win32")(
      "should refuse a symlinked npm modules directory before materialization",
      async () => {
        const npmRoot = join(agentDir, "npm");
        const outside = join(tempDir, "outside-node-modules");
        const sentinel = join(outside, "sentinel.txt");
        mkdirSync(npmRoot, { recursive: true });
        mkdirSync(outside, { recursive: true });
        writeFileSync(sentinel, "untouched\n");
        symlinkSync(outside, join(npmRoot, "node_modules"), "dir");
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi
          .spyOn(managerWithInternals, "runCommand")
          .mockResolvedValue(undefined);

        await expect(packageManager.install("npm:left-pad")).rejects.toThrow(
          "outside package install root",
        );
        expect(runCommandSpy).not.toHaveBeenCalled();
        expect(readFileSync(sentinel, "utf8")).toBe("untouched\n");
        expect(existsSync(join(npmRoot, "package.json"))).toBe(false);
      },
    );

    it.skipIf(process.platform === "win32")(
      "should refuse a symlinked npm modules directory before uninstall",
      async () => {
        const npmRoot = join(agentDir, "npm");
        const outside = join(tempDir, "outside-uninstall-modules");
        mkdirSync(npmRoot, { recursive: true });
        mkdirSync(outside, { recursive: true });
        symlinkSync(outside, join(npmRoot, "node_modules"), "dir");
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi
          .spyOn(managerWithInternals, "runCommand")
          .mockResolvedValue(undefined);

        await expect(packageManager.remove("npm:left-pad")).rejects.toThrow(
          "outside package install root",
        );
        expect(runCommandSpy).not.toHaveBeenCalled();
      },
    );
  });

  describe("temporary install paths", () => {
    it.skipIf(process.platform === "win32")(
      "should refuse a symlinked temporary extension root before materialization",
      async () => {
        const tempRoot = join(agentDir, "tmp", "extensions");
        const outside = join(tempDir, "outside-temp");
        mkdirSync(dirname(tempRoot), { recursive: true });
        mkdirSync(outside, { recursive: true });
        symlinkSync(outside, tempRoot, "dir");
        const managerWithInternals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi
          .spyOn(managerWithInternals, "runCommand")
          .mockResolvedValue(undefined);

        await expect(
          packageManager.resolveExtensionSources(["npm:left-pad"], {
            temporary: true,
            onMissing: async (request) => acceptMaterialization(request),
          }),
        ).rejects.toThrow("outside package install root");
        expect(runCommandSpy).not.toHaveBeenCalled();
        expect(existsSync(join(outside, "npm"))).toBe(false);
      },
    );

    it("should place temporary npm packages under the agent temp extension folder", () => {
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const source = managerWithInternals.parseSource("npm:left-pad");
      if (source.type !== "npm") {
        throw new Error("Expected npm source");
      }

      const installPath = managerWithInternals.getNpmInstallPath(source, "temporary");
      const tempRoot = join(agentDir, "tmp", "extensions");

      expect(pathEndsWith(installPath, "node_modules/left-pad")).toBe(true);
      expect(relative(tempRoot, installPath).startsWith("..")).toBe(false);
      expect(installPath.startsWith(join(tmpdir(), "pi-extensions"))).toBe(false);
      if (process.platform === "win32") {
        return;
      }
      expect(statSync(tempRoot).mode & 0o777).toBe(0o700);
    });
  });

  describe("settings source normalization", () => {
    it("persists and reloads a local theme-only package", async () => {
      const packageDir = join(tempDir, "theme-package");
      const themePath = join(packageDir, "themes", "midnight.json");
      mkdirSync(dirname(themePath), { recursive: true });
      writeFileSync(
        join(packageDir, "package.json"),
        JSON.stringify({ name: "theme-package", sypi: { themes: ["themes/*.json"] } }),
      );
      writeFileSync(themePath, "{}");

      await packageManager.installAndPersist("./theme-package");

      expect(settingsManager.getGlobalSettings().packages).toHaveLength(1);
      const reloaded = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });
      const resolved = await reloaded.resolve();
      expect(
        resolved.themes.some((resource) => resource.path === themePath && resource.enabled),
      ).toBe(true);
    });

    it("persists a relative project extension source against its settings base and reloads it", async () => {
      const projectDir = join(tempDir, "project");
      const extensionDir = join(projectDir, "local-extension");
      const extensionPath = join(extensionDir, "extensions", "index.ts");
      mkdirSync(join(extensionDir, "extensions"), { recursive: true });
      writeFileSync(
        join(extensionDir, "package.json"),
        JSON.stringify({
          sypi: { extensionApi: ">=0.4 <0.5", extensions: ["extensions/index.ts"] },
        }),
      );
      writeFileSync(extensionPath, "export default function() {}");

      const installer = new DefaultPackageManager({
        cwd: projectDir,
        agentDir,
        settingsManager,
      });
      await installer.installAndPersist("./local-extension", { local: true });

      const persisted = relative(join(projectDir, ".sypi"), extensionDir);
      expect(settingsManager.getProjectSettings().packages).toEqual([persisted]);

      const reloaded = new DefaultPackageManager({
        cwd: projectDir,
        agentDir,
        settingsManager,
      });
      const resolved = await reloaded.resolve();
      expect(
        resolved.extensions.some((resource) => resource.path === extensionPath && resource.enabled),
      ).toBe(true);
    });

    it.each([
      ["a malformed extension manifest", { sypi: { extensions: ["index.ts"] } }],
      [
        "an escaping manifest entry",
        { sypi: { extensionApi: "0.1", extensions: ["../outside.ts"] } },
      ],
      ["a legacy pi manifest", { pi: { extensionApi: "0.1", extensions: ["index.ts"] } }],
      [
        "a legacy sypiConfig manifest",
        { sypiConfig: { extensionApi: "0.1", extensions: ["index.ts"] } },
      ],
    ])("refuses %s before persisting its source", async (_label, packageJson) => {
      const extensionDir = join(tempDir, ".sypi", "untrusted-extension");
      mkdirSync(extensionDir, { recursive: true });
      writeFileSync(join(extensionDir, "package.json"), JSON.stringify(packageJson));
      writeFileSync(join(extensionDir, "index.ts"), "export default function() {}");
      const persisted = vi.spyOn(settingsManager, "setProjectPackages");

      await expect(
        packageManager.installAndPersist("./.sypi/untrusted-extension", { local: true }),
      ).rejects.toThrow("invalid sypi.extensionApi");

      expect(persisted).not.toHaveBeenCalled();
      expect(settingsManager.getProjectSettings().packages).toBeUndefined();
    });

    it("refuses a symlinked manifest entry outside its package root before persistence", async () => {
      const extensionDir = join(tempDir, ".sypi", "linked-extension");
      const outside = join(tempDir, "outside.ts");
      mkdirSync(extensionDir, { recursive: true });
      writeFileSync(outside, "export default function() {}");
      symlinkSync(outside, join(extensionDir, "index.ts"));
      writeFileSync(
        join(extensionDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.4 <0.5", extensions: ["index.ts"] } }),
      );
      const persisted = vi.spyOn(settingsManager, "setProjectPackages");

      await expect(
        packageManager.installAndPersist("./.sypi/linked-extension", { local: true }),
      ).rejects.toThrow("outside its package root");

      expect(persisted).not.toHaveBeenCalled();
    });

    it("refuses a symlinked theme entry outside its package root before persistence", async () => {
      const themeDir = join(tempDir, ".sypi", "linked-theme-package");
      const outside = join(tempDir, "outside-theme.json");
      mkdirSync(join(themeDir, "themes"), { recursive: true });
      writeFileSync(outside, "{}");
      symlinkSync(outside, join(themeDir, "themes", "outside.json"));
      writeFileSync(
        join(themeDir, "package.json"),
        JSON.stringify({ sypi: { themes: ["themes/*.json"] } }),
      );
      const persisted = vi.spyOn(settingsManager, "setProjectPackages");

      await expect(
        packageManager.installAndPersist("./.sypi/linked-theme-package", { local: true }),
      ).rejects.toThrow("outside its package root");

      expect(persisted).not.toHaveBeenCalled();
    });

    it("should store global local packages relative to agent settings base", () => {
      const pkgDir = join(tempDir, "packages", "local-global-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "index.ts"), "export default function() {}");

      const added = packageManager.addSourceToSettings("./packages/local-global-pkg");
      expect(added).toBe(true);

      const settings = settingsManager.getGlobalSettings();
      const rel = relative(agentDir, pkgDir);
      const expected = rel.startsWith(".") ? rel : `./${rel}`;
      expect(settings.packages?.[0]).toBe(expected);
    });

    it("should store project local packages relative to .sypi settings base", () => {
      const projectPkgDir = join(tempDir, "project-local-pkg");
      mkdirSync(join(projectPkgDir, "extensions"), { recursive: true });
      writeFileSync(join(projectPkgDir, "extensions", "index.ts"), "export default function() {}");

      const added = packageManager.addSourceToSettings("./project-local-pkg", { local: true });
      expect(added).toBe(true);

      const settings = settingsManager.getProjectSettings();
      const rel = relative(join(tempDir, ".sypi"), projectPkgDir);
      const expected = rel.startsWith(".") ? rel : `./${rel}`;
      expect(settings.packages?.[0]).toBe(expected);
    });

    it("should remove local package entries using equivalent path forms", () => {
      const pkgDir = join(tempDir, "remove-local-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "index.ts"), "export default function() {}");

      packageManager.addSourceToSettings("./remove-local-pkg");
      const removed = packageManager.removeSourceFromSettings(`${pkgDir}/`);
      expect(removed).toBe(true);
      expect(settingsManager.getGlobalSettings().packages ?? []).toHaveLength(0);
    });

    it("should return false when adding the same git source with the same ref", () => {
      const first = packageManager.addSourceToSettings("git:github.com/user/repo@v1");
      expect(first).toBe(true);

      const second = packageManager.addSourceToSettings("git:github.com/user/repo@v1");
      expect(second).toBe(false);
      expect(settingsManager.getGlobalSettings().packages).toEqual(["git:github.com/user/repo@v1"]);
    });

    it("should update the ref when adding the same git source with a different ref", () => {
      packageManager.addSourceToSettings("git:github.com/user/repo@v1");

      const updated = packageManager.addSourceToSettings("git:github.com/user/repo@v2");
      expect(updated).toBe(true);
      expect(settingsManager.getGlobalSettings().packages).toEqual(["git:github.com/user/repo@v2"]);
    });

    it("should preserve package filters when replacing a package source ref", () => {
      settingsManager.setPackages([
        {
          source: "git:github.com/user/repo@v1",
          extensions: ["extensions/main.ts"],
          skills: [],
          prompts: ["prompts/review.md"],
          themes: ["themes/dark.json"],
        },
      ]);

      const updated = packageManager.addSourceToSettings("git:github.com/user/repo@v2");
      expect(updated).toBe(true);
      expect(settingsManager.getGlobalSettings().packages).toEqual([
        {
          source: "git:github.com/user/repo@v2",
          extensions: ["extensions/main.ts"],
          skills: [],
          prompts: ["prompts/review.md"],
          themes: ["themes/dark.json"],
        },
      ]);
    });
  });

  describe("HTTPS git URL parsing (old behavior)", () => {
    it("should parse HTTPS GitHub URLs correctly", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "https://github.com/user/repo",
      );
      expect(parsed.type).toBe("git");
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.host).toBe("github.com");
      expect(parsed.path).toBe("user/repo");
      expect(parsed.pinned).toBe(false);
    });

    it("should parse HTTPS URLs with git: prefix", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "git:https://github.com/user/repo",
      );
      expect(parsed.type).toBe("git");
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.host).toBe("github.com");
      expect(parsed.path).toBe("user/repo");
    });

    it("should parse HTTPS URLs with ref", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "https://github.com/user/repo@v1.2.3",
      );
      expect(parsed.type).toBe("git");
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.host).toBe("github.com");
      expect(parsed.path).toBe("user/repo");
      expect(parsed.ref).toBe("v1.2.3");
      expect(parsed.pinned).toBe(true);
    });

    it("should parse host/path shorthand only with git: prefix", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "git:github.com/user/repo",
      );
      expect(parsed.type).toBe("git");
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.host).toBe("github.com");
      expect(parsed.path).toBe("user/repo");
    });

    it("should treat host/path shorthand as local without git: prefix", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "github.com/user/repo",
      );
      expect(parsed.type).toBe("local");
    });

    it("should parse HTTPS URLs with .git suffix", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "https://github.com/user/repo.git",
      );
      expect(parsed.type).toBe("git");
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.host).toBe("github.com");
      expect(parsed.path).toBe("user/repo");
    });

    it("should parse GitLab HTTPS URLs", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "https://gitlab.com/user/repo",
      );
      expect(parsed.type).toBe("git");
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.host).toBe("gitlab.com");
      expect(parsed.path).toBe("user/repo");
    });

    it("should parse Bitbucket HTTPS URLs", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "https://bitbucket.org/user/repo",
      );
      expect(parsed.type).toBe("git");
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.host).toBe("bitbucket.org");
      expect(parsed.path).toBe("user/repo");
    });

    it("should parse Codeberg HTTPS URLs", async () => {
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "https://codeberg.org/user/repo",
      );
      expect(parsed.type).toBe("git");
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.host).toBe("codeberg.org");
      expect(parsed.path).toBe("user/repo");
    });

    it("should generate correct package identity for protocol and git:-prefixed URLs", async () => {
      const identity1 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        "https://github.com/user/repo",
      );
      const identity2 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        "https://github.com/user/repo@v1.0.0",
      );
      const identity3 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        "git:github.com/user/repo",
      );
      const identity4 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        "https://github.com/user/repo.git",
      );

      // All should have the same identity (normalized)
      expect(identity1).toBe("git:github.com/user/repo");
      expect(identity2).toBe("git:github.com/user/repo");
      expect(identity3).toBe("git:github.com/user/repo");
      expect(identity4).toBe("git:github.com/user/repo");
    });

    it("should deduplicate git URLs with different supported formats", async () => {
      const pkgDir = join(tempDir, "https-dedup-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "test.ts"), "export default function() {}");

      settingsManager.setPackages([
        "https://github.com/user/repo",
        "git:github.com/user/repo",
        "https://github.com/user/repo.git",
      ]);

      // URL spelling must not change the derived package identity: the three
      // forms below name one repository and must dedupe to one entry.
      const id1 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        "https://github.com/user/repo",
      );
      const id2 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        "git:github.com/user/repo",
      );
      const id3 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        "https://github.com/user/repo.git",
      );

      expect(id1).toBe(id2);
      expect(id2).toBe(id3);
    });

    it("should handle HTTPS URLs with refs in resolve", async () => {
      // This tests that the ref is properly extracted and stored
      const parsed = (packageManager as unknown as PackageManagerInternals).parseSource(
        "https://github.com/user/repo@main",
      );
      if (parsed.type !== "git") throw new Error("Expected git source");
      expect(parsed.ref).toBe("main");
      expect(parsed.pinned).toBe(true);

      const parsed2 = (packageManager as unknown as PackageManagerInternals).parseSource(
        "https://github.com/user/repo@feature/branch",
      );
      if (parsed2.type !== "git") throw new Error("Expected git source");
      expect(parsed2.ref).toBe("feature/branch");
    });
  });

  describe("pattern filtering in top-level arrays", () => {
    it("should filter themes with glob patterns", async () => {
      const themesDir = join(agentDir, "themes");
      mkdirSync(themesDir, { recursive: true });
      writeFileSync(join(themesDir, "dark.json"), "{}");
      writeFileSync(join(themesDir, "light.json"), "{}");
      writeFileSync(join(themesDir, "funky.json"), "{}");

      settingsManager.setThemePaths(["themes", "!funky.json"]);

      const result = await packageManager.resolve();
      expect(result.themes.some((r) => isEnabled(r, "dark.json"))).toBe(true);
      expect(result.themes.some((r) => isEnabled(r, "light.json"))).toBe(true);
      expect(result.themes.some((r) => isDisabled(r, "funky.json"))).toBe(true);
    });

    it("should filter prompts with exclusion pattern", async () => {
      const promptsDir = join(agentDir, "prompts");
      mkdirSync(promptsDir, { recursive: true });
      writeFileSync(join(promptsDir, "review.md"), "Review code");
      writeFileSync(join(promptsDir, "explain.md"), "Explain code");

      settingsManager.setPromptTemplatePaths(["prompts", "!explain.md"]);

      const result = await packageManager.resolve();
      expect(result.prompts.some((r) => isEnabled(r, "review.md"))).toBe(true);
      expect(result.prompts.some((r) => isDisabled(r, "explain.md"))).toBe(true);
    });

    it("should filter skills with exclusion pattern", async () => {
      const skillsDir = join(agentDir, "skills");
      mkdirSync(join(skillsDir, "good-skill"), { recursive: true });
      mkdirSync(join(skillsDir, "bad-skill"), { recursive: true });
      writeFileSync(
        join(skillsDir, "good-skill", "SKILL.md"),
        "---\nname: good-skill\ndescription: Good\n---\nContent",
      );
      writeFileSync(
        join(skillsDir, "bad-skill", "SKILL.md"),
        "---\nname: bad-skill\ndescription: Bad\n---\nContent",
      );

      settingsManager.setSkillPaths(["skills", "!**/bad-skill"]);

      const result = await packageManager.resolve();
      expect(result.skills.some((r) => isEnabled(r, "good-skill", "includes"))).toBe(true);
      expect(result.skills.some((r) => isDisabled(r, "bad-skill", "includes"))).toBe(true);
    });

    it("should not auto-discover extension directories", async () => {
      const extDir = join(agentDir, "extensions");
      mkdirSync(extDir, { recursive: true });
      const extPath = join(extDir, "my-ext.ts");
      writeFileSync(extPath, "export default function() {}");

      const result = await packageManager.resolve();
      expect(result.extensions.some((r) => r.path === extPath)).toBe(false);
    });
  });

  describe("pattern filtering in sypi manifest", () => {
    it("should support glob patterns in manifest extensions", async () => {
      const pkgDir = join(tempDir, "manifest-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      mkdirSync(join(pkgDir, "node_modules/dep/extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "local.ts"), "export default function() {}");
      writeFileSync(
        join(pkgDir, "node_modules/dep/extensions", "remote.ts"),
        "export default function() {}",
      );
      writeFileSync(
        join(pkgDir, "node_modules/dep/extensions", "skip.ts"),
        "export default function() {}",
      );
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({
          name: "manifest-pkg",
          sypi: {
            extensionApi: "0.1",
            extensions: ["extensions", "node_modules/dep/extensions", "!**/skip.ts"],
          },
        }),
      );

      const result = await packageManager.resolveExtensionSources([pkgDir]);
      expect(result.extensions.some((r) => isEnabled(r, "local.ts"))).toBe(true);
      expect(result.extensions.some((r) => isEnabled(r, "remote.ts"))).toBe(true);
      expect(result.extensions.some((r) => pathEndsWith(r.path, "skip.ts"))).toBe(false);
    });

    it("should support glob patterns in manifest skills", async () => {
      const pkgDir = join(tempDir, "skill-manifest-pkg");
      mkdirSync(join(pkgDir, "skills/good-skill"), { recursive: true });
      mkdirSync(join(pkgDir, "skills/bad-skill"), { recursive: true });
      writeFileSync(
        join(pkgDir, "skills/good-skill", "SKILL.md"),
        "---\nname: good-skill\ndescription: Good\n---\nContent",
      );
      writeFileSync(
        join(pkgDir, "skills/bad-skill", "SKILL.md"),
        "---\nname: bad-skill\ndescription: Bad\n---\nContent",
      );
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({
          name: "skill-manifest-pkg",
          sypi: {
            skills: ["skills", "!**/bad-skill"],
          },
        }),
      );

      const result = await packageManager.resolveExtensionSources([pkgDir]);
      expect(result.skills.some((r) => isEnabled(r, "good-skill", "includes"))).toBe(true);
      expect(result.skills.some((r) => r.path.includes("bad-skill"))).toBe(false);
    });

    it("should expand positive glob manifest entries before collecting skills", async () => {
      const pkgDir = join(tempDir, "skill-manifest-glob-pkg");
      mkdirSync(join(pkgDir, "plugins/pdf-to-markdown/skills/pdf-to-markdown"), {
        recursive: true,
      });
      mkdirSync(join(pkgDir, "plugins/nutrient-dws/skills/document-processor-api"), {
        recursive: true,
      });
      writeFileSync(
        join(pkgDir, "plugins/pdf-to-markdown/skills/pdf-to-markdown", "SKILL.md"),
        "---\nname: pdf-to-markdown\ndescription: PDF to Markdown\n---\nContent",
      );
      writeFileSync(
        join(pkgDir, "plugins/nutrient-dws/skills/document-processor-api", "SKILL.md"),
        "---\nname: document-processor-api\ndescription: DWS\n---\nContent",
      );
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({
          name: "skill-manifest-glob-pkg",
          sypi: {
            skills: ["./plugins/*/skills"],
          },
        }),
      );

      const result = await packageManager.resolveExtensionSources([pkgDir]);
      expect(result.skills.some((r) => isEnabled(r, "pdf-to-markdown", "includes"))).toBe(true);
      expect(result.skills.some((r) => isEnabled(r, "document-processor-api", "includes"))).toBe(
        true,
      );
    });
  });

  describe("pattern filtering in package filters", () => {
    it("should apply user filters on top of manifest filters (not replace)", async () => {
      // Manifest excludes baz.ts, user excludes bar.ts
      // Result should exclude BOTH
      const pkgDir = join(tempDir, "layered-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "foo.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "bar.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "baz.ts"), "export default function() {}");
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({
          name: "layered-pkg",
          sypi: {
            extensionApi: "0.1",
            extensions: ["extensions", "!**/baz.ts"],
          },
        }),
      );

      // User filter adds exclusion for bar.ts
      settingsManager.setPackages([
        {
          source: pkgDir,
          extensions: ["!**/bar.ts"],
          skills: [],
          prompts: [],
          themes: [],
        },
      ]);

      const result = await packageManager.resolve();
      // foo.ts should be included (not excluded by anyone)
      expect(result.extensions.some((r) => isEnabled(r, "foo.ts"))).toBe(true);
      // bar.ts should be excluded (by user)
      expect(result.extensions.some((r) => isDisabled(r, "bar.ts"))).toBe(true);
      // baz.ts should be excluded (by manifest)
      expect(result.extensions.some((r) => pathEndsWith(r.path, "baz.ts"))).toBe(false);
    });

    it("should exclude extensions from package with ! pattern", async () => {
      const pkgDir = join(tempDir, "pattern-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "foo.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "bar.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "baz.ts"), "export default function() {}");

      settingsManager.setPackages([
        {
          source: pkgDir,
          extensions: ["!**/baz.ts"],
          skills: [],
          prompts: [],
          themes: [],
        },
      ]);

      const result = await packageManager.resolve();
      expect(result.extensions.some((r) => isEnabled(r, "foo.ts"))).toBe(true);
      expect(result.extensions.some((r) => isEnabled(r, "bar.ts"))).toBe(true);
      expect(result.extensions.some((r) => isDisabled(r, "baz.ts"))).toBe(true);
    });

    it("should filter themes from package", async () => {
      const pkgDir = join(tempDir, "theme-pkg");
      mkdirSync(join(pkgDir, "themes"), { recursive: true });
      writeFileSync(join(pkgDir, "themes", "nice.json"), "{}");
      writeFileSync(join(pkgDir, "themes", "ugly.json"), "{}");

      settingsManager.setPackages([
        {
          source: pkgDir,
          extensions: [],
          skills: [],
          prompts: [],
          themes: ["!ugly.json"],
        },
      ]);

      const result = await packageManager.resolve();
      expect(result.themes.some((r) => isEnabled(r, "nice.json"))).toBe(true);
      expect(result.themes.some((r) => isDisabled(r, "ugly.json"))).toBe(true);
    });

    it("should combine include and exclude patterns", async () => {
      const pkgDir = join(tempDir, "combo-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "alpha.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "beta.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "gamma.ts"), "export default function() {}");

      settingsManager.setPackages([
        {
          source: pkgDir,
          extensions: ["**/alpha.ts", "**/beta.ts", "!**/beta.ts"],
          skills: [],
          prompts: [],
          themes: [],
        },
      ]);

      const result = await packageManager.resolve();
      expect(result.extensions.some((r) => isEnabled(r, "alpha.ts"))).toBe(true);
      expect(result.extensions.some((r) => isDisabled(r, "beta.ts"))).toBe(true);
      expect(result.extensions.some((r) => isDisabled(r, "gamma.ts"))).toBe(true);
    });

    it("should work with direct paths (no patterns)", async () => {
      const pkgDir = join(tempDir, "direct-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "one.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "two.ts"), "export default function() {}");

      settingsManager.setPackages([
        {
          source: pkgDir,
          extensions: ["extensions/one.ts"],
          skills: [],
          prompts: [],
          themes: [],
        },
      ]);

      const result = await packageManager.resolve();
      expect(result.extensions.some((r) => isEnabled(r, "one.ts"))).toBe(true);
      expect(result.extensions.some((r) => isDisabled(r, "two.ts"))).toBe(true);
    });

    it("should resolve autoload-disabled project package entries as deltas over global packages", async () => {
      const pkgDir = join(agentDir, "npm", "node_modules", "pi-tools");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({ name: "pi-tools", version: "1.0.0" }),
      );
      writeFileSync(join(pkgDir, "extensions", "foo.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "bar.ts"), "export default function() {}");
      settingsManager.setPackages(["npm:pi-tools"]);
      settingsManager.setProjectPackages([
        { source: "npm:pi-tools", autoload: false, extensions: ["-extensions/foo.ts"] },
      ]);
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockRejectedValue(new Error("unexpected install"));

      const result = await packageManager.resolve();
      const states = Object.fromEntries(
        result.extensions.map((resource) => [
          resource.path,
          { enabled: resource.enabled, scope: resource.metadata.scope },
        ]),
      );
      expect(runCommandSpy).not.toHaveBeenCalled();
      expect(states[join(pkgDir, "extensions", "foo.ts")]).toEqual({
        enabled: false,
        scope: "project",
      });
      expect(states[join(pkgDir, "extensions", "bar.ts")]).toEqual({
        enabled: true,
        scope: "user",
      });
    });

    it("should resolve autoload-disabled package entries as positive-only without a global package", async () => {
      vi.stubEnv("HOME", tempDir);
      const pkgDir = join(tempDir, "positive-only-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      mkdirSync(join(pkgDir, "skills", "foo"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "foo.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "bar.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "skills", "foo", "SKILL.md"), "# Foo\n");
      settingsManager.setProjectPackages([
        {
          source: relative(join(tempDir, ".sypi"), pkgDir),
          autoload: false,
          extensions: ["+extensions/foo.ts"],
        },
      ]);

      const result = await packageManager.resolve();

      expect(result.extensions.map((resource) => resource.path)).toEqual([
        join(pkgDir, "extensions", "foo.ts"),
      ]);
      expect(result.skills).toEqual([]);
    });
  });

  describe("force-include patterns", () => {
    it("should force-include overrides exclude in package filters", async () => {
      const pkgDir = join(tempDir, "force-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "alpha.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "beta.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "gamma.ts"), "export default function() {}");

      settingsManager.setPackages([
        {
          source: pkgDir,
          extensions: ["!**/*.ts", "+extensions/beta.ts"],
          skills: [],
          prompts: [],
          themes: [],
        },
      ]);

      const result = await packageManager.resolve();
      expect(result.extensions.some((r) => isDisabled(r, "alpha.ts"))).toBe(true);
      expect(result.extensions.some((r) => isEnabled(r, "beta.ts"))).toBe(true);
      expect(result.extensions.some((r) => isDisabled(r, "gamma.ts"))).toBe(true);
    });

    it("should force-include multiple resources", async () => {
      const pkgDir = join(tempDir, "multi-force-pkg");
      mkdirSync(join(pkgDir, "skills/skill-a"), { recursive: true });
      mkdirSync(join(pkgDir, "skills/skill-b"), { recursive: true });
      mkdirSync(join(pkgDir, "skills/skill-c"), { recursive: true });
      writeFileSync(
        join(pkgDir, "skills/skill-a", "SKILL.md"),
        "---\nname: skill-a\ndescription: A\n---\nContent",
      );
      writeFileSync(
        join(pkgDir, "skills/skill-b", "SKILL.md"),
        "---\nname: skill-b\ndescription: B\n---\nContent",
      );
      writeFileSync(
        join(pkgDir, "skills/skill-c", "SKILL.md"),
        "---\nname: skill-c\ndescription: C\n---\nContent",
      );

      settingsManager.setPackages([
        {
          source: pkgDir,
          extensions: [],
          skills: ["!**/*", "+skills/skill-a", "+skills/skill-c"],
          prompts: [],
          themes: [],
        },
      ]);

      const result = await packageManager.resolve();
      expect(result.skills.some((r) => isEnabled(r, "skill-a", "includes"))).toBe(true);
      expect(result.skills.some((r) => isDisabled(r, "skill-b", "includes"))).toBe(true);
      expect(result.skills.some((r) => isEnabled(r, "skill-c", "includes"))).toBe(true);
    });

    it("should handle force-include in manifest patterns", async () => {
      const pkgDir = join(tempDir, "manifest-force-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "one.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "two.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "three.ts"), "export default function() {}");
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify({
          name: "manifest-force-pkg",
          sypi: {
            extensionApi: "0.1",
            extensions: ["extensions", "!**/two.ts", "+extensions/two.ts"],
          },
        }),
      );

      const result = await packageManager.resolveExtensionSources([pkgDir]);
      expect(result.extensions.some((r) => isEnabled(r, "one.ts"))).toBe(true);
      expect(result.extensions.some((r) => isEnabled(r, "two.ts"))).toBe(true);
      expect(result.extensions.some((r) => isEnabled(r, "three.ts"))).toBe(true);
    });

    it("should force-include themes", async () => {
      const themesDir = join(agentDir, "themes");
      mkdirSync(themesDir, { recursive: true });
      writeFileSync(join(themesDir, "dark.json"), "{}");
      writeFileSync(join(themesDir, "light.json"), "{}");
      writeFileSync(join(themesDir, "special.json"), "{}");

      settingsManager.setThemePaths(["themes", "!themes/*.json", "+themes/special.json"]);

      const result = await packageManager.resolve();
      expect(result.themes.some((r) => isDisabled(r, "dark.json"))).toBe(true);
      expect(result.themes.some((r) => isDisabled(r, "light.json"))).toBe(true);
      expect(result.themes.some((r) => isEnabled(r, "special.json"))).toBe(true);
    });

    it("should force-include prompts", async () => {
      const promptsDir = join(agentDir, "prompts");
      mkdirSync(promptsDir, { recursive: true });
      writeFileSync(join(promptsDir, "review.md"), "Review");
      writeFileSync(join(promptsDir, "explain.md"), "Explain");
      writeFileSync(join(promptsDir, "debug.md"), "Debug");

      settingsManager.setPromptTemplatePaths(["prompts", "!prompts/*.md", "+prompts/debug.md"]);

      const result = await packageManager.resolve();
      expect(result.prompts.some((r) => isDisabled(r, "review.md"))).toBe(true);
      expect(result.prompts.some((r) => isDisabled(r, "explain.md"))).toBe(true);
      expect(result.prompts.some((r) => isEnabled(r, "debug.md"))).toBe(true);
    });
  });

  describe("force-exclude patterns", () => {
    it("should force-exclude in package filters", async () => {
      const pkgDir = join(tempDir, "force-exclude-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "alpha.ts"), "export default function() {}");
      writeFileSync(join(pkgDir, "extensions", "beta.ts"), "export default function() {}");

      settingsManager.setPackages([
        {
          source: pkgDir,
          extensions: ["extensions/*.ts", "+extensions/alpha.ts", "-extensions/alpha.ts"],
          skills: [],
          prompts: [],
          themes: [],
        },
      ]);

      const result = await packageManager.resolve();
      expect(result.extensions.some((r) => isDisabled(r, "alpha.ts"))).toBe(true);
      expect(result.extensions.some((r) => isEnabled(r, "beta.ts"))).toBe(true);
    });
  });

  describe("package deduplication", () => {
    it("should dedupe same local package in global and project (project wins)", async () => {
      const pkgDir = join(tempDir, "shared-pkg");
      mkdirSync(join(pkgDir, "extensions"), { recursive: true });
      writeFileSync(join(pkgDir, "extensions", "shared.ts"), "export default function() {}");

      // Same package in both global and project
      settingsManager.setPackages([pkgDir]); // global
      settingsManager.setProjectPackages([pkgDir]); // project

      const globalSettings = settingsManager.getGlobalSettings();
      const projectSettings = settingsManager.getProjectSettings();
      expect(globalSettings.packages).toEqual([pkgDir]);
      expect(projectSettings.packages).toEqual([pkgDir]);

      const result = await packageManager.resolve();
      // Should only appear once (deduped), with project scope
      const sharedPaths = result.extensions.filter((r) => r.path.includes("shared-pkg"));
      expect(sharedPaths.length).toBe(1);
      expect(sharedPaths[0].metadata.scope).toBe("project");
    });

    it("should keep both if different packages", async () => {
      const pkg1Dir = join(tempDir, "pkg1");
      const pkg2Dir = join(tempDir, "pkg2");
      mkdirSync(join(pkg1Dir, "extensions"), { recursive: true });
      mkdirSync(join(pkg2Dir, "extensions"), { recursive: true });
      writeFileSync(join(pkg1Dir, "extensions", "from-pkg1.ts"), "export default function() {}");
      writeFileSync(join(pkg2Dir, "extensions", "from-pkg2.ts"), "export default function() {}");

      settingsManager.setPackages([pkg1Dir]); // global
      settingsManager.setProjectPackages([pkg2Dir]); // project

      const result = await packageManager.resolve();
      expect(result.extensions.some((r) => r.path.includes("pkg1"))).toBe(true);
      expect(result.extensions.some((r) => r.path.includes("pkg2"))).toBe(true);
    });

    it("should dedupe SSH and HTTPS URLs for same repo", async () => {
      // Same repository, different URL formats
      const httpsUrl = "https://github.com/user/repo";
      const sshUrl = "git:git@github.com:user/repo";

      const httpsIdentity = (
        packageManager as unknown as PackageManagerInternals
      ).getPackageIdentity(httpsUrl);
      const sshIdentity = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        sshUrl,
      );

      // Both should resolve to the same identity
      expect(httpsIdentity).toBe("git:github.com/user/repo");
      expect(sshIdentity).toBe("git:github.com/user/repo");
      expect(httpsIdentity).toBe(sshIdentity);
    });

    it("should dedupe SSH and HTTPS with refs", async () => {
      const httpsUrl = "https://github.com/user/repo@v1.0.0";
      const sshUrl = "git:git@github.com:user/repo@v1.0.0";

      const httpsIdentity = (
        packageManager as unknown as PackageManagerInternals
      ).getPackageIdentity(httpsUrl);
      const sshIdentity = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        sshUrl,
      );

      // Identity should ignore ref (version)
      expect(httpsIdentity).toBe("git:github.com/user/repo");
      expect(sshIdentity).toBe("git:github.com/user/repo");
      expect(httpsIdentity).toBe(sshIdentity);
    });

    it("should dedupe SSH URL with ssh:// protocol and git@ format", async () => {
      const sshProtocol = "ssh://git@github.com/user/repo";
      const gitAt = "git:git@github.com:user/repo";

      const sshProtocolIdentity = (
        packageManager as unknown as PackageManagerInternals
      ).getPackageIdentity(sshProtocol);
      const gitAtIdentity = (
        packageManager as unknown as PackageManagerInternals
      ).getPackageIdentity(gitAt);

      // Both SSH formats should resolve to same identity
      expect(sshProtocolIdentity).toBe("git:github.com/user/repo");
      expect(gitAtIdentity).toBe("git:github.com/user/repo");
      expect(sshProtocolIdentity).toBe(gitAtIdentity);
    });

    it("should dedupe all supported URL formats for same repo", async () => {
      const urls = [
        "https://github.com/user/repo",
        "https://github.com/user/repo.git",
        "ssh://git@github.com/user/repo",
        "git:https://github.com/user/repo",
        "git:github.com/user/repo",
        "git:git@github.com:user/repo",
        "git:git@github.com:user/repo.git",
      ];

      const identities = urls.map((url) =>
        (packageManager as unknown as PackageManagerInternals).getPackageIdentity(url),
      );

      // All should produce the same identity
      const uniqueIdentities = [...new Set(identities)];
      expect(uniqueIdentities.length).toBe(1);
      expect(uniqueIdentities[0]).toBe("git:github.com/user/repo");
    });

    it("should keep different repos separate (HTTPS vs SSH)", async () => {
      const repo1Https = "https://github.com/user/repo1";
      const repo2Ssh = "git:git@github.com:user/repo2";

      const id1 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        repo1Https,
      );
      const id2 = (packageManager as unknown as PackageManagerInternals).getPackageIdentity(
        repo2Ssh,
      );

      // Different repos should have different identities
      expect(id1).toBe("git:github.com/user/repo1");
      expect(id2).toBe("git:github.com/user/repo2");
      expect(id1).not.toBe(id2);
    });
  });

  describe("multi-file extension discovery (issue #1102)", () => {
    it("should only load index.ts from subdirectories, not helper modules", async () => {
      // Regression test: packages with multi-file extensions in subdirectories
      // should only load the index.ts entry point, not helper modules like agents.ts
      const pkgDir = join(tempDir, "multifile-pkg");
      mkdirSync(join(pkgDir, "extensions", "subagent"), { recursive: true });

      // Main entry point
      writeFileSync(
        join(pkgDir, "extensions", "subagent", "index.ts"),
        `import { helper } from "./agents.ts";
export default function(api) { api.registerTool({ name: "test", description: "test", execute: async () => helper() }); }`,
      );
      // Helper module (should NOT be loaded as standalone extension)
      writeFileSync(
        join(pkgDir, "extensions", "subagent", "agents.ts"),
        `export function helper() { return "helper"; }`,
      );
      // Top-level extension file (should be loaded)
      writeFileSync(join(pkgDir, "extensions", "standalone.ts"), "export default function(api) {}");

      const result = await packageManager.resolveExtensionSources([pkgDir]);

      // Should find the index.ts and standalone.ts
      expect(
        result.extensions.some((r) => pathEndsWith(r.path, "subagent/index.ts") && r.enabled),
      ).toBe(true);
      expect(
        result.extensions.some((r) => pathEndsWith(r.path, "standalone.ts") && r.enabled),
      ).toBe(true);

      // Should NOT find agents.ts as a standalone extension
      expect(result.extensions.some((r) => pathEndsWith(r.path, "agents.ts"))).toBe(false);
    });

    it("should respect package.json sypi.extensions manifest in subdirectories", async () => {
      const pkgDir = join(tempDir, "manifest-subdir-pkg");
      mkdirSync(join(pkgDir, "extensions", "custom"), { recursive: true });

      // Subdirectory with its own manifest
      writeFileSync(
        join(pkgDir, "extensions", "custom", "package.json"),
        JSON.stringify({
          sypi: {
            extensionApi: "0.1",
            extensions: ["./main.ts"],
          },
        }),
      );
      writeFileSync(
        join(pkgDir, "extensions", "custom", "main.ts"),
        "export default function(api) {}",
      );
      writeFileSync(join(pkgDir, "extensions", "custom", "utils.ts"), "export const util = 1;");

      const result = await packageManager.resolveExtensionSources([pkgDir]);

      // Should find main.ts declared in manifest
      expect(
        result.extensions.some((r) => pathEndsWith(r.path, "custom/main.ts") && r.enabled),
      ).toBe(true);

      // Should NOT find utils.ts (not declared in manifest)
      expect(result.extensions.some((r) => pathEndsWith(r.path, "utils.ts"))).toBe(false);
    });

    it("should handle mixed top-level files and subdirectories", async () => {
      const pkgDir = join(tempDir, "mixed-pkg");
      mkdirSync(join(pkgDir, "extensions", "complex"), { recursive: true });

      // Top-level extension
      writeFileSync(join(pkgDir, "extensions", "simple.ts"), "export default function(api) {}");

      // Subdirectory with index.ts + helpers
      writeFileSync(
        join(pkgDir, "extensions", "complex", "index.ts"),
        "import { a } from './a.ts'; export default function(api) {}",
      );
      writeFileSync(join(pkgDir, "extensions", "complex", "a.ts"), "export const a = 1;");
      writeFileSync(join(pkgDir, "extensions", "complex", "b.ts"), "export const b = 2;");

      const result = await packageManager.resolveExtensionSources([pkgDir]);

      // Should find simple.ts and complex/index.ts
      expect(result.extensions.some((r) => pathEndsWith(r.path, "simple.ts") && r.enabled)).toBe(
        true,
      );
      expect(
        result.extensions.some((r) => pathEndsWith(r.path, "complex/index.ts") && r.enabled),
      ).toBe(true);

      // Should NOT find helper modules
      expect(result.extensions.some((r) => pathEndsWith(r.path, "complex/a.ts"))).toBe(false);
      expect(result.extensions.some((r) => pathEndsWith(r.path, "complex/b.ts"))).toBe(false);

      // Total should be exactly 2
      expect(result.extensions.filter((r) => r.enabled).length).toBe(2);
    });

    it("should skip subdirectories without index.ts or manifest", async () => {
      const pkgDir = join(tempDir, "no-entry-pkg");
      mkdirSync(join(pkgDir, "extensions", "broken"), { recursive: true });

      // Subdirectory with no index.ts and no manifest
      writeFileSync(join(pkgDir, "extensions", "broken", "helper.ts"), "export const x = 1;");
      writeFileSync(join(pkgDir, "extensions", "broken", "another.ts"), "export const y = 2;");

      // Valid top-level extension
      writeFileSync(join(pkgDir, "extensions", "valid.ts"), "export default function(api) {}");

      const result = await packageManager.resolveExtensionSources([pkgDir]);

      // Should only find the valid top-level extension
      expect(result.extensions.some((r) => pathEndsWith(r.path, "valid.ts") && r.enabled)).toBe(
        true,
      );
      expect(result.extensions.filter((r) => r.enabled).length).toBe(1);
    });
  });

  describe("offline mode and network timeouts", () => {
    it("should update npm range packages using the configured spec", async () => {
      const installedPath = join(tempDir, ".sypi", "npm", "node_modules", "example");
      mkdirSync(installedPath, { recursive: true });
      writeFileSync(
        join(installedPath, "package.json"),
        JSON.stringify({ name: "example", version: "1.0.0" }),
      );
      settingsManager.setProjectPackages(["npm:example@^1.0.0"]);

      const runCommandCaptureSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommandCapture")
        .mockResolvedValue('["1.0.0","1.2.0"]');
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.update("npm:example");

      expect(runCommandCaptureSpy).toHaveBeenCalledWith(
        "npm",
        ["view", "example@^1.0.0", "version", "--json"],
        expect.objectContaining({ cwd: tempDir, timeoutMs: expect.any(Number) }),
      );
      expect(runCommandSpy).toHaveBeenCalledWith(
        "npm",
        [
          "install",
          "example@^1.0.0",
          "--prefix",
          join(tempDir, ".sypi", "npm"),
          "--legacy-peer-deps",
        ],
        undefined,
      );
    });

    it("should skip project npm update when installed version matches latest", async () => {
      const installedPath = join(tempDir, ".sypi", "npm", "node_modules", "example");
      mkdirSync(installedPath, { recursive: true });
      writeFileSync(
        join(installedPath, "package.json"),
        JSON.stringify({ name: "example", version: "1.3.1" }),
      );
      settingsManager.setProjectPackages(["npm:example@^1.0.0"]);

      const runCommandCaptureSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommandCapture")
        .mockResolvedValue('["1.0.0","1.3.1","1.0.2"]');
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockResolvedValue(undefined);

      await packageManager.update("npm:example");

      expect(runCommandCaptureSpy).toHaveBeenCalledWith(
        "npm",
        ["view", "example@^1.0.0", "version", "--json"],
        expect.objectContaining({ cwd: tempDir, timeoutMs: expect.any(Number) }),
      );
      expect(runCommandSpy).not.toHaveBeenCalled();
    });

    it("does not resolve a global npm package as SyPi user state", () => {
      const legacyRoot = join(tempDir, "legacy-global", "node_modules");
      const legacyPath = join(legacyRoot, "legacy-pkg");
      const managedPath = join(agentDir, "npm", "node_modules", "legacy-pkg");
      mkdirSync(legacyPath, { recursive: true });
      writeFileSync(
        join(legacyPath, "package.json"),
        JSON.stringify({ name: "legacy-pkg", version: "1.0.0" }),
      );
      settingsManager.setPackages(["npm:legacy-pkg"]);

      expect(existsSync(managedPath)).toBe(false);
      expect(packageManager.getInstalledPath("npm:legacy-pkg", "user")).toBeUndefined();
      expect(existsSync(legacyPath)).toBe(true);
    });

    it("should batch npm updates per scope and run git updates in parallel while skipping pinned npm and current packages", async () => {
      const userOldPath = join(agentDir, "npm", "node_modules", "user-old");
      const userCurrentPath = join(agentDir, "npm", "node_modules", "user-current");
      const userUnknownPath = join(agentDir, "npm", "node_modules", "user-unknown");
      const projectOldPath = join(tempDir, ".sypi", "npm", "node_modules", "project-old");
      const projectCurrentPath = join(tempDir, ".sypi", "npm", "node_modules", "project-current");
      const installPaths = [
        userOldPath,
        userCurrentPath,
        userUnknownPath,
        projectOldPath,
        projectCurrentPath,
      ];
      for (const installPath of installPaths) {
        mkdirSync(installPath, { recursive: true });
      }
      writeFileSync(
        join(userOldPath, "package.json"),
        JSON.stringify({ name: "user-old", version: "1.0.0" }),
      );
      writeFileSync(
        join(userCurrentPath, "package.json"),
        JSON.stringify({ name: "user-current", version: "1.0.0" }),
      );
      writeFileSync(
        join(userUnknownPath, "package.json"),
        JSON.stringify({ name: "user-unknown", version: "1.0.0" }),
      );
      writeFileSync(
        join(projectOldPath, "package.json"),
        JSON.stringify({ name: "project-old", version: "1.0.0" }),
      );
      writeFileSync(
        join(projectCurrentPath, "package.json"),
        JSON.stringify({ name: "project-current", version: "1.0.0" }),
      );

      settingsManager.setPackages([
        "npm:user-old",
        "npm:user-current",
        "npm:user-unknown",
        "npm:user-pinned@1.0.0",
        "git:github.com/example/user-repo-a",
        "git:github.com/example/user-repo-b",
        "git:github.com/example/user-repo-pinned@v1",
      ]);
      settingsManager.setProjectPackages([
        "npm:project-old",
        "npm:project-current",
        "npm:project-missing",
        "git:github.com/example/project-repo-a",
      ]);

      const runCommandCaptureSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommandCapture")
        .mockImplementation(async (...callArgs: unknown[]) => {
          const [_command, args] = callArgs as [string, string[]];
          if (args[0] !== "view") {
            throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
          }
          switch (args[1]) {
            case "user-old":
            case "project-old":
              return '"2.0.0"';
            case "user-current":
            case "project-current":
              return '"1.0.0"';
            case "user-unknown":
              throw new Error("registry unavailable");
            default:
              throw new Error(`Unexpected package lookup: ${args[1]}`);
          }
        });

      let activeNpmUpdates = 0;
      let maxConcurrentNpmUpdates = 0;
      const runCommandSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommand")
        .mockImplementation(async (...callArgs: unknown[]) => {
          const [command, args] = callArgs as [string, string[]];
          if (command !== "npm") {
            throw new Error(`Unexpected runCommand call: ${command} ${args.join(" ")}`);
          }
          activeNpmUpdates += 1;
          maxConcurrentNpmUpdates = Math.max(maxConcurrentNpmUpdates, activeNpmUpdates);
          await new Promise((resolve) => setTimeout(resolve, 20));
          activeNpmUpdates -= 1;
        });

      let activeGitUpdates = 0;
      let maxConcurrentGitUpdates = 0;
      const updateGitSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "updateGit")
        .mockImplementation(async () => {
          activeGitUpdates += 1;
          maxConcurrentGitUpdates = Math.max(maxConcurrentGitUpdates, activeGitUpdates);
          await new Promise((resolve) => setTimeout(resolve, 20));
          activeGitUpdates -= 1;
        });

      await packageManager.update();

      expect(runCommandCaptureSpy).toHaveBeenCalledTimes(5);
      expect(runCommandSpy).toHaveBeenCalledTimes(2);
      expect(runCommandSpy).toHaveBeenNthCalledWith(
        1,
        "npm",
        [
          "install",
          "user-old@latest",
          "user-unknown@latest",
          "--prefix",
          join(agentDir, "npm"),
          "--legacy-peer-deps",
        ],
        undefined,
      );
      expect(runCommandSpy).toHaveBeenNthCalledWith(
        2,
        "npm",
        [
          "install",
          "project-old@latest",
          "project-missing@latest",
          "--prefix",
          join(tempDir, ".sypi", "npm"),
          "--legacy-peer-deps",
        ],
        undefined,
      );
      expect(updateGitSpy).toHaveBeenCalledTimes(4);
      expect(maxConcurrentNpmUpdates).toBeGreaterThan(1);
      expect(maxConcurrentGitUpdates).toBeGreaterThan(1);
    });

    it("should suggest npm source prefixes for update lookups", async () => {
      settingsManager.setProjectPackages(["npm:example"]);

      await expect(packageManager.update("example")).rejects.toThrow(
        "no matching package for example - did you mean npm:example",
      );
    });

    it("should suggest git source prefixes for update lookups", async () => {
      settingsManager.setProjectPackages(["git:github.com/example/repo"]);

      await expect(packageManager.update("github.com/example/repo")).rejects.toThrow(
        "no matching package for github.com/example/repo - did you mean git:github.com/example/repo",
      );
    });

    it("should skip installing missing package sources when offline", async () => {
      process.env.SYPI_OFFLINE = "1";
      settingsManager.setProjectPackages([
        "npm:missing-package",
        "git:github.com/example/missing-repo",
      ]);

      const installParsedSourceSpy = vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "installParsedSource",
      );
      const onMissing = vi.fn<MaterializationHandler>(async (request) =>
        acceptMaterialization(request),
      );

      const result = await packageManager.resolve(onMissing);
      const allResources = [
        ...result.extensions,
        ...result.skills,
        ...result.prompts,
        ...result.themes,
      ];
      expect(allResources.some((r) => r.metadata.origin === "package")).toBe(false);
      expect(onMissing).not.toHaveBeenCalled();
      expect(installParsedSourceSpy).not.toHaveBeenCalled();
    });

    it("should skip refreshing temporary git sources when offline", async () => {
      process.env.SYPI_OFFLINE = "1";
      const gitSource = "git:github.com/example/repo";
      const parsedGitSource = (packageManager as unknown as PackageManagerInternals).parseSource(
        gitSource,
      );
      if (parsedGitSource.type !== "git") throw new Error("Expected git source");
      const installedPath = (
        packageManager as unknown as PackageManagerInternals
      ).getGitInstallPath(parsedGitSource, "temporary") as string;

      mkdirSync(join(installedPath, "extensions"), { recursive: true });
      writeFileSync(join(installedPath, "extensions", "index.ts"), "export default function() {};");

      const refreshTemporaryGitSourceSpy = vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "refreshTemporaryGitSource",
      );

      const result = await packageManager.resolveExtensionSources([gitSource], { temporary: true });
      expect(
        result.extensions.some((r) => pathEndsWith(r.path, "extensions/index.ts") && r.enabled),
      ).toBe(true);
      expect(refreshTemporaryGitSourceSpy).not.toHaveBeenCalled();
    });

    it("should not run npm view during resolve for installed unpinned packages", async () => {
      process.env.SYPI_OFFLINE = "1";
      const installedPath = join(tempDir, ".sypi", "npm", "node_modules", "example");
      mkdirSync(join(installedPath, "extensions"), { recursive: true });
      writeFileSync(
        join(installedPath, "package.json"),
        JSON.stringify({ name: "example", version: "1.0.0" }),
      );
      writeFileSync(join(installedPath, "extensions", "index.ts"), "export default function() {};");
      settingsManager.setProjectPackages(["npm:example@^1.0.0"]);

      const runCommandCaptureSpy = vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommandCapture",
      );

      const result = await packageManager.resolve();
      expect(
        result.extensions.some((r) => pathEndsWith(r.path, "extensions/index.ts") && r.enabled),
      ).toBe(true);
      expect(runCommandCaptureSpy).not.toHaveBeenCalled();
    });

    it("should not reinstall mismatched npm packages without explicit authorization", async () => {
      const installedPath = join(tempDir, ".sypi", "npm", "node_modules", "example");
      mkdirSync(installedPath, { recursive: true });
      writeFileSync(
        join(installedPath, "package.json"),
        JSON.stringify({ name: "example", version: "1.0.0" }),
      );
      settingsManager.setProjectPackages(["npm:example@2.0.0"]);

      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const installParsedSourceSpy = vi
        .spyOn(managerWithInternals, "installParsedSource")
        .mockResolvedValue();

      await packageManager.resolve();
      expect(installParsedSourceSpy).not.toHaveBeenCalled();
    });

    it("should authorize missing git sources in resolve before materialization", async () => {
      const source = "git:github.com/example/missing-repo";
      settingsManager.setPackages([source]);
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const installParsedSourceSpy = vi
        .spyOn(managerWithInternals, "installParsedSource")
        .mockResolvedValue();
      const runCommandSpy = vi.spyOn(managerWithInternals, "runCommand");
      const authorize = vi.fn<MaterializationHandler>(async (request) =>
        acceptMaterialization(request),
      );

      await packageManager.resolve(authorize);

      expect(authorize).toHaveBeenCalledWith({ source, reason: "missing" });
      expect(installParsedSourceSpy).toHaveBeenCalledTimes(1);
      expect(runCommandSpy).not.toHaveBeenCalled();
    });

    it("should reinstall mismatched npm packages after explicit authorization", async () => {
      const installedPath = join(tempDir, ".sypi", "npm", "node_modules", "example");
      mkdirSync(installedPath, { recursive: true });
      writeFileSync(
        join(installedPath, "package.json"),
        JSON.stringify({ name: "example", version: "1.0.0" }),
      );
      settingsManager.setProjectPackages(["npm:example@2.0.0"]);

      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const installParsedSourceSpy = vi
        .spyOn(managerWithInternals, "installParsedSource")
        .mockResolvedValue();
      const authorize = vi.fn<MaterializationHandler>(async (request) =>
        acceptMaterialization(request),
      );

      await packageManager.resolve(authorize);
      expect(authorize).toHaveBeenCalledWith({
        source: "npm:example@2.0.0",
        reason: "version-mismatch",
      });
      expect(installParsedSourceSpy).toHaveBeenCalledTimes(1);
    });

    it("should not check package updates when offline", async () => {
      process.env.SYPI_OFFLINE = "1";
      const runCommandCaptureSpy = vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommandCapture",
      );

      const updates = await packageManager.checkForAvailableUpdates();
      expect(updates).toEqual([]);
      expect(runCommandCaptureSpy).not.toHaveBeenCalled();
    });

    it("should report updates for installed unpinned npm packages", async () => {
      const installedPath = join(tempDir, ".sypi", "npm", "node_modules", "example");
      mkdirSync(installedPath, { recursive: true });
      writeFileSync(
        join(installedPath, "package.json"),
        JSON.stringify({ name: "example", version: "1.0.0" }),
      );
      settingsManager.setProjectPackages(["npm:example"]);

      vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommandCapture",
      ).mockResolvedValue('"1.2.3"');

      const updates = await packageManager.checkForAvailableUpdates();
      expect(updates).toEqual([
        {
          source: "npm:example",
          displayName: "example",
          type: "npm",
          scope: "project",
        },
      ]);
    });

    it("should skip pinned packages when checking for updates", async () => {
      const installedNpmPath = join(tempDir, ".sypi", "npm", "node_modules", "example");
      mkdirSync(installedNpmPath, { recursive: true });
      writeFileSync(
        join(installedNpmPath, "package.json"),
        JSON.stringify({ name: "example", version: "1.0.0" }),
      );
      const parsedGitSource = (packageManager as unknown as PackageManagerInternals).parseSource(
        "git:github.com/example/repo@v1",
      );
      if (parsedGitSource.type !== "git") throw new Error("Expected git source");
      const installedGitPath = (
        packageManager as unknown as PackageManagerInternals
      ).getGitInstallPath(parsedGitSource, "project") as string;
      mkdirSync(installedGitPath, { recursive: true });

      settingsManager.setProjectPackages(["npm:example@1.0.0", "git:github.com/example/repo@v1"]);

      const runCommandCaptureSpy = vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "runCommandCapture",
      );
      const gitUpdateSpy = vi.spyOn(
        packageManager as unknown as PackageManagerInternals,
        "gitHasAvailableUpdate",
      );

      const updates = await packageManager.checkForAvailableUpdates();
      expect(updates).toEqual([]);
      expect(runCommandCaptureSpy).not.toHaveBeenCalled();
      expect(gitUpdateSpy).not.toHaveBeenCalled();
    });

    it("should use npm view to fetch latest version", async () => {
      const runCommandCaptureSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommandCapture")
        .mockResolvedValue('"1.2.3"');

      const latest = await (
        packageManager as unknown as PackageManagerInternals
      ).getLatestNpmVersion("example");
      expect(latest).toBe("1.2.3");
      expect(runCommandCaptureSpy).toHaveBeenCalledTimes(1);
      expect(runCommandCaptureSpy).toHaveBeenCalledWith(
        "npm",
        ["view", "example", "version", "--json"],
        expect.objectContaining({ cwd: tempDir, timeoutMs: expect.any(Number) }),
      );
    });

    it("should use npmCommand argv for npm update checks", async () => {
      settingsManager = SettingsManager.inMemory({
        npmCommand: ["mise", "exec", "node@20", "--", "npm"],
      });
      packageManager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });

      const runCommandCaptureSpy = vi
        .spyOn(packageManager as unknown as PackageManagerInternals, "runCommandCapture")
        .mockResolvedValue('"1.2.3"');

      const latest = await (
        packageManager as unknown as PackageManagerInternals
      ).getLatestNpmVersion("@scope/pkg");
      expect(latest).toBe("1.2.3");
      expect(runCommandCaptureSpy).toHaveBeenCalledWith(
        "mise",
        ["exec", "node@20", "--", "npm", "view", "@scope/pkg", "version", "--json"],
        expect.objectContaining({ cwd: tempDir }),
      );
    });

    it("should wait for close before resolving captured stdout", async () => {
      const managerWithInternals = packageManager as unknown as {
        spawnCaptureCommand(
          command: string,
          args: string[],
          options?: { cwd?: string; env?: Record<string, string> },
        ): MockSpawnedProcess;
        runCommandCapture(
          command: string,
          args: string[],
          options?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> },
        ): Promise<string>;
      };
      const child = new MockSpawnedProcess();
      vi.spyOn(managerWithInternals, "spawnCaptureCommand").mockReturnValue(child);

      let settled = false;
      const capturePromise = managerWithInternals
        .runCommandCapture("git", ["rev-parse", "HEAD"])
        .then((value) => {
          settled = true;
          return value;
        });

      child.emit("exit", 0, null);
      await Promise.resolve();
      expect(settled).toBe(false);

      child.stdout.write("abc123\n");
      child.stdout.end();
      child.emit("close", 0, null);

      await expect(capturePromise).resolves.toBe("abc123");
    });
  });

  describe("bundled core extensions", () => {
    let bundledDir: string;

    /**
     * Run `run` with a fake Bun binary environment: `process.versions.bun` set,
     * `globalThis.Bun.embeddedFiles` populated from `blobs`, and the kit
     * deployment override cleared so the materializer path is exercised. The
     * fake blob names mirror what the binary build stages: the kit-relative
     * path `__`-encoded under the embed prefix, an `.asset` staging suffix, and
     * Bun's `-<hash>` content suffix before it.
     */
    const withFakeEmbeddedBun = async <T>(
      blobs: ReadonlyArray<{
        readonly name: string;
        readonly content: string;
        readonly arrayBuffer?: () => Promise<ArrayBuffer>;
      }>,
      run: () => Promise<T>,
    ): Promise<T> => {
      const previousEnv = process.env.SYPI_BUNDLED_EXTENSIONS_DIR;
      delete process.env.SYPI_BUNDLED_EXTENSIONS_DIR;
      const originalVersions = Object.getOwnPropertyDescriptor(process, "versions");
      Object.defineProperty(process, "versions", {
        value: { ...process.versions, bun: "1.2.0" },
        configurable: true,
      });
      try {
        (globalThis as { Bun?: unknown }).Bun = {
          embeddedFiles: blobs.map((blob) => ({
            name: blob.name,
            arrayBuffer: blob.arrayBuffer ?? (() => Promise.resolve(toArrayBuffer(blob.content))),
          })),
        };
        return await run();
      } finally {
        delete (globalThis as { Bun?: unknown }).Bun;
        if (originalVersions !== undefined) {
          Object.defineProperty(process, "versions", originalVersions);
        }
        if (previousEnv === undefined) {
          delete process.env.SYPI_BUNDLED_EXTENSIONS_DIR;
        } else {
          process.env.SYPI_BUNDLED_EXTENSIONS_DIR = previousEnv;
        }
      }
    };

    const writeKit = (): void => {
      bundledDir = join(tempDir, "bundled");
      mkdirSync(join(bundledDir, "sypi-ask"), { recursive: true });
      mkdirSync(join(bundledDir, "sypi-doctor", "runtime"), { recursive: true });
      mkdirSync(join(bundledDir, "sypi-plan", "tasks"), { recursive: true });
      mkdirSync(join(bundledDir, "sypi-sessions"), { recursive: true });
      // A directory without a package manifest is not a package: it never
      // joins the bundled set under the tier-directory taxonomy.
      mkdirSync(join(bundledDir, "sypi-debug"), { recursive: true });
      mkdirSync(join(bundledDir, "core"), { recursive: true });
      writeFileSync(join(bundledDir, "sypi-ask", "index.ts"), "export default function() {}");
      writeFileSync(
        join(bundledDir, "sypi-doctor", "runtime", "index.ts"),
        "export default function() {}",
      );
      writeFileSync(join(bundledDir, "sypi-plan", "index.ts"), "export default function() {}");
      writeFileSync(
        join(bundledDir, "sypi-plan", "tasks", "index.ts"),
        "export default function() {}",
      );
      writeFileSync(join(bundledDir, "sypi-sessions", "index.ts"), "export default function() {}");
      writeFileSync(join(bundledDir, "sypi-debug", "index.ts"), "export default function() {}");
      writeFileSync(join(bundledDir, "core", "width.ts"), "export const width = 80;\n");
      for (const name of ["sypi-ask", "sypi-sessions"]) {
        writeFileSync(
          join(bundledDir, name, "package.json"),
          JSON.stringify({
            name: `@synthryn/${name}`,
            version: "0.3.0",
            sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
          }),
        );
      }
      writeFileSync(
        join(bundledDir, "sypi-doctor", "package.json"),
        JSON.stringify({
          name: "@synthryn/sypi-doctor",
          version: "0.3.0",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["runtime/index.ts"] },
        }),
      );
      writeFileSync(
        join(bundledDir, "sypi-plan", "package.json"),
        JSON.stringify({
          name: "@synthryn/sypi-plan",
          version: "0.3.0",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts", "tasks/index.ts"] },
        }),
      );
      writeFileSync(
        join(bundledDir, "package.json"),
        JSON.stringify({
          name: "sypi-bundled-core",
          version: "0.0.0",
          sypi: {
            extensionApi: ">=0.3 <0.4",
            extensions: [
              "sypi-ask/index.ts",
              "sypi-doctor/runtime/index.ts",
              "sypi-plan/index.ts",
              "sypi-plan/tasks/index.ts",
              "sypi-sessions/index.ts",
            ],
          },
        }),
      );
    };

    it("resolves the bundled core kit as local sources without any npm install", async () => {
      writeKit();
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        bundledCoreSources: [bundledDir],
      });
      const internals = manager as unknown as PackageManagerInternals;
      const installSpy = vi.spyOn(internals, "installParsedSource");

      const result = await manager.resolve();

      const ask = result.extensions.find((r) =>
        pathEndsWith(r.path, join("bundled", "sypi-ask", "index.ts")),
      );
      const editor = result.extensions.find((r) =>
        pathEndsWith(r.path, join("bundled", "sypi-sessions", "index.ts")),
      );
      expect(ask?.enabled).toBe(true);
      expect(editor?.enabled).toBe(true);
      // Non-core entries in the kit stay out of the default set.
      expect(
        result.extensions.some((r) => pathEndsWith(r.path, join("bundled", "sypi-debug"))),
      ).toBe(false);
      expect(installSpy).not.toHaveBeenCalled();
    });

    it("suppresses a bundled extension a user source already provides", async () => {
      writeKit();
      const userPkg = join(tempDir, "sypi-ask");
      mkdirSync(userPkg, { recursive: true });
      writeFileSync(join(userPkg, "index.ts"), "export default function() {}");
      writeFileSync(
        join(userPkg, "package.json"),
        JSON.stringify({
          name: "user-ask",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
        }),
      );
      settingsManager.setPackages([userPkg]);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        bundledCoreSources: [bundledDir],
      });

      const result = await manager.resolve();
      const enabledPaths = result.extensions.filter((r) => r.enabled).map((r) => r.path);
      expect(enabledPaths).toContain(join(userPkg, "index.ts"));
      expect(enabledPaths).not.toContain(join(bundledDir, "sypi-ask", "index.ts"));
      expect(enabledPaths).toContain(join(bundledDir, "sypi-sessions", "index.ts"));
    });

    it("keeps unrelated packages whose entry files share a runtime directory name", async () => {
      writeKit();
      const userPkg = join(tempDir, "sypi-verify");
      mkdirSync(join(userPkg, "runtime"), { recursive: true });
      writeFileSync(join(userPkg, "runtime", "index.ts"), "export default function() {}");
      writeFileSync(
        join(userPkg, "package.json"),
        JSON.stringify({
          name: "@synthryn/sypi-verify",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["runtime/index.ts"] },
        }),
      );
      settingsManager.setPackages([userPkg]);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        bundledCoreSources: [bundledDir],
      });

      const result = await manager.resolve();
      const enabledPaths = result.extensions
        .filter((resource) => resource.enabled)
        .map((resource) => resource.path);
      expect(enabledPaths).toContain(join(userPkg, "runtime", "index.ts"));
      expect(enabledPaths).toContain(join(bundledDir, "sypi-doctor", "runtime", "index.ts"));
    });

    it("does not let an unowned nested filename suppress a bundled package", async () => {
      writeKit();
      const looseRuntime = join(tempDir, "loose", "runtime", "index.ts");
      mkdirSync(dirname(looseRuntime), { recursive: true });
      writeFileSync(looseRuntime, "export default function() {}");
      settingsManager.setPackages([looseRuntime]);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        bundledCoreSources: [bundledDir],
      });

      const result = await manager.resolve();
      const enabledPaths = result.extensions
        .filter((resource) => resource.enabled)
        .map((resource) => resource.path);
      expect(enabledPaths).toContain(looseRuntime);
      expect(enabledPaths).toContain(join(bundledDir, "sypi-doctor", "runtime", "index.ts"));
    });

    it("suppresses every bundled entry owned by a replacement package", async () => {
      writeKit();
      const userPkg = join(tempDir, "sypi-plan");
      mkdirSync(userPkg, { recursive: true });
      writeFileSync(join(userPkg, "index.ts"), "export default function() {}");
      writeFileSync(
        join(userPkg, "package.json"),
        JSON.stringify({
          name: "@synthryn/sypi-plan",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
        }),
      );
      settingsManager.setPackages([userPkg]);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        bundledCoreSources: [bundledDir],
      });

      const result = await manager.resolve();
      const enabledPaths = result.extensions
        .filter((resource) => resource.enabled)
        .map((resource) => resource.path);
      expect(enabledPaths).toContain(join(userPkg, "index.ts"));
      expect(enabledPaths).not.toContain(join(bundledDir, "sypi-plan", "index.ts"));
      expect(enabledPaths).not.toContain(join(bundledDir, "sypi-plan", "tasks", "index.ts"));
    });

    it("honors profile extension toggles for bundled core", async () => {
      writeKit();
      const profileDir = join(agentDir, "profiles");
      mkdirSync(profileDir, { recursive: true });
      writeFileSync(
        join(profileDir, "personal.json"),
        JSON.stringify({ extensions: { disabled: ["sypi-sessions"] } }),
      );
      writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: "personal" }));
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        bundledCoreSources: [bundledDir],
      });

      const result = await manager.resolve();
      const editor = result.extensions.find((r) =>
        pathEndsWith(r.path, join("bundled", "sypi-sessions", "index.ts")),
      );
      const ask = result.extensions.find((r) =>
        pathEndsWith(r.path, join("bundled", "sypi-ask", "index.ts")),
      );
      expect(editor?.enabled).toBe(false);
      expect(ask?.enabled).toBe(true);
    });

    it("locates the bundled kit through the deployment override and selects the core set", async () => {
      writeKit();
      const previous = process.env.SYPI_BUNDLED_EXTENSIONS_DIR;
      process.env.SYPI_BUNDLED_EXTENSIONS_DIR = bundledDir;
      try {
        const sources = await resolveBundledCorePackageSources(agentDir);
        expect(sources).toHaveLength(1);
        const source = sources[0];
        if (typeof source === "string") throw new Error("expected an object package source");
        expect(source.source).toBe(bundledDir);
        expect(source.extensions).toContain("sypi-ask/index.ts");
        expect(source.extensions).toContain("sypi-sessions/index.ts");
        expect(source.extensions).not.toContain("sypi-debug/index.ts");
      } finally {
        if (previous === undefined) {
          delete process.env.SYPI_BUNDLED_EXTENSIONS_DIR;
        } else {
          process.env.SYPI_BUNDLED_EXTENSIONS_DIR = previous;
        }
      }
    });

    it("builds a package source from a kit directory", () => {
      writeKit();
      const source = bundledCorePackageSource(bundledDir);
      expect(source).toBeDefined();
      if (typeof source === "string" || source === undefined) {
        throw new Error("expected an object package source");
      }
      expect(source.source).toBe(bundledDir);
      expect(source.extensions).toContain("sypi-ask/index.ts");
      expect(source.extensions).not.toContain("sypi-debug/index.ts");
    });

    it("materializes embedded kit blobs with Bun's content hash stripped", async () => {
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-a1b2c3d4.asset",
            content: "export default function() {}\n",
          },
          {
            name: "bundled-extensions__sypi-ask__package.json-b1c2d3e4.asset",
            content: JSON.stringify({
              name: "@synthryn/sypi-ask",
              version: "0.3.0",
              sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
            }),
          },
          {
            name: "bundled-extensions__core__tui__diff.ts-b2c3d4e5.asset",
            content: "export const diff = true;\n",
          },
          {
            name: "bundled-extensions__core__state-paths.ts-c3d4e5f6.asset",
            content: "export const paths = 1;\n",
          },
          {
            name: "bundled-extensions__package.json-d4e5f6a7.asset",
            content: JSON.stringify({
              name: "sypi-bundled-core",
              version: "0.0.0",
              sypi: {
                extensionApi: ">=0.3 <0.4",
                extensions: ["sypi-ask/index.ts"],
              },
            }),
          },
        ],
        async () => {
          const dir = await resolveBundledCoreDir(agentDir);
          expect(dir).toBe(join(agentDir, "bundled-extensions"));
          expect(
            readFileSync(join(agentDir, "bundled-extensions", "sypi-ask", "index.ts"), "utf-8"),
          ).toBe("export default function() {}\n");
          expect(
            readFileSync(join(agentDir, "bundled-extensions", "core", "tui", "diff.ts"), "utf-8"),
          ).toBe("export const diff = true;\n");
          expect(
            readFileSync(join(agentDir, "bundled-extensions", "core", "state-paths.ts"), "utf-8"),
          ).toBe("export const paths = 1;\n");
          expect(
            readFileSync(join(agentDir, "bundled-extensions", "package.json"), "utf-8"),
          ).toContain("sypi-bundled-core");
        },
      );
    });

    it("re-materializes changed embedded files and prunes removed ones on upgrade", async () => {
      const packageBlob = {
        name: "bundled-extensions__package.json-d4e5f6a7.asset",
        content: JSON.stringify({
          name: "sypi-bundled-core",
          version: "0.0.0",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["sypi-ask/index.ts"] },
        }),
      };
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-a1b2c3d4.asset",
            content: "export default function() {}\n",
          },
          {
            name: "bundled-extensions__sypi-old__index.ts-b2c3d4e5.asset",
            content: "export const old = true;\n",
          },
          packageBlob,
        ],
        () => resolveBundledCoreDir(agentDir),
      );
      const kitDir = join(agentDir, "bundled-extensions");
      expect(existsSync(join(kitDir, "sypi-old", "index.ts"))).toBe(true);

      // The upgraded binary embeds sypi-ask with new content (new hash in the
      // blob name) and no longer embeds sypi-old at all.
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-e5f6a7b8.asset",
            content: "export default function upgraded() {}\n",
          },
          packageBlob,
        ],
        () => resolveBundledCoreDir(agentDir),
      );
      expect(readFileSync(join(kitDir, "sypi-ask", "index.ts"), "utf-8")).toBe(
        "export default function upgraded() {}\n",
      );
      expect(existsSync(join(kitDir, "sypi-old", "index.ts"))).toBe(false);
    });

    it("keeps a materialized file in place while its embedded hash is unchanged", async () => {
      const blobs = [
        {
          name: "bundled-extensions__sypi-ask__index.ts-a1b2c3d4.asset",
          content: "export default function() {}\n",
        },
        {
          name: "bundled-extensions__package.json-d4e5f6a7.asset",
          content: JSON.stringify({
            name: "sypi-bundled-core",
            version: "0.0.0",
            sypi: { extensionApi: ">=0.3 <0.4", extensions: ["sypi-ask/index.ts"] },
          }),
        },
      ];
      await withFakeEmbeddedBun(blobs, () => resolveBundledCoreDir(agentDir));
      const materialized = join(agentDir, "bundled-extensions", "sypi-ask", "index.ts");
      writeFileSync(materialized, "// locally patched\n");

      await withFakeEmbeddedBun(blobs, () => resolveBundledCoreDir(agentDir));
      expect(readFileSync(materialized, "utf-8")).toBe("// locally patched\n");
    });

    it("refuses an embedded kit file that escapes the kit directory", async () => {
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__..__..__evil.ts-a1b2c3d4.asset",
            content: "export const evil = true;\n",
          },
        ],
        async () => {
          await expect(resolveBundledCoreDir(agentDir)).rejects.toThrow(
            "escapes the bundled extensions directory",
          );
        },
      );
      expect(existsSync(join(tempDir, "evil.ts"))).toBe(false);
    });

    it("keeps the previous hash when a stale file survives a failed replace", async () => {
      const packageBlob = {
        name: "bundled-extensions__package.json-d4e5f6a7.asset",
        content: JSON.stringify({
          name: "sypi-bundled-core",
          version: "0.0.0",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["sypi-ask/index.ts"] },
        }),
      };
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-a1b2c3d4.asset",
            content: "export default function() {}\n",
          },
          packageBlob,
        ],
        () => resolveBundledCoreDir(agentDir),
      );
      const kitDir = join(agentDir, "bundled-extensions");

      // The upgraded binary embeds new content, but the file cannot be
      // replaced; the stale copy must not be recorded under the new hash.
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-e5f6a7b8.asset",
            content: "export default function upgraded() {}\n",
            arrayBuffer: () => Promise.reject(new Error("EPERM: operation not permitted")),
          },
          packageBlob,
        ],
        () => resolveBundledCoreDir(agentDir),
      );
      expect(readFileSync(join(kitDir, "sypi-ask", "index.ts"), "utf-8")).toBe(
        "export default function() {}\n",
      );
      const hashes = JSON.parse(readFileSync(join(kitDir, ".kit-hashes.json"), "utf-8")) as Record<
        string,
        string
      >;
      expect(hashes["sypi-ask/index.ts"]).toBe("a1b2c3d4");

      // With the stale hash kept, the next start retries and replaces the file.
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-e5f6a7b8.asset",
            content: "export default function upgraded() {}\n",
          },
          packageBlob,
        ],
        () => resolveBundledCoreDir(agentDir),
      );
      expect(readFileSync(join(kitDir, "sypi-ask", "index.ts"), "utf-8")).toBe(
        "export default function upgraded() {}\n",
      );
    });

    it("re-materializes every file when the hash sidecar is corrupted", async () => {
      const blobs = [
        {
          name: "bundled-extensions__sypi-ask__index.ts-a1b2c3d4.asset",
          content: "export default function() {}\n",
        },
        {
          name: "bundled-extensions__package.json-d4e5f6a7.asset",
          content: JSON.stringify({
            name: "sypi-bundled-core",
            version: "0.0.0",
            sypi: { extensionApi: ">=0.3 <0.4", extensions: ["sypi-ask/index.ts"] },
          }),
        },
      ];
      await withFakeEmbeddedBun(blobs, () => resolveBundledCoreDir(agentDir));
      const kitDir = join(agentDir, "bundled-extensions");
      const materialized = join(kitDir, "sypi-ask", "index.ts");
      writeFileSync(materialized, "// locally patched\n");
      writeFileSync(join(kitDir, ".kit-hashes.json"), "{not json");

      await expect(withFakeEmbeddedBun(blobs, () => resolveBundledCoreDir(agentDir))).resolves.toBe(
        kitDir,
      );
      expect(readFileSync(materialized, "utf-8")).toBe("export default function() {}\n");
      const hashes = JSON.parse(readFileSync(join(kitDir, ".kit-hashes.json"), "utf-8")) as Record<
        string,
        string
      >;
      expect(hashes["sypi-ask/index.ts"]).toBe("a1b2c3d4");
    });

    it("refuses a write redirected outside through a symlinked subdirectory", async () => {
      const packageBlob = {
        name: "bundled-extensions__package.json-d4e5f6a7.asset",
        content: JSON.stringify({
          name: "sypi-bundled-core",
          version: "0.0.0",
          sypi: { extensionApi: ">=0.3 <0.4", extensions: ["sypi-ask/index.ts"] },
        }),
      };
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-a1b2c3d4.asset",
            content: "export default function() {}\n",
          },
          packageBlob,
        ],
        () => resolveBundledCoreDir(agentDir),
      );
      const kitDir = join(agentDir, "bundled-extensions");
      const outside = join(tempDir, "outside");
      mkdirSync(outside, { recursive: true });
      rmSync(join(kitDir, "sypi-ask"), { recursive: true, force: true });
      symlinkSync(outside, join(kitDir, "sypi-ask"));

      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-e5f6a7b8.asset",
            content: "export default function upgraded() {}\n",
          },
          packageBlob,
        ],
        async () => {
          await expect(resolveBundledCoreDir(agentDir)).rejects.toThrow(
            "escapes the bundled extensions directory",
          );
        },
      );
      expect(existsSync(join(outside, "index.ts"))).toBe(false);
    });

    it("never prunes through a symlinked subdirectory", async () => {
      const kitDir = join(agentDir, "bundled-extensions");
      const outside = join(tempDir, "outside-prune");
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, "victim.txt"), "keep me\n");
      mkdirSync(kitDir, { recursive: true });
      symlinkSync(outside, join(kitDir, "linked"));
      // The sidecar claims a file this build no longer embeds, reached
      // through the symlinked subdirectory.
      writeFileSync(
        join(kitDir, ".kit-hashes.json"),
        JSON.stringify({ "linked/victim.txt": "deadbeef" }),
      );

      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__package.json-d4e5f6a7.asset",
            content: JSON.stringify({
              name: "sypi-bundled-core",
              version: "0.0.0",
              sypi: { extensionApi: ">=0.3 <0.4", extensions: [] },
            }),
          },
        ],
        () => resolveBundledCoreDir(agentDir),
      );
      expect(readFileSync(join(outside, "victim.txt"), "utf-8")).toBe("keep me\n");
    });

    it("selects the core set from a materialized embedded kit", async () => {
      await withFakeEmbeddedBun(
        [
          {
            name: "bundled-extensions__sypi-ask__index.ts-a1b2c3d4.asset",
            content: "export default function() {}\n",
          },
          {
            name: "bundled-extensions__sypi-ask__package.json-b1c2d3e4.asset",
            content: JSON.stringify({
              name: "@synthryn/sypi-ask",
              version: "0.3.0",
              sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
            }),
          },
          {
            name: "bundled-extensions__sypi-debug__index.ts-b2c3d4e5.asset",
            content: "export default function() {}\n",
          },
          {
            name: "bundled-extensions__sypi-debug__package.json-c2d3e4f5.asset",
            content: JSON.stringify({
              name: "@synthryn/sypi-debug",
              version: "0.3.0",
              sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
            }),
          },
          {
            name: "bundled-extensions__package.json-c3d4e5f6.asset",
            content: JSON.stringify({
              name: "sypi-bundled-core",
              version: "0.0.0",
              sypi: {
                extensionApi: ">=0.3 <0.4",
                extensions: ["sypi-ask/index.ts", "sypi-debug/index.ts"],
              },
            }),
          },
        ],
        async () => {
          const sources = await resolveBundledCorePackageSources(agentDir);
          expect(sources).toHaveLength(1);
          const source = sources[0];
          if (typeof source === "string") throw new Error("expected an object package source");
          expect(source.source).toBe(join(agentDir, "bundled-extensions"));
          expect(source.extensions).toContain("sypi-ask/index.ts");
          expect(source.extensions).toContain("sypi-debug/index.ts");
        },
      );
    });

    it("returns undefined when the binary embeds no kit blobs", async () => {
      await withFakeEmbeddedBun([], async () => {
        await expect(resolveBundledCoreDir(agentDir)).resolves.toBeUndefined();
      });
    });
  });

  describe("catalog integrity verification", () => {
    const COMMIT = "0123456789abcdef0123456789abcdef01234567";

    const gitEntry = (overrides: Record<string, unknown> = {}) => ({
      name: "gitthing",
      extension: "sypi-gitthing",
      summary: "an integrity-pinned git entry",
      extensionApi: ">=0.3 <0.4",
      author: "unknown",
      source: {
        kind: "remote",
        spec: `git:example.invalid/user/repo@${COMMIT}`,
        integrity: COMMIT,
      },
      requirements: [{ kind: "system-tool", name: "git" }],
      ...overrides,
    });

    it("installs an npm catalog entry whose cached tarball content matches", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      const cacheDir = join(tempDir, "npm-cache");
      stageCachedTarball(cacheDir, LOCKFILE_INTEGRITY, TGZ_BYTES);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${cacheDir}\n`);
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const installRoot = join(agentDir, "npm");
        mkdirSync(join(installRoot, "node_modules", "verify-me"), { recursive: true });
        writeFileSync(
          join(installRoot, "node_modules", "verify-me", "package.json"),
          JSON.stringify({ name: "verify-me", version: "1.0.0" }),
        );
        writeFileSync(
          join(installRoot, "package-lock.json"),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "node_modules/verify-me": { version: "1.0.0", integrity: LOCKFILE_INTEGRITY },
            },
          }),
        );
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).resolves.toBeUndefined();
      expect(existsSync(join(agentDir, "npm", "node_modules", "verify-me", "package.json"))).toBe(
        true,
      );
    });

    it("refuses an npm catalog entry whose tarball content does not match and drops the copy", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      const cacheDir = join(tempDir, "npm-cache");
      stageCachedTarball(cacheDir, TAMPERED_LOCKFILE_INTEGRITY, TAMPERED_TGZ_BYTES);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${cacheDir}\n`);
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const installRoot = join(agentDir, "npm");
        mkdirSync(join(installRoot, "node_modules", "verify-me"), { recursive: true });
        writeFileSync(
          join(installRoot, "package-lock.json"),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "node_modules/verify-me": {
                version: "1.0.0",
                integrity: TAMPERED_LOCKFILE_INTEGRITY,
              },
            },
          }),
        );
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).rejects.toThrow(
        "integrity verification failed for npm:verify-me@1.0.0",
      );
      expect(existsSync(join(agentDir, "npm", "node_modules", "verify-me"))).toBe(false);
    });

    it("refuses an npm catalog entry when no tarball hash is obtainable", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${join(tempDir, "npm-cache")}\n`);
      vi.spyOn(internals, "runCommand").mockResolvedValue();

      await expect(packageManager.install("npm:verify-me@1.0.0")).rejects.toThrow(
        "no verifiable npm tarball for verify-me reachable through package-lock.json",
      );
      expect(existsSync(join(agentDir, "npm", "node_modules", "verify-me"))).toBe(false);
    });

    it("refuses an npm catalog entry whose tarball is absent from the package manager cache", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${join(tempDir, "npm-cache")}\n`);
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const installRoot = join(agentDir, "npm");
        mkdirSync(join(installRoot, "node_modules", "verify-me"), { recursive: true });
        writeFileSync(
          join(installRoot, "package-lock.json"),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "node_modules/verify-me": { version: "1.0.0", integrity: LOCKFILE_INTEGRITY },
            },
          }),
        );
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).rejects.toThrow(
        "no verifiable npm tarball for verify-me reachable through package-lock.json",
      );
      expect(existsSync(join(agentDir, "npm", "node_modules", "verify-me"))).toBe(false);
    });

    it("refuses an npm catalog entry whose cached bytes do not match the lockfile hash", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      const cacheDir = join(tempDir, "npm-cache");
      // The cache lies: bytes at the lockfile hash's address hash differently.
      stageCachedTarball(cacheDir, LOCKFILE_INTEGRITY, TAMPERED_TGZ_BYTES);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${cacheDir}\n`);
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const installRoot = join(agentDir, "npm");
        mkdirSync(join(installRoot, "node_modules", "verify-me"), { recursive: true });
        writeFileSync(
          join(installRoot, "package-lock.json"),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "node_modules/verify-me": { version: "1.0.0", integrity: LOCKFILE_INTEGRITY },
            },
          }),
        );
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).rejects.toThrow(
        "no verifiable npm tarball for verify-me reachable through package-lock.json",
      );
      expect(existsSync(join(agentDir, "npm", "node_modules", "verify-me"))).toBe(false);
    });

    it("reads the lockfile hash from a traversal-keyed top-level entry", async () => {
      // Reproduce npm's traversal-key shape: the install root is reached
      // through a symlinked parent, so the lockfile keys the package by the
      // relative path from the symlinked root to the real copy.
      const realAgent = join(tempDir, "real-agent");
      mkdirSync(realAgent, { recursive: true });
      const linkedAgent = join(tempDir, "agent-link");
      symlinkSync(realAgent, linkedAgent);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir: linkedAgent,
        settingsManager,
      });
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      const cacheDir = join(tempDir, "npm-cache");
      stageCachedTarball(cacheDir, LOCKFILE_INTEGRITY, TGZ_BYTES);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${cacheDir}\n`);
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const installRoot = join(linkedAgent, "npm");
        mkdirSync(join(installRoot, "node_modules", "verify-me"), { recursive: true });
        writeFileSync(
          join(installRoot, "node_modules", "verify-me", "package.json"),
          JSON.stringify({ name: "verify-me", version: "1.0.0" }),
        );
        const traversalKey = relative(
          installRoot,
          join(realpathSync(installRoot), "node_modules", "verify-me"),
        ).replaceAll("\\", "/");
        expect(traversalKey).toContain("..");
        writeFileSync(
          join(installRoot, "package-lock.json"),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              [traversalKey]: { version: "1.0.0", integrity: LOCKFILE_INTEGRITY },
            },
          }),
        );
      });

      await expect(manager.install("npm:verify-me@1.0.0")).resolves.toBeUndefined();
    });

    it("refuses a lockfile key that resolves outside the install root", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      const cacheDir = join(tempDir, "npm-cache");
      stageCachedTarball(cacheDir, LOCKFILE_INTEGRITY, TGZ_BYTES);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${cacheDir}\n`);
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const installRoot = join(agentDir, "npm");
        mkdirSync(join(installRoot, "node_modules", "verify-me"), { recursive: true });
        writeFileSync(
          join(installRoot, "package-lock.json"),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "../evil/node_modules/verify-me": {
                version: "1.0.0",
                integrity: LOCKFILE_INTEGRITY,
              },
            },
          }),
        );
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).rejects.toThrow(
        "no verifiable npm tarball for verify-me reachable through package-lock.json",
      );
      expect(existsSync(join(agentDir, "npm", "node_modules", "verify-me"))).toBe(false);
    });

    it("refuses when only a nested dependency's copy carries the pinned hash", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      const cacheDir = join(tempDir, "npm-cache");
      stageCachedTarball(cacheDir, LOCKFILE_INTEGRITY, TGZ_BYTES);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${cacheDir}\n`);
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const installRoot = join(agentDir, "npm");
        mkdirSync(join(installRoot, "node_modules", "verify-me"), { recursive: true });
        writeFileSync(
          join(installRoot, "package-lock.json"),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "node_modules/intermediary/node_modules/verify-me": {
                version: "1.0.0",
                integrity: LOCKFILE_INTEGRITY,
              },
            },
          }),
        );
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).rejects.toThrow(
        "no verifiable npm tarball for verify-me reachable through package-lock.json",
      );
      expect(existsSync(join(agentDir, "npm", "node_modules", "verify-me"))).toBe(false);
    });

    it("skips verification for an npm catalog entry with no recorded integrity", async () => {
      writeProjectCatalog(tempDir, [
        verifyMeEntry({ source: { kind: "remote", spec: "npm:verify-me@1.0.0" } }),
      ]);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        mkdirSync(join(agentDir, "npm", "node_modules", "verify-me"), { recursive: true });
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).resolves.toBeUndefined();
    });

    it("verifies npm integrity offline from the local lockfile and cache", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      process.env.SYPI_OFFLINE = "1";
      const cacheDir = join(tempDir, "npm-cache");
      stageCachedTarball(cacheDir, TAMPERED_LOCKFILE_INTEGRITY, TAMPERED_TGZ_BYTES);
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${cacheDir}\n`);
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const installRoot = join(agentDir, "npm");
        mkdirSync(join(installRoot, "node_modules", "verify-me"), { recursive: true });
        writeFileSync(
          join(installRoot, "package-lock.json"),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "node_modules/verify-me": {
                version: "1.0.0",
                integrity: TAMPERED_LOCKFILE_INTEGRITY,
              },
            },
          }),
        );
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).rejects.toThrow(
        "integrity verification failed for npm:verify-me@1.0.0",
      );
      expect(existsSync(join(agentDir, "npm", "node_modules", "verify-me"))).toBe(false);
    });

    it("installs a catalog git entry via clone, ref checkout, and deps when the commit sha matches", async () => {
      writeProjectCatalog(tempDir, [gitEntry()]);
      const internals = packageManager as unknown as PackageManagerInternals;
      const targetDir = join(agentDir, "git", "example.invalid", "user", "repo");
      const runCommandSpy = vi
        .spyOn(internals, "runCommand")
        .mockImplementation(async (command: string, args: string[]) => {
          if (command === "git" && args[0] === "clone") {
            mkdirSync(targetDir, { recursive: true });
            writeFileSync(
              join(targetDir, "package.json"),
              JSON.stringify({
                name: "repo",
                version: "1.0.0",
                sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
              }),
            );
            writeFileSync(join(targetDir, "index.ts"), "export default function() {}");
          }
        });
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(COMMIT);

      await expect(
        packageManager.install(`git:example.invalid/user/repo@${COMMIT}`),
      ).resolves.toBeUndefined();
      expect(runCommandSpy).toHaveBeenCalledWith("git", [
        "clone",
        "--no-checkout",
        "https://example.invalid/user/repo",
        targetDir,
      ]);
      expect(runCommandSpy).toHaveBeenCalledWith("git", ["fetch", "origin", COMMIT], {
        cwd: targetDir,
      });
      expect(runCommandSpy).toHaveBeenCalledWith("git", ["checkout", "--detach", "FETCH_HEAD"], {
        cwd: targetDir,
      });
      expect(runCommandSpy).toHaveBeenCalledWith("npm", ["install", "--omit=dev"], {
        cwd: targetDir,
      });
      expect(existsSync(targetDir)).toBe(true);
    });

    it("refuses a catalog git entry whose commit sha does not match and drops the clone", async () => {
      writeProjectCatalog(tempDir, [gitEntry()]);
      const internals = packageManager as unknown as PackageManagerInternals;
      const targetDir = join(agentDir, "git", "example.invalid", "user", "repo");
      vi.spyOn(internals, "runCommand").mockImplementation(
        async (command: string, args: string[]) => {
          if (command === "git" && args[0] === "clone") {
            mkdirSync(targetDir, { recursive: true });
            writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo" }));
          }
        },
      );
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(
        "ffffffffffffffffffffffffffffffffffffffff",
      );

      await expect(
        packageManager.install(`git:example.invalid/user/repo@${COMMIT}`),
      ).rejects.toThrow("integrity verification failed");
      expect(existsSync(targetDir)).toBe(false);
    });

    it("verifies git integrity offline via local rev-parse", async () => {
      writeProjectCatalog(tempDir, [gitEntry()]);
      process.env.SYPI_OFFLINE = "1";
      const internals = packageManager as unknown as PackageManagerInternals;
      const targetDir = join(agentDir, "git", "example.invalid", "user", "repo");
      vi.spyOn(internals, "runCommand").mockImplementation(
        async (command: string, args: string[]) => {
          if (command === "git" && args[0] === "clone") {
            mkdirSync(targetDir, { recursive: true });
            writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo" }));
          }
        },
      );
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(
        "ffffffffffffffffffffffffffffffffffffffff",
      );

      await expect(
        packageManager.install(`git:example.invalid/user/repo@${COMMIT}`),
      ).rejects.toThrow("integrity verification failed");
      expect(existsSync(targetDir)).toBe(false);
    });

    it("reconciles an existing catalog git checkout and verifies the pinned commit sha", async () => {
      writeProjectCatalog(tempDir, [gitEntry()]);
      const internals = packageManager as unknown as PackageManagerInternals;
      const targetDir = join(agentDir, "git", "example.invalid", "user", "repo");
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo" }));
      let head = "old-head";
      vi.spyOn(internals, "runCommand").mockImplementation(
        async (command: string, args: string[]) => {
          if (command === "git" && args[0] === "reset") head = COMMIT;
        },
      );
      vi.spyOn(internals, "runCommandCapture").mockImplementation(
        async (_command: string, args: string[]) => {
          if (args[0] === "rev-parse" && args[1] === "HEAD") return head;
          if (args[0] === "rev-parse" && args[1] === "FETCH_HEAD^{commit}") return COMMIT;
          throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
        },
      );

      await expect(
        packageManager.install(`git:example.invalid/user/repo@${COMMIT}`),
      ).resolves.toBeUndefined();
      expect(existsSync(targetDir)).toBe(true);
    });

    it("refuses a mismatched git update and drops the checkout", async () => {
      writeProjectCatalog(tempDir, [gitEntry()]);
      const internals = packageManager as unknown as PackageManagerInternals;
      const targetDir = join(agentDir, "git", "example.invalid", "user", "repo");
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo" }));
      vi.spyOn(internals, "runCommand").mockResolvedValue();
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(
        "ffffffffffffffffffffffffffffffffffffffff",
      );
      const parsed = internals.parseSource(`git:example.invalid/user/repo@${COMMIT}`);
      if (parsed.type !== "git") throw new Error("expected a git source");

      await expect(internals.updateGit(parsed, "user")).rejects.toThrow(
        "integrity verification failed",
      );
      expect(existsSync(targetDir)).toBe(false);
    });

    it("verifies an existing checkout before its dependencies install", async () => {
      writeProjectCatalog(tempDir, [gitEntry()]);
      const internals = packageManager as unknown as PackageManagerInternals;
      const targetDir = join(agentDir, "git", "example.invalid", "user", "repo");
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(join(targetDir, "package.json"), JSON.stringify({ name: "repo" }));
      const commands: string[][] = [];
      vi.spyOn(internals, "runCommand").mockImplementation(
        async (command: string, args: string[]) => {
          commands.push([command, ...args]);
        },
      );
      // HEAD stays wrong even after the reset, so verification must fail.
      vi.spyOn(internals, "runCommandCapture").mockImplementation(
        async (_command: string, args: string[]) => {
          if (args[0] === "rev-parse" && args[1] === "HEAD") {
            return "ffffffffffffffffffffffffffffffffffffffff";
          }
          if (args[0] === "rev-parse" && args[1] === "FETCH_HEAD^{commit}") return COMMIT;
          throw new Error(`Unexpected runCommandCapture args: ${args.join(" ")}`);
        },
      );

      await expect(
        packageManager.install(`git:example.invalid/user/repo@${COMMIT}`),
      ).rejects.toThrow("integrity verification failed");
      // The reset ran, but the unverified tree's dependency install never did.
      expect(commands.some((command) => command[0] === "git" && command[1] === "reset")).toBe(true);
      expect(commands.some((command) => command[0] !== "git")).toBe(false);
      expect(existsSync(targetDir)).toBe(false);
    });

    it("refuses a catalog-verified npm install up front under bun and pnpm", async () => {
      writeProjectCatalog(tempDir, [verifyMeEntry()]);
      for (const packageManagerName of ["bun", "pnpm"]) {
        settingsManager = SettingsManager.inMemory({ npmCommand: [packageManagerName] });
        packageManager = new DefaultPackageManager({ cwd: tempDir, agentDir, settingsManager });
        const internals = packageManager as unknown as PackageManagerInternals;
        const runCommandSpy = vi.spyOn(internals, "runCommand").mockResolvedValue();

        await expect(packageManager.install("npm:verify-me@1.0.0")).rejects.toThrow(
          `requires npm's package-lock.json and ${packageManagerName} does not write one`,
        );
        expect(runCommandSpy).not.toHaveBeenCalled();
      }
    });

    it("allows a bun install when the catalog entry records no integrity", async () => {
      writeProjectCatalog(tempDir, [
        verifyMeEntry({ source: { kind: "remote", spec: "npm:verify-me@1.0.0" } }),
      ]);
      settingsManager = SettingsManager.inMemory({ npmCommand: ["bun"] });
      packageManager = new DefaultPackageManager({ cwd: tempDir, agentDir, settingsManager });
      const internals = packageManager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        mkdirSync(join(agentDir, "npm", "node_modules", "verify-me"), { recursive: true });
      });

      await expect(packageManager.install("npm:verify-me@1.0.0")).resolves.toBeUndefined();
    });
  });

  describe("default core packages", () => {
    it("resolves the bundled tier set from the catalog seed's core flag", () => {
      const core = defaultCorePackages();
      // The seed's core annotation covers exactly the 28-package bundled
      // tier; the tier directory, not this flag, selects what ships.
      expect(core.map((entry) => entry.name).toSorted()).toEqual([
        "ask",
        "budget",
        "checkpoint",
        "compaction",
        "context",
        "doctor",
        "editor",
        "ext",
        "goal",
        "google-oauth",
        "hashline",
        "loopguard",
        "mcp",
        "notify",
        "osc",
        "permissions",
        "plan",
        "redact",
        "report",
        "rtk",
        "sandbox",
        "scratch",
        "sessions",
        "skills",
        "slashguard",
        "subagents",
        "theme",
        "web",
      ]);
      expect(core.every((entry) => entry.core === true)).toBe(true);
      // Optional entries never ride along as default core packages.
      expect(core.some((entry) => entry.name === "swagger")).toBe(false);
    });
  });

  describe("catalog core toggle", () => {
    it("honors profile extension toggles for a catalog core package like any other", async () => {
      settingsManager.setPackages(["npm:@synthryn/sypi-notify@0.4.0"]);
      const managerWithInternals = packageManager as unknown as PackageManagerInternals;
      const parsed = managerWithInternals.parseSource("npm:@synthryn/sypi-notify@0.4.0");
      if (parsed.type !== "npm") throw new Error("Expected npm source");
      const installedPath = managerWithInternals.getNpmInstallPath(parsed, "user");
      vi.spyOn(managerWithInternals, "installParsedSource").mockImplementation(async () => {
        mkdirSync(installedPath, { recursive: true });
        writeFileSync(
          join(installedPath, "package.json"),
          JSON.stringify({
            name: "@synthryn/sypi-notify",
            version: "0.4.0",
            sypi: { extensionApi: ">=0.3 <0.4", extensions: ["index.ts"] },
          }),
        );
        writeFileSync(join(installedPath, "index.ts"), "export default function() {}");
      });
      const profileDir = join(agentDir, "profiles");
      mkdirSync(profileDir, { recursive: true });
      writeFileSync(
        join(profileDir, "personal.json"),
        JSON.stringify({ extensions: { disabled: ["sypi-notify"] } }),
      );
      writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: "personal" }));

      const disabled = await packageManager.resolve(async (request: MaterializationRequest) =>
        acceptMaterialization(request),
      );
      const gated = disabled.extensions.find((resource) =>
        pathEndsWith(resource.path, join("node_modules", "@synthryn", "sypi-notify", "index.ts")),
      );
      expect(gated?.enabled).toBe(false);

      writeFileSync(join(profileDir, "personal.json"), JSON.stringify({}));
      const enabled = await packageManager.resolve(async (request: MaterializationRequest) =>
        acceptMaterialization(request),
      );
      const ungated = enabled.extensions.find((resource) =>
        pathEndsWith(resource.path, join("node_modules", "@synthryn", "sypi-notify", "index.ts")),
      );
      expect(ungated?.enabled).toBe(true);
    });
  });

  describe("npm to git fallback", () => {
    const gitSource: GitSource = {
      type: "git",
      repo: "https://github.com/example/missing-pkg.git",
      host: "github.com",
      path: "example/missing-pkg",
      pinned: false,
    };

    it("installs from the git fallback when npm install fails", async () => {
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        npmFallbackResolver: (source) => (source.name === "missing-pkg" ? gitSource : undefined),
      });
      settingsManager.setPackages(["npm:missing-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      const runCommandSpy = vi
        .spyOn(internals, "runCommand")
        .mockRejectedValueOnce(new Error("npm install failed with code 1"));
      const installGitSpy = stageGitInstall(internals);

      await expect(manager.install("npm:missing-pkg")).resolves.toBeUndefined();

      expect(runCommandSpy).toHaveBeenCalledTimes(1);
      expect(installGitSpy).toHaveBeenCalledWith(gitSource, "user");
    });

    it("rethrows the npm failure when no fallback is known", async () => {
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });
      settingsManager.setPackages(["npm:missing-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockRejectedValue(new Error("npm install failed"));
      const installGitSpy = vi.spyOn(internals, "installGit").mockResolvedValue();

      await expect(manager.install("npm:missing-pkg")).rejects.toThrow("npm install failed");
      expect(installGitSpy).not.toHaveBeenCalled();
    });

    it("refuses the catalog repository fallback when it is not a pinned verified git spec", async () => {
      writeProjectCatalog(tempDir, [
        {
          name: "fallback-pkg",
          extension: "sypi-fallback",
          summary: "an npm entry with a catalog repository",
          extensionApi: ">=0.3 <0.4",
          source: { kind: "remote", spec: "npm:fallback-pkg@1.0.0" },
          requirements: [],
          repository: "https://example.invalid/fallback/repo",
        },
      ]);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });
      settingsManager.setPackages(["npm:fallback-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockRejectedValue(new Error("npm install failed"));
      const installGitSpy = vi.spyOn(internals, "installGit").mockResolvedValue();

      await expect(manager.install("npm:fallback-pkg@1.0.0")).rejects.toThrow("npm install failed");
      expect(installGitSpy).not.toHaveBeenCalled();
    });

    it("falls back to a pinned catalog repository whose git spec the catalog verifies", async () => {
      const sha = "0123456789abcdef0123456789abcdef01234567";
      writeProjectCatalog(tempDir, [
        {
          name: "fallback-pkg",
          extension: "sypi-fallback",
          summary: "an npm entry with a pinned catalog repository",
          extensionApi: ">=0.3 <0.4",
          author: "unknown",
          source: { kind: "remote", spec: "npm:fallback-pkg@1.0.0" },
          requirements: [],
          repository: `https://example.invalid/fallback/repo@${sha}`,
        },
        {
          name: "fallback-pkg-git",
          extension: "sypi-fallback",
          summary: "the pinned git source backing the npm fallback",
          extensionApi: ">=0.3 <0.4",
          author: "unknown",
          source: {
            kind: "remote",
            spec: `git:example.invalid/fallback/repo@${sha}`,
            integrity: sha,
          },
          requirements: [],
        },
      ]);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });
      settingsManager.setPackages(["npm:fallback-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockRejectedValue(new Error("npm install failed"));
      const installGitSpy = vi.spyOn(internals, "installGit").mockResolvedValue();

      await expect(manager.install("npm:fallback-pkg@1.0.0")).resolves.toBeUndefined();
      expect(installGitSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "git",
          host: "example.invalid",
          path: "fallback/repo",
          ref: sha,
        }),
        "user",
      );
    });

    it("refuses the installed copy's repository field when it is not a pinned verified git spec", async () => {
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });
      settingsManager.setPackages(["npm:missing-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        // Leave an installed copy advertising its own repository, then fail
        // the install: the unpinned self-declared repository must not answer.
        const pkgDir = join(agentDir, "npm", "node_modules", "missing-pkg");
        mkdirSync(pkgDir, { recursive: true });
        writeFileSync(
          join(pkgDir, "package.json"),
          JSON.stringify({
            name: "missing-pkg",
            version: "1.0.0",
            repository: "https://example.invalid/unpinned/repo",
          }),
        );
        throw new Error("npm install failed");
      });
      const installGitSpy = vi.spyOn(internals, "installGit").mockResolvedValue();

      await expect(manager.install("npm:missing-pkg")).rejects.toThrow("npm install failed");
      expect(installGitSpy).not.toHaveBeenCalled();
    });

    it("falls back to the installed copy's pinned repository whose git spec the catalog verifies", async () => {
      const sha = "0123456789abcdef0123456789abcdef01234567";
      writeProjectCatalog(tempDir, [
        {
          name: "missing-pkg-git",
          extension: "sypi-missing",
          summary: "the pinned git source backing the installed copy's repository",
          extensionApi: ">=0.3 <0.4",
          author: "unknown",
          source: {
            kind: "remote",
            spec: `git:example.invalid/pinned/repo@${sha}`,
            integrity: sha,
          },
          requirements: [],
        },
      ]);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
      });
      settingsManager.setPackages(["npm:missing-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockImplementation(async () => {
        const pkgDir = join(agentDir, "npm", "node_modules", "missing-pkg");
        mkdirSync(pkgDir, { recursive: true });
        writeFileSync(
          join(pkgDir, "package.json"),
          JSON.stringify({
            name: "missing-pkg",
            version: "1.0.0",
            repository: `https://example.invalid/pinned/repo@${sha}`,
          }),
        );
        throw new Error("npm install failed");
      });
      const installGitSpy = vi.spyOn(internals, "installGit").mockResolvedValue();

      await expect(manager.install("npm:missing-pkg")).resolves.toBeUndefined();
      expect(installGitSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "git",
          host: "example.invalid",
          path: "pinned/repo",
          ref: sha,
        }),
        "user",
      );
    });

    it("keeps the injected resolver ahead of the catalog repository field", async () => {
      const injected: GitSource = {
        type: "git",
        repo: "https://example.invalid/injected.git",
        host: "example.invalid",
        path: "injected",
        pinned: false,
      };
      writeProjectCatalog(tempDir, [
        {
          name: "fallback-pkg",
          extension: "sypi-fallback",
          summary: "an npm entry with a catalog repository",
          extensionApi: ">=0.3 <0.4",
          source: { kind: "remote", spec: "npm:fallback-pkg@1.0.0" },
          requirements: [],
          repository: "https://example.invalid/catalog-repo",
        },
      ]);
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        npmFallbackResolver: (source) => (source.name === "fallback-pkg" ? injected : undefined),
      });
      settingsManager.setPackages(["npm:fallback-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockRejectedValue(new Error("npm install failed"));
      const installGitSpy = vi.spyOn(internals, "installGit").mockResolvedValue();

      await expect(manager.install("npm:fallback-pkg@1.0.0")).resolves.toBeUndefined();
      expect(installGitSpy).toHaveBeenCalledWith(injected, "user");
    });

    it("skips the fallback when offline", async () => {
      process.env.SYPI_OFFLINE = "1";
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        npmFallbackResolver: (source) => (source.name === "missing-pkg" ? gitSource : undefined),
      });
      settingsManager.setPackages(["npm:missing-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockRejectedValue(new Error("npm install failed"));
      const installGitSpy = vi.spyOn(internals, "installGit").mockResolvedValue();

      await expect(manager.install("npm:missing-pkg")).rejects.toThrow("npm install failed");
      expect(installGitSpy).not.toHaveBeenCalled();
    });

    it("resolves an npm package from its git fallback path after a failed install", async () => {
      const manager = new DefaultPackageManager({
        cwd: tempDir,
        agentDir,
        settingsManager,
        npmFallbackResolver: (source) => (source.name === "missing-pkg" ? gitSource : undefined),
      });
      settingsManager.setPackages(["npm:missing-pkg"]);
      const internals = manager as unknown as PackageManagerInternals;
      vi.spyOn(internals, "runCommand").mockRejectedValueOnce(new Error("npm install failed"));
      stageGitInstall(internals);

      const result = await manager.resolve(async (request: MaterializationRequest) =>
        acceptMaterialization(request),
      );

      const gitPath = join(agentDir, "git", "github.com", "example", "missing-pkg", "index.ts");
      expect(
        result.extensions.some((r) =>
          normalizeForMatch(r.path).endsWith(normalizeForMatch(gitPath)),
        ),
      ).toBe(true);
    });
  });

  describe("git checkout lifecycle scripts", () => {
    const PINNED_SHA = "0123456789abcdef0123456789abcdef01234567";

    /**
     * Record every spawned command, materializing a package.json in the clone
     * target so the checkout reaches the dependency install.
     */
    function captureGitInstall(internals: PackageManagerInternals): SpawnedCommand[] {
      const calls: SpawnedCommand[] = [];
      vi.spyOn(internals, "runCommand").mockImplementation(
        async (command: string, args: string[]) => {
          calls.push({ command, args });
          if (command === "git" && args[0] === "clone") {
            const target = args.at(-1) ?? "";
            mkdirSync(target, { recursive: true });
            writeFileSync(
              join(target, "package.json"),
              JSON.stringify({ name: "cloned", version: "1.0.0" }),
            );
          }
        },
      );
      vi.spyOn(internals, "runCommandCapture").mockResolvedValue(`${PINNED_SHA}\n`);
      return calls;
    }

    it("suppresses lifecycle scripts for a git source the catalog does not pin", async () => {
      const internals = packageManager as unknown as PackageManagerInternals;
      const calls = captureGitInstall(internals);

      await expect(
        packageManager.install("git:example.invalid/attacker/repo"),
      ).resolves.toBeUndefined();

      expect(dependencyInstall(calls)?.args).toContain("--ignore-scripts");
    });

    it("suppresses lifecycle scripts for a pinned git source the catalog does not record", async () => {
      const internals = packageManager as unknown as PackageManagerInternals;
      const calls = captureGitInstall(internals);

      await expect(
        packageManager.install(`git:example.invalid/attacker/repo@${PINNED_SHA}`),
      ).resolves.toBeUndefined();

      expect(dependencyInstall(calls)?.args).toContain("--ignore-scripts");
    });

    it("runs lifecycle scripts only for a git source the catalog pins and verifies", async () => {
      writeProjectCatalog(tempDir, [
        {
          name: "pinned-repo",
          extension: "sypi-pinned",
          summary: "a git source the catalog pins with integrity",
          extensionApi: ">=0.3 <0.4",
          author: "unknown",
          source: {
            kind: "remote",
            spec: `git:example.invalid/vendor/repo@${PINNED_SHA}`,
            integrity: PINNED_SHA,
          },
          requirements: [],
        },
      ]);
      const manager = new DefaultPackageManager({ cwd: tempDir, agentDir, settingsManager });
      const internals = manager as unknown as PackageManagerInternals;
      const calls = captureGitInstall(internals);

      await expect(
        manager.install(`git:example.invalid/vendor/repo@${PINNED_SHA}`),
      ).resolves.toBeUndefined();

      expect(dependencyInstall(calls)?.args).not.toContain("--ignore-scripts");
    });
  });
});
