import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentSessionServices } from "../src/core/agent-session-services.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

let root: string;
let agentDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-agent-session-services-"));
  agentDir = join(root, "state");
  cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeProfile(name: string, body: Readonly<Record<string, unknown>>): void {
  writeFileSync(join(agentDir, "profiles", `${name}.json`), JSON.stringify(body));
}

function setActiveProfile(name: string): void {
  writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: name }));
}

async function createModelRuntime(): Promise<ModelRuntime> {
  return ModelRuntime.create({ credentials: AuthStorage.inMemory(), modelsPath: null });
}

const resourceLoaderOptions = {
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
} as const;

describe("createAgentSessionServices profile context", () => {
  it("captures trusted project profile resolution and the requested generation", async () => {
    writeProfile("personal", { model: "global", theme: { name: "day" } });
    writeProfile("work", { model: "pinned", theme: { name: "work", contrast: "low" } });
    setActiveProfile("personal");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(join(cwd, ".sypi", "profile"), "work\n");
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ model: "project", theme: { contrast: "high" } }),
    );
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });

    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      modelRuntime: await createModelRuntime(),
      runtimeGeneration: 12,
      resourceLoaderOptions,
    });

    expect(services.profileContext).toMatchObject({
      profileName: "work",
      projectTrusted: true,
      runtimeGeneration: 12,
      effectiveProfile: {
        model: "project",
        theme: { name: "work", contrast: "high" },
      },
    });

    writeFileSync(join(cwd, ".sypi", "profile.json"), JSON.stringify({ model: "changed" }));
    expect(services.profileContext.effectiveProfile["model"]).toBe("project");
  });

  it("preserves existing construction options with generation zero", async () => {
    writeProfile("trusted", { mode: "compatible" });

    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      modelRuntime: await createModelRuntime(),
      resourceLoaderOptions,
    });

    expect(services.profileContext).toMatchObject({
      profileName: "trusted",
      projectTrusted: true,
      runtimeGeneration: 0,
      effectiveProfile: { mode: "compatible" },
    });
  });
});
