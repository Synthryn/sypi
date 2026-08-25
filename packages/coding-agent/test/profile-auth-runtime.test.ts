import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentSessionServices } from "../src/core/agent-session-services.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { profileAuthPaths } from "../src/core/profile-auth.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

let root: string;
let agentDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-profile-auth-runtime-"));
  agentDir = join(root, "state");
  cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(agentDir, "profiles", "work.json"), "{}\n");
  writeFileSync(join(agentDir, "profiles", "personal.json"), "{}\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function selectProfile(name: string): void {
  writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: name }));
}

async function inMemoryRuntime(): Promise<ModelRuntime> {
  return await ModelRuntime.create({ credentials: AuthStorage.inMemory(), modelsPath: null });
}

const resourceLoaderOptions = {
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
} as const;

describe("profile auth runtime paths", () => {
  it("uses a distinct effective-profile auth and models path for service construction", async () => {
    const runtime = await inMemoryRuntime();
    const create = vi.spyOn(ModelRuntime, "create").mockResolvedValue(runtime);
    const settingsManager = SettingsManager.create(cwd, agentDir);

    try {
      selectProfile("work");
      await createAgentSessionServices({ cwd, agentDir, settingsManager, resourceLoaderOptions });
      selectProfile("personal");
      await createAgentSessionServices({ cwd, agentDir, settingsManager, resourceLoaderOptions });

      expect(create).toHaveBeenNthCalledWith(1, {
        authPath: profileAuthPaths(agentDir, "work").authPath,
        modelsPath: profileAuthPaths(agentDir, "work").modelsPath,
      });
      expect(create).toHaveBeenNthCalledWith(2, {
        authPath: profileAuthPaths(agentDir, "personal").authPath,
        modelsPath: profileAuthPaths(agentDir, "personal").modelsPath,
      });
    } finally {
      create.mockRestore();
    }
  });

  it("uses a trusted project pin for direct SDK construction and preserves caller paths", async () => {
    const runtime = await inMemoryRuntime();
    const create = vi.spyOn(ModelRuntime, "create").mockResolvedValue(runtime);
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(join(cwd, ".sypi", "profile"), "work\n");
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const extensionsResult = await createTestExtensionsResult([], cwd);
    const resourceLoader = createTestResourceLoader({ extensionsResult });
    const explicitAuthPath = join(root, "custom", "auth.json");
    const explicitModelsPath = join(root, "custom", "models.json");

    const profileSession = await createAgentSession({
      cwd,
      agentDir,
      settingsManager,
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader,
      noTools: "all",
    });
    try {
      expect(create).toHaveBeenLastCalledWith({
        authPath: profileAuthPaths(agentDir, "work").authPath,
        modelsPath: profileAuthPaths(agentDir, "work").modelsPath,
      });
    } finally {
      profileSession.session.dispose();
    }

    const explicitPathSession = await createAgentSession({
      cwd,
      agentDir,
      settingsManager,
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader,
      noTools: "all",
      authPath: explicitAuthPath,
      modelsPath: explicitModelsPath,
    });
    try {
      expect(create).toHaveBeenLastCalledWith({
        authPath: explicitAuthPath,
        modelsPath: explicitModelsPath,
      });
    } finally {
      explicitPathSession.session.dispose();
      create.mockRestore();
    }
  });

  it("does not construct a replacement runtime when callers supply one", async () => {
    const runtime = await inMemoryRuntime();
    const create = vi.spyOn(ModelRuntime, "create");
    const settingsManager = SettingsManager.create(cwd, agentDir);
    const extensionsResult = await createTestExtensionsResult([], cwd);
    const resourceLoader = createTestResourceLoader({ extensionsResult });

    try {
      await createAgentSessionServices({
        cwd,
        agentDir,
        settingsManager,
        modelRuntime: runtime,
        authPath: join(root, "ignored-service-auth.json"),
        modelsPath: join(root, "ignored-service-models.json"),
        resourceLoaderOptions,
      });
      const result = await createAgentSession({
        cwd,
        agentDir,
        settingsManager,
        modelRuntime: runtime,
        authPath: join(root, "ignored-sdk-auth.json"),
        modelsPath: join(root, "ignored-sdk-models.json"),
        sessionManager: SessionManager.inMemory(cwd),
        resourceLoader,
        noTools: "all",
      });
      result.session.dispose();

      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });
});
