import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { DefaultPackageManager, type ResolvedPaths } from "../src/core/package-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { InMemorySettingsStorage } from "../src/core/settings-storage.ts";
import { ProjectTrustStore } from "../src/core/trust-manager.ts";
import { main } from "../src/main.ts";
import { ConfigSelectorComponent } from "../src/modes/interactive/components/config-selector.ts";
import { handlePackageCommand } from "../src/package-manager-cli.ts";
import type * as selfUpdateModule from "../src/core/self-update.ts";
import { allowNetwork } from "./test-network-env.ts";

// The real channel probe shells out to npm/brew and depends on the ambient
// environment (npm run leaks npm_config_prefix); pin detection to "unknown"
// so the CLI path is deterministic and never spawns a real update.
vi.mock("../src/core/self-update.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof selfUpdateModule>();
  return {
    ...actual,
    detectInstallChannel: vi.fn<() => Promise<selfUpdateModule.InstallChannel>>(
      async () => "unknown",
    ),
  };
});

async function runPackageCommandDirectly(args: string[]): Promise<void> {
  expect(await handlePackageCommand(args)).toBe(true);
}

function extensionPaths(
  packageRoot: string,
  source: string,
  scope: "user" | "project",
  names: string[],
): ResolvedPaths {
  return {
    extensions: names.map((name) => ({
      path: join(packageRoot, "extensions", name),
      enabled: true,
      metadata: { source, scope, origin: "package", baseDir: packageRoot },
    })),
    skills: [],
    prompts: [],
    themes: [],
  };
}

function writeValidExtensionPackage(root: string): void {
  const extensionsDir = join(root, "extensions");
  mkdirSync(extensionsDir, { recursive: true });
  writeFileSync(join(extensionsDir, "index.ts"), "export default function extension() {}\n");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["extensions/index.ts"] } }),
  );
}

describe("package commands", () => {
  let tempDir: string;
  let agentDir: string;
  let projectDir: string;
  let packageDir: string;
  let originalCwd: string;
  let originalAgentDir: string | undefined;
  let originalExitCode: typeof process.exitCode;
  let originalExecPath: string;

  beforeEach(() => {
    allowNetwork();
    tempDir = join(
      tmpdir(),
      `sypi-package-commands-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    agentDir = join(tempDir, "agent");
    projectDir = join(tempDir, "project");
    packageDir = join(tempDir, "local-package");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(packageDir, { recursive: true });
    writeValidExtensionPackage(packageDir);

    originalCwd = process.cwd();
    originalAgentDir = process.env[ENV_AGENT_DIR];
    originalExitCode = process.exitCode;
    originalExecPath = process.execPath;
    process.exitCode = undefined;
    vi.spyOn(process, "exit").mockImplementation(((code?: string | number | null) => {
      if (code === undefined || code === null || Number(code) === 0) {
        process.exitCode = undefined;
      } else {
        process.exitCode = code;
      }
      return undefined as never;
    }) as typeof process.exit);
    process.env[ENV_AGENT_DIR] = agentDir;
    process.chdir(projectDir);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.chdir(originalCwd);
    process.exitCode = originalExitCode;
    if (originalAgentDir === undefined) {
      Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    } else {
      process.env[ENV_AGENT_DIR] = originalAgentDir;
    }
    Object.defineProperty(process, "execPath", { value: originalExecPath, configurable: true });
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("should persist global relative local package paths relative to settings.json", async () => {
    const relativePkgDir = join(projectDir, "packages", "local-package");
    mkdirSync(relativePkgDir, { recursive: true });
    writeValidExtensionPackage(relativePkgDir);

    await main(["install", "--accept-requirements", "./packages/local-package"]);

    const settingsPath = join(agentDir, "settings.json");
    const settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as { packages?: string[] };
    expect(settings.packages?.length).toBe(1);
    const stored = settings.packages?.[0] ?? "";
    const resolvedFromSettings = realpathSync(join(agentDir, stored));
    expect(resolvedFromSettings).toBe(realpathSync(relativePkgDir));
  });

  it("should remove local packages using a path with a trailing slash", async () => {
    await main(["install", "--accept-requirements", `${packageDir}/`]);

    const settingsPath = join(agentDir, "settings.json");
    const installedSettings = JSON.parse(readFileSync(settingsPath, "utf-8")) as {
      packages?: string[];
    };
    expect(installedSettings.packages?.length).toBe(1);

    await main(["remove", `${packageDir}/`]);

    const removedSettings = JSON.parse(readFileSync(settingsPath, "utf-8")) as {
      packages?: string[];
    };
    expect(removedSettings.packages ?? []).toHaveLength(0);
  });

  it("skips untrusted project package settings", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({ packages: ["npm:@project/pkg"] }),
    );
    new ProjectTrustStore(agentDir).set(projectDir, false);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(main(["list"])).resolves.toBeUndefined();

      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stdout).toContain("No packages installed.");
      expect(stdout).not.toContain("Project packages:");
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("uses remembered project trust for list", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({ packages: ["npm:@project/pkg"] }),
    );
    new ProjectTrustStore(agentDir).set(projectDir, true);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(main(["list"])).resolves.toBeUndefined();

      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stdout).toContain("Project packages:");
      expect(stdout).toContain("npm:@project/pkg");
      expect(stdout).not.toContain("No packages installed.");
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("overrides remembered trust for list with --no-approve", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({ packages: ["npm:@project/pkg"] }),
    );
    new ProjectTrustStore(agentDir).set(projectDir, true);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(main(["list", "--no-approve"])).resolves.toBeUndefined();

      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stdout).toContain("No packages installed.");
      expect(stdout).not.toContain("Project packages:");
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("approves project trust for list with --approve", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({ packages: ["npm:@project/pkg"] }),
    );
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(main(["list", "--approve"])).resolves.toBeUndefined();

      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stdout).toContain("Project packages:");
      expect(stdout).toContain("npm:@project/pkg");
      expect(stdout).not.toContain("No packages installed.");
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("uses default project trust for list", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProjectTrust: "always" }),
    );
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({ packages: ["npm:@project/pkg"] }),
    );
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(main(["list"])).resolves.toBeUndefined();

      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stdout).toContain("Project packages:");
      expect(stdout).toContain("npm:@project/pkg");
      expect(stdout).not.toContain("No packages installed.");
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("uses project_trust extensions for package commands", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({ packages: ["npm:@project/pkg"] }),
    );
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(
        main(["list"], {
          extensionFactories: [
            (api) => {
              api.on("project_trust", () => ({ trusted: "yes" }));
            },
          ],
        }),
      ).resolves.toBeUndefined();

      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stdout).toContain("Project packages:");
      expect(stdout).toContain("npm:@project/pkg");
      expect(stdout).not.toContain("No packages installed.");
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("does not prompt or ask extensions for project trust during update", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProjectTrust: "always" }),
    );
    const fakeNpmPath = join(tempDir, "fake-project-npm.cjs");
    const recordPath = join(tempDir, "project-update.json");
    writeFileSync(
      fakeNpmPath,
      `const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(recordPath)},JSON.stringify(process.argv.slice(2)));`,
    );
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({
        packages: ["npm:fake-package"],
        npmCommand: [originalExecPath, fakeNpmPath],
      }),
    );
    let projectTrustCalled = false;
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(
        main(["update", "--extensions"], {
          extensionFactories: [
            (api) => {
              api.on("project_trust", () => {
                projectTrustCalled = true;
                return { trusted: "yes" };
              });
            },
          ],
        }),
      ).resolves.toBeUndefined();

      expect(projectTrustCalled).toBe(false);
      expect(existsSync(recordPath)).toBe(false);
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("uses saved project trust during update", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    const fakeNpmPath = join(tempDir, "fake-trusted-project-npm.cjs");
    const recordPath = join(tempDir, "trusted-project-update.json");
    writeFileSync(
      fakeNpmPath,
      `const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(recordPath)},JSON.stringify(process.argv.slice(2)));`,
    );
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({
        packages: ["npm:fake-package"],
        npmCommand: [originalExecPath, fakeNpmPath],
      }),
    );
    new ProjectTrustStore(agentDir).set(projectDir, true);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(main(["update", "--extensions"])).resolves.toBeUndefined();

      expect(existsSync(recordPath)).toBe(true);
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("lets trust.json override default project trust", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProjectTrust: "always" }),
    );
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({ packages: ["npm:@project/pkg"] }),
    );
    new ProjectTrustStore(agentDir).set(projectDir, false);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(main(["list"])).resolves.toBeUndefined();

      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stdout).toContain("No packages installed.");
      expect(stdout).not.toContain("Project packages:");
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("blocks local package changes when project is untrusted", async () => {
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(join(projectDir, ".sypi", "settings.json"), "{}");
    new ProjectTrustStore(agentDir).set(projectDir, false);
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      await expect(
        main(["install", "-l", "--accept-requirements", "./local-package"]),
      ).resolves.toBeUndefined();

      const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stderr).toContain(
        "package: project is not trusted; use --approve to modify local package config",
      );
      expect(process.exitCode).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("requires independent acceptance before an optional install writes state", async () => {
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const installSpy = vi.spyOn(DefaultPackageManager.prototype, "installAndPersist");

    try {
      await expect(main(["install", "--approve", packageDir])).resolves.toBeUndefined();

      const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stderr).toContain("external requirements are unknown");
      expect(stderr).toContain("run with your user privileges");
      expect(stderr).toContain("--accept-requirements");
      expect(installSpy).not.toHaveBeenCalled();
      expect(existsSync(join(agentDir, "settings.json"))).toBe(false);
      expect(process.exitCode).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("names a catalogued source's declared requirements instead of claiming none are known", async () => {
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const installSpy = vi.spyOn(DefaultPackageManager.prototype, "installAndPersist");

    try {
      await expect(
        main(["install", "--approve", "npm:@synthryn/sypi-swagger"]),
      ).resolves.toBeUndefined();

      const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stderr).toContain("swagger declares these external requirements in the catalog");
      expect(stderr).toContain("npm (system-tool)");
      expect(stderr).not.toContain("external requirements are unknown");
      expect(installSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("discloses direct-source requirements before an accepted installer call", async () => {
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const installSpy = vi
      .spyOn(DefaultPackageManager.prototype, "installAndPersist")
      .mockResolvedValue(undefined);

    await expect(main(["install", "--accept-requirements", packageDir])).resolves.toBeUndefined();

    const disclosureCall = errorSpy.mock.calls.findIndex(([message]) =>
      String(message).includes("external requirements are unknown"),
    );
    expect(disclosureCall).toBeGreaterThanOrEqual(0);
    expect(errorSpy.mock.invocationCallOrder[disclosureCall]).toBeLessThan(
      installSpy.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(errorSpy.mock.calls[disclosureCall]?.[0]).toEqual(
      expect.stringContaining("user privileges"),
    );
    expect(installSpy).toHaveBeenCalledOnce();
  });

  it("installs multiple packages in argv order and keeps successful items after a failure", async () => {
    const secondPackageDir = join(tempDir, "second-package");
    const failedPackageDir = join(tempDir, "failed-package");
    mkdirSync(secondPackageDir, { recursive: true });
    mkdirSync(failedPackageDir, { recursive: true });
    writeValidExtensionPackage(secondPackageDir);

    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      await expect(
        main(["install", "--accept-requirements", packageDir, failedPackageDir, secondPackageDir]),
      ).resolves.toBeUndefined();

      const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")) as {
        packages?: string[];
      };
      expect(settings.packages).toHaveLength(2);
      expect(settings.packages?.map((source) => realpathSync(source))).toEqual([
        realpathSync(packageDir),
        realpathSync(secondPackageDir),
      ]);
      expect(stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
        `Installed 2 packages: ${packageDir}, ${secondPackageDir}`,
      );
      expect(stderrSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
        `failed to install 1 package: ${failedPackageDir}`,
      );
      expect(process.exitCode).toBe(1);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });

  it("requires acceptance for every source before starting a multi-package install", async () => {
    const secondPackageDir = join(tempDir, "second-package");
    mkdirSync(secondPackageDir, { recursive: true });
    writeValidExtensionPackage(secondPackageDir);
    const installSpy = vi.spyOn(DefaultPackageManager.prototype, "installAndPersist");
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      await expect(main(["install", packageDir, secondPackageDir])).resolves.toBeUndefined();

      const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stderr).toContain(`for ${packageDir}`);
      expect(stderr).toContain(`for ${secondPackageDir}`);
      expect(stderr).toContain("--accept-requirements");
      expect(installSpy).not.toHaveBeenCalled();
      expect(existsSync(join(agentDir, "settings.json"))).toBe(false);
      expect(process.exitCode).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("allows local package install to initialize fresh project settings", async () => {
    await main(["install", "-l", "--accept-requirements", packageDir]);

    const settingsPath = join(projectDir, ".sypi", "settings.json");
    const settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as { packages?: string[] };
    expect(settings.packages?.length).toBe(1);
    const stored = settings.packages?.[0] ?? "";
    expect(realpathSync(join(projectDir, ".sypi", stored))).toBe(realpathSync(packageDir));
    expect(process.exitCode).toBeUndefined();
  });

  it("shows install subcommand help", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      await expect(main(["install", "--help"])).resolves.toBeUndefined();

      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stdout).toContain("Usage:");
      expect(stdout).toContain("sypi install <source>...");
      expect(errorSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    } finally {
      stdoutSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("refreshes only model catalogs with update --models", async () => {
    const refresh = vi.fn<() => Promise<{ aborted: boolean; errors: Map<string, Error> }>>(
      async () => ({ aborted: false, errors: new Map<string, Error>() }),
    );
    const create = vi
      .spyOn(ModelRuntime, "create")
      .mockResolvedValue({ refresh } as unknown as ModelRuntime);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await expect(runPackageCommandDirectly(["update", "--models"])).resolves.toBeUndefined();

    expect(create).toHaveBeenCalledWith({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
      allowModelNetwork: false,
    });
    expect(refresh).toHaveBeenCalledWith({
      allowNetwork: true,
      force: true,
      signal: expect.any(AbortSignal),
    });
    expect(stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
      "Model catalogs refreshed",
    );
    expect(errorSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it("rejects update --models combined with self-update", async () => {
    const create = vi.spyOn(ModelRuntime, "create");
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await expect(
      runPackageCommandDirectly(["update", "--models", "--self"]),
    ).resolves.toBeUndefined();

    expect(create).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
      "cannot determine how sypi was installed; run one of these to update:",
    );
    expect(process.exitCode).toBe(1);
  });

  it("cycles project package overrides in config local mode", async () => {
    const storage = new InMemorySettingsStorage();
    storage.withLock("global", () => JSON.stringify({ packages: ["npm:pi-tools"] }));
    const settingsManager = SettingsManager.fromStorage(storage, { projectTrusted: true });
    const resolvedPaths = extensionPaths(join(tempDir, "pkg"), "npm:pi-tools", "user", ["bar.ts"]);
    const selector = new ConfigSelectorComponent(
      { global: resolvedPaths, project: resolvedPaths },
      settingsManager,
      projectDir,
      agentDir,
      () => {},
      () => {},
      24,
      "project",
    );

    selector.getResourceList().handleInput(" ");
    expect(settingsManager.getProjectSettings().packages).toEqual([
      { source: "npm:pi-tools", autoload: false, extensions: ["-extensions/bar.ts"] },
    ]);

    selector.getResourceList().handleInput(" ");
    expect(settingsManager.getProjectSettings().packages).toEqual([
      { source: "npm:pi-tools", autoload: false, extensions: ["+extensions/bar.ts"] },
    ]);

    selector.getResourceList().handleInput(" ");
    expect(settingsManager.getProjectSettings().packages).toEqual([]);
  });

  it("shows a friendly error for unknown install options", async () => {
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      await expect(main(["install", "--unknown"])).resolves.toBeUndefined();

      const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stderr).toContain('package: unknown option --unknown for "install"');
      expect(stderr).toContain(
        'package: use "sypi --help" or "sypi install <source>... [-l] --accept-requirements [--approve|--no-approve]"',
      );
      expect(process.exitCode).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("shows a friendly error for missing install source", async () => {
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      await expect(main(["install"])).resolves.toBeUndefined();

      const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stderr).toContain("package: missing install source");
      expect(stderr).toContain("package: usage: sypi install <source>...");
      expect(stderr).not.toContain("at ");
      expect(process.exitCode).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("rejects every self-update form before settings or network work", async () => {
    const fetchMock = vi.fn<() => Promise<unknown>>();
    vi.stubGlobal("fetch", fetchMock);
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const createSettingsManager = vi.spyOn(SettingsManager, "create");

    try {
      for (const args of [
        ["update"],
        ["update", "--self"],
        ["update", "self"],
        ["update", "--all"],
      ]) {
        process.exitCode = undefined;
        await expect(runPackageCommandDirectly(args)).resolves.toBeUndefined();
        expect(process.exitCode).toBe(1);
      }
      expect(createSettingsManager).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
        "cannot determine how sypi was installed; run one of these to update:",
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("does not treat a package source as an inherited self-update alias", async () => {
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const createSettingsManager = vi.spyOn(SettingsManager, "create");

    try {
      await expect(main(["update", "pi"])).resolves.toBeUndefined();

      expect(createSettingsManager).toHaveBeenCalled();
      const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stderr).toContain("no matching package for pi");
      expect(stderr).not.toContain("cannot determine how sypi was installed");
      expect(process.exitCode).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("suggests the configured source when update input omits the npm prefix", async () => {
    const settingsPath = join(agentDir, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ packages: ["npm:pi-formatter"] }, null, 2));

    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    try {
      await expect(main(["update", "pi-formatter"])).resolves.toBeUndefined();

      const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
      const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("\n");
      expect(stderr).toContain("did you mean npm:pi-formatter");
      expect(stdout).not.toContain("Updated pi-formatter");
      expect(process.exitCode).toBe(1);

      const settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as { packages?: string[] };
      expect(settings.packages).toContain("npm:pi-formatter");
    } finally {
      errorSpy.mockRestore();
      stdoutSpy.mockRestore();
    }
  });

  it("keeps command and settings scope in malformed settings diagnostics", async () => {
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    writeFileSync(join(agentDir, "settings.json"), "{ malformed");

    await runPackageCommandDirectly(["list"]);
    expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
      "package: list global settings warning:",
    );

    errorSpy.mockClear();
    writeFileSync(join(agentDir, "settings.json"), "{}");
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(join(projectDir, ".sypi", "settings.json"), "{ malformed");
    new ProjectTrustStore(agentDir).set(projectDir, true);

    await runPackageCommandDirectly(["list"]);
    expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
      "package: list project settings warning:",
    );
  });

  it("preserves caught Error text and renders it as a warning", async () => {
    vi.spyOn(DefaultPackageManager.prototype, "update").mockRejectedValue(
      new Error("Exact package failure."),
    );
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await runPackageCommandDirectly(["update", "npm:test-package"]);

    const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
    expect(stderr).toBe("Exact package failure.\n");
    expect(process.exitCode).toBe(1);
  });
});
