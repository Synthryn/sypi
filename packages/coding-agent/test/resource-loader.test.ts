import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ExtensionRunner } from "../src/core/extensions/runner.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import type { Skill } from "../src/core/skills.ts";
import { createSyntheticSourceInfo } from "../src/core/source-info.ts";

import { createModelRegistry } from "./model-runtime-test-utils.ts";

describe("DefaultResourceLoader", () => {
  let tempDir: string;
  let agentDir: string;
  let cwd: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), `rl-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    agentDir = join(tempDir, "agent");
    cwd = join(tempDir, "project");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    const manifest = JSON.stringify({
      sypi: { extensionApi: ">=0.1", extensions: ["**/*.ts"] },
    });
    writeFileSync(join(tempDir, "package.json"), manifest);
    writeFileSync(join(agentDir, "package.json"), manifest);
    writeFileSync(join(cwd, "package.json"), manifest);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("reload", () => {
    it("should initialize with empty results before reload", () => {
      const loader = new DefaultResourceLoader({ cwd, agentDir });

      expect(loader.getExtensions().extensions).toEqual([]);
      expect(loader.getSkills().skills).toEqual([]);
      expect(loader.getPrompts().prompts).toEqual([]);
      expect(loader.getThemes().themes).toEqual([]);
    });

    it("loads a package-owned provider declaration through the native provider hook", async () => {
      const packageDir = join(tempDir, "provider-package");
      mkdirSync(packageDir, { recursive: true });
      writeFileSync(
        join(packageDir, "package.json"),
        JSON.stringify({
          name: "provider-package",
          sypi: {
            extensionApi: ">=0.4 <0.5",
            providerAuth: [
              {
                provider: "package-example",
                name: "Package Example",
                modes: ["api-key"],
                entry: "provider.ts",
              },
            ],
          },
        }),
      );
      writeFileSync(
        join(packageDir, "provider.ts"),
        `export default function(context) {
					if (Object.keys(context).some((key) => /credential|store|token/u.test(key))) {
						throw new Error("credential capability leaked");
					}
					return {
						id: context.provider,
						name: context.name,
						auth: { apiKey: { name: "Package key", resolve: async () => undefined } },
						getModels: () => [],
						stream: () => { throw new Error("unused"); },
						streamSimple: () => { throw new Error("unused"); },
					};
				}`,
      );
      const settingsManager = SettingsManager.inMemory();
      settingsManager.setPackages([packageDir]);
      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });

      await loader.reload();

      const result = loader.getExtensions();
      expect(result.errors).toEqual([]);
      expect(result.runtime.pendingNativeProviderRegistrations).toHaveLength(1);
      expect(result.runtime.pendingNativeProviderRegistrations[0]?.provider.id).toBe(
        "package-example",
      );
      expect(result.extensions.map((extension) => extension.path)).toContain(
        join(packageDir, "provider.ts"),
      );
    });

    it("should discover skills from agentDir", async () => {
      const skillsDir = join(agentDir, "skills");
      mkdirSync(skillsDir, { recursive: true });
      writeFileSync(
        join(skillsDir, "test-skill.md"),
        `---
name: test-skill
description: A test skill
---
Skill content here.`,
      );

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      const { skills } = loader.getSkills();
      expect(skills.some((s) => s.name === "test-skill")).toBe(true);
    });

    it("should ignore extra markdown files in auto-discovered skill dirs", async () => {
      const skillDir = join(agentDir, "skills", "pi-skills", "browser-tools");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        `---
name: browser-tools
description: Browser tools
---
Skill content here.`,
      );
      writeFileSync(join(skillDir, "EFFICIENCY.md"), "No frontmatter here");

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      const { skills, diagnostics } = loader.getSkills();
      expect(skills.some((s) => s.name === "browser-tools")).toBe(true);
      expect(diagnostics.some((d) => d.path?.endsWith("EFFICIENCY.md"))).toBe(false);
    });

    it("should discover prompts from agentDir", async () => {
      const promptsDir = join(agentDir, "prompts");
      mkdirSync(promptsDir, { recursive: true });
      writeFileSync(
        join(promptsDir, "test-prompt.md"),
        `---
description: A test prompt
---
Prompt content.`,
      );

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      const { prompts } = loader.getPrompts();
      expect(prompts.some((p) => p.name === "test-prompt")).toBe(true);
    });

    it("should prefer project resources over user on name collisions", async () => {
      const userPromptsDir = join(agentDir, "prompts");
      const projectPromptsDir = join(cwd, ".sypi", "prompts");
      mkdirSync(userPromptsDir, { recursive: true });
      mkdirSync(projectPromptsDir, { recursive: true });
      const userPromptPath = join(userPromptsDir, "commit.md");
      const projectPromptPath = join(projectPromptsDir, "commit.md");
      writeFileSync(userPromptPath, "User prompt");
      writeFileSync(projectPromptPath, "Project prompt");

      const userSkillDir = join(agentDir, "skills", "collision-skill");
      const projectSkillDir = join(cwd, ".sypi", "skills", "collision-skill");
      mkdirSync(userSkillDir, { recursive: true });
      mkdirSync(projectSkillDir, { recursive: true });
      const userSkillPath = join(userSkillDir, "SKILL.md");
      const projectSkillPath = join(projectSkillDir, "SKILL.md");
      writeFileSync(
        userSkillPath,
        `---
name: collision-skill
description: user
---
User skill`,
      );
      writeFileSync(
        projectSkillPath,
        `---
name: collision-skill
description: project
---
Project skill`,
      );

      const baseTheme = JSON.parse(
        readFileSync(
          join(process.cwd(), "src", "modes", "interactive", "theme", "dark.json"),
          "utf-8",
        ),
      ) as { name: string; vars?: Record<string, string> };
      baseTheme.name = "collision-theme";
      const userThemePath = join(agentDir, "themes", "collision.json");
      const projectThemePath = join(cwd, ".sypi", "themes", "collision.json");
      mkdirSync(join(agentDir, "themes"), { recursive: true });
      mkdirSync(join(cwd, ".sypi", "themes"), { recursive: true });
      writeFileSync(userThemePath, JSON.stringify(baseTheme, null, 2));
      if (baseTheme.vars) {
        baseTheme.vars.accent = "#ff00ff";
      }
      writeFileSync(projectThemePath, JSON.stringify(baseTheme, null, 2));

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      const prompt = loader.getPrompts().prompts.find((p) => p.name === "commit");
      expect(prompt?.filePath).toBe(projectPromptPath);

      const skill = loader.getSkills().skills.find((s) => s.name === "collision-skill");
      expect(skill?.filePath).toBe(projectSkillPath);

      const theme = loader.getThemes().themes.find((t) => t.name === "collision-theme");
      expect(theme?.sourcePath).toBe(projectThemePath);
    });

    it("should ignore symlinked legacy extension discovery directories", async () => {
      const sharedExtDir = join(tempDir, "shared-extensions");
      mkdirSync(sharedExtDir, { recursive: true });
      writeFileSync(
        join(sharedExtDir, "shared.ts"),
        `export default function(api) {
	api.registerCommand("shared", {
		description: "shared command",
		handler: async () => {},
	});
}`,
      );

      mkdirSync(agentDir, { recursive: true });
      mkdirSync(join(cwd, ".sypi"), { recursive: true });
      symlinkSync(sharedExtDir, join(agentDir, "extensions"), "dir");
      symlinkSync(sharedExtDir, join(cwd, ".sypi", "extensions"), "dir");

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      const extensionsResult = loader.getExtensions();
      expect(extensionsResult.extensions).toHaveLength(0);
      expect(extensionsResult.errors).toEqual([]);
    });

    it("should resolve registration settings through active profile trust", async () => {
      const extensionDir = join(agentDir, "extensions", "registration-settings");
      mkdirSync(extensionDir, { recursive: true });
      writeFileSync(
        join(extensionDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.2", extensions: ["index.ts"] } }),
      );
      writeFileSync(
        join(extensionDir, "index.ts"),
        `export default function(api) {
	const tracker = api.readRegistrationScopedSettings("tracker");
	api.registerFlag("tracker-read-only", {
		type: "boolean",
		default: tracker?.readOnly === true,
	});
	api.registerFlag("tracker-isolated", {
		type: "boolean",
		default: tracker !== undefined && !("sibling" in tracker),
	});
	api.registerFlag("tracker-frozen", {
		type: "boolean",
		default: tracker !== undefined && Object.isFrozen(tracker),
	});
}`,
      );
      const profilesDir = join(agentDir, "profiles");
      mkdirSync(profilesDir, { recursive: true });
      writeFileSync(
        join(profilesDir, "trusted.json"),
        JSON.stringify({
          tracker: { readOnly: false, inherited: true, nested: { source: "global" } },
          sibling: { secret: true },
        }),
      );
      mkdirSync(join(cwd, ".sypi"), { recursive: true });
      writeFileSync(
        join(cwd, ".sypi", "profile.json"),
        JSON.stringify({ tracker: { readOnly: true } }),
      );

      const settingsManager = SettingsManager.inMemory(
        { packages: [extensionDir] },
        { projectTrusted: false },
      );
      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
      await loader.reload();

      let extension = loader
        .getExtensions()
        .extensions.find((candidate) => candidate.resolvedPath === join(extensionDir, "index.ts"));
      expect(extension).toBeDefined();
      if (extension === undefined) throw new Error("registration settings fixture did not load");
      expect(extension.flags.get("tracker-read-only")?.default).toBe(false);
      expect(extension.flags.get("tracker-isolated")?.default).toBe(true);
      expect(extension.flags.get("tracker-frozen")?.default).toBe(true);

      settingsManager.setProjectTrusted(true);
      await loader.reload();
      extension = loader
        .getExtensions()
        .extensions.find((candidate) => candidate.resolvedPath === join(extensionDir, "index.ts"));
      expect(extension).toBeDefined();
      if (extension === undefined) throw new Error("registration settings fixture did not reload");
      expect(extension.flags.get("tracker-read-only")?.default).toBe(true);
      expect(extension.flags.get("tracker-frozen")?.default).toBe(true);
      expect(readFileSync(join(profilesDir, "trusted.json"), "utf-8")).toContain(
        '"readOnly":false',
      );
    });

    it("should return undefined for malformed registration settings", async () => {
      const extensionDir = join(agentDir, "extensions", "registration-settings");
      mkdirSync(extensionDir, { recursive: true });
      writeFileSync(
        join(extensionDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] } }),
      );
      writeFileSync(
        join(extensionDir, "index.ts"),
        `export default function(api) {
	api.registerFlag("tracker-available", {
		type: "boolean",
		default: api.readRegistrationScopedSettings("tracker") !== undefined,
	});
}`,
      );
      const profilesDir = join(agentDir, "profiles");
      mkdirSync(profilesDir, { recursive: true });
      writeFileSync(join(profilesDir, "trusted.json"), JSON.stringify({ tracker: "invalid" }));

      const settingsManager = SettingsManager.inMemory({ packages: [extensionDir] });
      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
      await loader.reload();

      const extension = loader
        .getExtensions()
        .extensions.find((candidate) => candidate.resolvedPath === join(extensionDir, "index.ts"));
      expect(extension?.flags.get("tracker-available")?.default).toBe(false);
    });

    it("should load user extensions before trust and reuse them after trust resolves", async () => {
      const userExtDir = join(agentDir, "extensions");
      const projectExtDir = join(cwd, ".sypi", "extensions");
      mkdirSync(userExtDir, { recursive: true });
      mkdirSync(projectExtDir, { recursive: true });
      writeFileSync(
        join(userExtDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["user.ts"] } }),
      );
      writeFileSync(
        join(projectExtDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["project.ts"] } }),
      );
      const loadCountKey = `__piTrustPreloadCount_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const projectLoadCountKey = `__piProjectTrustLoadCount_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const globalState = globalThis as typeof globalThis & Record<string, number | undefined>;

      writeFileSync(
        join(userExtDir, "user.ts"),
        `globalThis[${JSON.stringify(loadCountKey)}] = (globalThis[${JSON.stringify(loadCountKey)}] ?? 0) + 1;
export default function(api) {
	api.on("project_trust", () => ({ trusted: "yes" }));
	api.registerCommand("user-trust", {
		description: "user trust",
		handler: async () => {},
	});
}`,
      );
      writeFileSync(
        join(projectExtDir, "project.ts"),
        `globalThis[${JSON.stringify(projectLoadCountKey)}] = (globalThis[${JSON.stringify(projectLoadCountKey)}] ?? 0) + 1;
export default function(api) {
	api.registerCommand("project-trusted", {
		description: "project trusted",
		handler: async () => {},
	});
}`,
      );

      const settingsManager = SettingsManager.inMemory({ packages: [userExtDir] });
      settingsManager.setProjectPackages([projectExtDir]);
      await settingsManager.flush();
      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
      await loader.reload({
        resolveProjectTrust: async ({ extensionsResult }) => {
          expect(extensionsResult.extensions.map((extension) => extension.path)).toEqual([
            join(userExtDir, "user.ts"),
          ]);
          expect(globalState[projectLoadCountKey]).toBeUndefined();
          return true;
        },
      });

      const extensionsResult = loader.getExtensions();
      expect(extensionsResult.extensions.map((extension) => extension.path)).toEqual([
        join(cwd, ".sypi", "extensions", "project.ts"),
        join(userExtDir, "user.ts"),
      ]);
      expect(globalState[loadCountKey]).toBe(1);
      expect(globalState[projectLoadCountKey]).toBe(1);
      Reflect.deleteProperty(globalState, loadCountKey);
      Reflect.deleteProperty(globalState, projectLoadCountKey);
    });

    it.each([
      { global: false, project: true, trusted: true },
      { global: true, project: false, trusted: true },
      { global: true, project: false, trusted: false },
      { global: false, project: true, trusted: false },
    ])(
      "does not add core telemetry to the extension registry for global=$global project=$project trusted=$trusted",
      async ({ global, project, trusted }) => {
        writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enableTelemetry: global }));
        mkdirSync(join(cwd, ".sypi"), { recursive: true });
        writeFileSync(
          join(cwd, ".sypi", "settings.json"),
          JSON.stringify({ enableTelemetry: project }),
        );
        const settingsManager = SettingsManager.create(cwd, agentDir);
        const loader = new DefaultResourceLoader({
          cwd,
          agentDir,
          settingsManager,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
        });

        await loader.reload({ resolveProjectTrust: async () => trusted });

        expect(
          loader
            .getExtensions()
            .extensions.some((extension) => extension.path === "<inline:core-telemetry>"),
        ).toBe(false);
      },
    );

    it("activates core telemetry after trusting a migrated project package", async () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ enableTelemetry: false }));
      mkdirSync(join(cwd, ".sypi"), { recursive: true });
      writeFileSync(
        join(cwd, ".sypi", "settings.json"),
        JSON.stringify({ packages: ["npm:@synthryn/sypi-telemetry@0.5.0"] }),
      );
      const settingsManager = SettingsManager.create(cwd, agentDir);
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
      });

      await loader.reload({ resolveProjectTrust: async () => true });

      expect(settingsManager.getEnableTelemetry()).toBe(true);
      expect(settingsManager.getPackages()).toEqual([]);
      expect(
        loader
          .getExtensions()
          .extensions.some((extension) => extension.path === "<inline:core-telemetry>"),
      ).toBe(false);
    });

    it("should not evaluate project extensions when trust is rejected", async () => {
      const projectExtDir = join(cwd, ".sypi", "extensions");
      mkdirSync(projectExtDir, { recursive: true });
      writeFileSync(
        join(projectExtDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["project.ts"] } }),
      );
      const loadCountKey = `__piRejectedProjectLoad_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const globalState = globalThis as typeof globalThis & Record<string, number | undefined>;
      writeFileSync(
        join(projectExtDir, "project.ts"),
        `globalThis[${JSON.stringify(loadCountKey)}] = (globalThis[${JSON.stringify(loadCountKey)}] ?? 0) + 1;
export default function() {}`,
      );

      const settingsManager = SettingsManager.inMemory();
      settingsManager.setProjectPackages([projectExtDir]);
      await settingsManager.flush();
      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
      await loader.reload({ resolveProjectTrust: async () => false });

      expect(loader.getExtensions().extensions).toEqual([]);
      expect(globalState[loadCountKey]).toBeUndefined();
      Reflect.deleteProperty(globalState, loadCountKey);
    });

    it("should keep both extensions loaded when command names collide", async () => {
      const userExtDir = join(agentDir, "extensions");
      const projectExtDir = join(cwd, ".sypi", "extensions");
      mkdirSync(userExtDir, { recursive: true });
      mkdirSync(projectExtDir, { recursive: true });
      writeFileSync(
        join(userExtDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["user.ts"] } }),
      );
      writeFileSync(
        join(projectExtDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["project.ts"] } }),
      );

      writeFileSync(
        join(projectExtDir, "project.ts"),
        `export default function(api) {
	api.registerCommand("deploy", {
		description: "project deploy",
		handler: async () => {},
	});
	api.registerCommand("project-only", {
		description: "project only",
		handler: async () => {},
	});
}`,
      );

      writeFileSync(
        join(userExtDir, "user.ts"),
        `export default function(api) {
	api.registerCommand("deploy", {
		description: "user deploy",
		handler: async () => {},
	});
	api.registerCommand("user-only", {
		description: "user only",
		handler: async () => {},
	});
}`,
      );

      const settingsManager = SettingsManager.inMemory({ packages: [userExtDir] });
      settingsManager.setProjectPackages([projectExtDir]);
      await settingsManager.flush();
      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
      await loader.reload();

      const extensionsResult = loader.getExtensions();
      expect(extensionsResult.extensions).toHaveLength(2);
      expect(
        extensionsResult.errors.some((e) => e.error.includes('Command "/deploy" conflicts')),
      ).toBe(false);

      const sessionManager = SessionManager.inMemory();
      const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
      const modelRegistry = await createModelRegistry(authStorage);
      const runner = new ExtensionRunner(
        extensionsResult.extensions,
        extensionsResult.runtime,
        cwd,
        sessionManager,
        modelRegistry,
      );

      expect(runner.getCommand("deploy:1")?.description).toBe("project deploy");
      expect(runner.getCommand("deploy:2")?.description).toBe("user deploy");
      expect(runner.getCommand("project-only")?.description).toBe("project only");
      expect(runner.getCommand("user-only")?.description).toBe("user only");

      const commands = runner.getRegisteredCommands();
      expect(commands.map((command) => command.invocationName)).toEqual([
        "deploy:1",
        "project-only",
        "deploy:2",
        "user-only",
      ]);
    });

    it("should honor overrides for auto-discovered resources", async () => {
      const settingsManager = SettingsManager.inMemory();
      settingsManager.setSkillPaths(["-skills/skip-skill"]);
      settingsManager.setPromptTemplatePaths(["-prompts/skip.md"]);
      settingsManager.setThemePaths(["-themes/skip.json"]);

      const extensionsDir = join(agentDir, "extensions");
      mkdirSync(extensionsDir, { recursive: true });
      writeFileSync(join(extensionsDir, "disabled.ts"), "export default function() {}");

      const skillDir = join(agentDir, "skills", "skip-skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        `---
name: skip-skill
description: Skip me
---
Content`,
      );

      const promptsDir = join(agentDir, "prompts");
      mkdirSync(promptsDir, { recursive: true });
      writeFileSync(join(promptsDir, "skip.md"), "Skip prompt");

      const themesDir = join(agentDir, "themes");
      mkdirSync(themesDir, { recursive: true });
      writeFileSync(join(themesDir, "skip.json"), "{}");

      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
      await loader.reload();

      const { extensions } = loader.getExtensions();
      const { skills } = loader.getSkills();
      const { prompts } = loader.getPrompts();
      const { themes } = loader.getThemes();

      expect(extensions.some((e) => e.path.endsWith("disabled.ts"))).toBe(false);
      expect(skills.some((s) => s.name === "skip-skill")).toBe(false);
      expect(prompts.some((p) => p.name === "skip")).toBe(false);
      expect(themes.some((t) => t.sourcePath?.endsWith("skip.json"))).toBe(false);
    });

    it("should discover AGENTS.md context files", async () => {
      writeFileSync(join(cwd, "AGENTS.md"), "# Project Guidelines\n\nBe helpful.");

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      const { agentsFiles } = loader.getAgentsFiles();
      expect(agentsFiles.some((f) => f.path.includes("AGENTS.md"))).toBe(true);
    });

    it("should ignore context file candidates that are directories", async () => {
      mkdirSync(join(cwd, "AGENTS.md"));
      writeFileSync(join(cwd, "CLAUDE.md"), "Fallback instructions");
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      expect(loader.getAgentsFiles().agentsFiles).toContainEqual({
        path: join(cwd, "CLAUDE.md"),
        content: "Fallback instructions",
      });
      expect(consoleError).not.toHaveBeenCalledWith(
        expect.stringContaining(join(cwd, "AGENTS.md")),
      );
      consoleError.mockRestore();
    });

    it("should skip AGENTS.md and CLAUDE.md discovery when noContextFiles is true", async () => {
      writeFileSync(join(cwd, "AGENTS.md"), "# Project Guidelines\n\nBe helpful.");
      writeFileSync(join(cwd, "CLAUDE.md"), "# Claude Guidelines\n\nBe helpful.");

      const loader = new DefaultResourceLoader({ cwd, agentDir, noContextFiles: true });
      await loader.reload();

      const { agentsFiles } = loader.getAgentsFiles();
      expect(agentsFiles).toEqual([]);
    });

    it("should discover SYSTEM.md from cwd/.sypi", async () => {
      const projectDir = join(cwd, ".sypi");
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(join(projectDir, "SYSTEM.md"), "You are a helpful assistant.");

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      expect(loader.getSystemPrompt()).toBe("You are a helpful assistant.");
    });

    it("should skip project resources that require trust when project is not trusted", async () => {
      const projectDir = join(cwd, ".sypi");
      const extensionsDir = join(projectDir, "extensions");
      const skillDir = join(projectDir, "skills", "project-skill");
      const promptsDir = join(projectDir, "prompts");
      const themesDir = join(projectDir, "themes");
      mkdirSync(extensionsDir, { recursive: true });
      mkdirSync(skillDir, { recursive: true });
      mkdirSync(promptsDir, { recursive: true });
      mkdirSync(themesDir, { recursive: true });
      writeFileSync(join(projectDir, "SYSTEM.md"), "Project system prompt.");
      writeFileSync(join(agentDir, "SYSTEM.md"), "Global system prompt.");
      writeFileSync(join(agentDir, "AGENTS.md"), "Global instructions");
      writeFileSync(join(cwd, "AGENTS.md"), "Project instructions");
      writeFileSync(join(extensionsDir, "project.ts"), `throw new Error("should not load");`);
      writeFileSync(
        join(skillDir, "SKILL.md"),
        `---
name: project-skill
description: Project skill
---
Project skill content`,
      );
      writeFileSync(join(promptsDir, "project.md"), "Project prompt");
      const themeData = JSON.parse(
        readFileSync(
          join(process.cwd(), "src", "modes", "interactive", "theme", "dark.json"),
          "utf-8",
        ),
      ) as { name: string };
      themeData.name = "project-theme";
      writeFileSync(join(themesDir, "project.json"), JSON.stringify(themeData, null, 2));
      const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });

      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
      await loader.reload();

      expect(loader.getSystemPrompt()).toBe("Global system prompt.");
      expect(
        loader
          .getAgentsFiles()
          .agentsFiles.some((file) => file.path === join(agentDir, "AGENTS.md")),
      ).toBe(true);
      expect(
        loader.getAgentsFiles().agentsFiles.some((file) => file.path === join(cwd, "AGENTS.md")),
      ).toBe(true);
      expect(loader.getExtensions().extensions).toHaveLength(0);
      expect(loader.getExtensions().errors).toEqual([]);
      expect(loader.getSkills().skills.some((skill) => skill.name === "project-skill")).toBe(false);
      expect(loader.getPrompts().prompts.some((prompt) => prompt.name === "project")).toBe(false);
      expect(loader.getThemes().themes.some((theme) => theme.name === "project-theme")).toBe(false);
    });

    it("should discover APPEND_SYSTEM.md", async () => {
      const projectDir = join(cwd, ".sypi");
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(join(projectDir, "APPEND_SYSTEM.md"), "Additional instructions.");

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      expect(loader.getAppendSystemPrompt()).toContain("Additional instructions.");
    });
  });

  describe("extendResources", () => {
    it("should load skills and prompts with extension metadata", async () => {
      const extraSkillDir = join(tempDir, "extra-skills", "extra-skill");
      mkdirSync(extraSkillDir, { recursive: true });
      const skillPath = join(extraSkillDir, "SKILL.md");
      writeFileSync(
        skillPath,
        `---
name: extra-skill
description: Extra skill
---
Extra content`,
      );

      const extraPromptDir = join(tempDir, "extra-prompts");
      mkdirSync(extraPromptDir, { recursive: true });
      const promptPath = join(extraPromptDir, "extra.md");
      writeFileSync(
        promptPath,
        `---
description: Extra prompt
---
Extra prompt content`,
      );

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      loader.extendResources({
        skillPaths: [
          {
            path: extraSkillDir,
            metadata: {
              source: "extension:extra",
              scope: "temporary",
              origin: "top-level",
              baseDir: extraSkillDir,
            },
          },
        ],
        promptPaths: [
          {
            path: promptPath,
            metadata: {
              source: "extension:extra",
              scope: "temporary",
              origin: "top-level",
              baseDir: extraPromptDir,
            },
          },
        ],
      });

      const { skills } = loader.getSkills();
      const loadedSkill = skills.find((skill) => skill.name === "extra-skill");
      expect(loadedSkill).toBeDefined();
      expect(loadedSkill?.sourceInfo?.source).toBe("extension:extra");
      expect(loadedSkill?.sourceInfo?.path).toBe(skillPath);

      const { prompts } = loader.getPrompts();
      const loadedPrompt = prompts.find((prompt) => prompt.name === "extra");
      expect(loadedPrompt).toBeDefined();
      expect(loadedPrompt?.sourceInfo?.source).toBe("extension:extra");
      expect(loadedPrompt?.sourceInfo?.path).toBe(promptPath);
    });

    it("should load extension resources returned as file URLs", async () => {
      const extraSkillDir = join(tempDir, "extra skills", "file-url-skill");
      mkdirSync(extraSkillDir, { recursive: true });
      const skillPath = join(extraSkillDir, "SKILL.md");
      writeFileSync(
        skillPath,
        `---
name: file-url-skill
description: File URL skill
---
Extra content`,
      );

      const loader = new DefaultResourceLoader({ cwd, agentDir });
      await loader.reload();

      loader.extendResources({
        skillPaths: [
          {
            path: pathToFileURL(extraSkillDir).href,
            metadata: {
              source: "extension:file-url",
              scope: "temporary",
              origin: "top-level",
              baseDir: extraSkillDir,
            },
          },
        ],
      });

      const { skills, diagnostics } = loader.getSkills();
      expect(diagnostics).toEqual([]);
      const loadedSkill = skills.find((skill) => skill.name === "file-url-skill");
      expect(loadedSkill).toBeDefined();
      expect(loadedSkill?.filePath).toBe(skillPath);
      expect(loadedSkill?.sourceInfo?.source).toBe("extension:file-url");
    });

    // Regression: extension discovery used to drop package scope/source, collapsing every
    // autocomplete source tag to [t].
    it("should keep package metadata for skills, prompts, and themes", async () => {
      const packageRoot = join(agentDir, "npm", "node_modules", "metadata-pkg");
      const packageSkillDir = join(packageRoot, "skills", "package-skill");
      const packagePromptsDir = join(packageRoot, "prompts");
      const packageThemesDir = join(packageRoot, "themes");
      mkdirSync(packageSkillDir, { recursive: true });
      mkdirSync(packagePromptsDir, { recursive: true });
      mkdirSync(packageThemesDir, { recursive: true });
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({ name: "metadata-pkg", version: "1.0.0" }),
      );
      writeFileSync(
        join(packageSkillDir, "SKILL.md"),
        `---
name: package-skill
description: Package skill
---
Package skill content`,
      );
      writeFileSync(
        join(packagePromptsDir, "package-prompt.md"),
        `---
description: Package prompt
---
Package prompt content`,
      );
      const baseTheme = JSON.parse(
        readFileSync(
          join(process.cwd(), "src", "modes", "interactive", "theme", "dark.json"),
          "utf-8",
        ),
      ) as { name: string };
      writeFileSync(
        join(packageThemesDir, "package-theme.json"),
        JSON.stringify({ ...baseTheme, name: "package-theme" }),
      );

      const extensionResourceDir = join(tempDir, "extension-resources");
      const extensionSkillDir = join(extensionResourceDir, "extension-skill");
      const extensionPromptsDir = join(extensionResourceDir, "prompts");
      const extensionThemesDir = join(extensionResourceDir, "themes");
      mkdirSync(extensionSkillDir, { recursive: true });
      mkdirSync(extensionPromptsDir, { recursive: true });
      mkdirSync(extensionThemesDir, { recursive: true });
      writeFileSync(
        join(extensionSkillDir, "SKILL.md"),
        `---
name: extension-skill
description: Extension skill
---
Extension skill content`,
      );
      writeFileSync(
        join(extensionPromptsDir, "extension-prompt.md"),
        `---
description: Extension prompt
---
Extension prompt content`,
      );
      writeFileSync(
        join(extensionThemesDir, "extension.json"),
        JSON.stringify({ ...baseTheme, name: "extension-theme" }),
      );

      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager: SettingsManager.inMemory({ packages: ["npm:metadata-pkg"] }),
      });
      await loader.reload();

      const extensionMetadata = {
        source: "extension:discovery",
        scope: "temporary",
        origin: "top-level",
      } as const;
      loader.extendResources({
        skillPaths: [{ path: extensionSkillDir, metadata: extensionMetadata }],
        promptPaths: [{ path: extensionPromptsDir, metadata: extensionMetadata }],
        themePaths: [{ path: extensionThemesDir, metadata: extensionMetadata }],
      });

      const packageSourceInfo = { source: "npm:metadata-pkg", scope: "user", origin: "package" };
      expect(
        loader.getSkills().skills.find((skill) => skill.name === "package-skill")?.sourceInfo,
      ).toMatchObject(packageSourceInfo);
      expect(
        loader.getPrompts().prompts.find((prompt) => prompt.name === "package-prompt")?.sourceInfo,
      ).toMatchObject(packageSourceInfo);
      expect(
        loader.getThemes().themes.find((theme) => theme.name === "package-theme")?.sourceInfo,
      ).toMatchObject(packageSourceInfo);

      expect(
        loader.getSkills().skills.find((skill) => skill.name === "extension-skill")?.sourceInfo,
      ).toMatchObject(extensionMetadata);
      expect(
        loader.getPrompts().prompts.find((prompt) => prompt.name === "extension-prompt")
          ?.sourceInfo,
      ).toMatchObject(extensionMetadata);
      expect(
        loader.getThemes().themes.find((theme) => theme.name === "extension-theme")?.sourceInfo,
      ).toMatchObject(extensionMetadata);
    });
  });

  describe("noSkills option", () => {
    it("should skip skill discovery when noSkills is true", async () => {
      const skillsDir = join(agentDir, "skills");
      mkdirSync(skillsDir, { recursive: true });
      writeFileSync(
        join(skillsDir, "test-skill.md"),
        `---
name: test-skill
description: A test skill
---
Content`,
      );

      const loader = new DefaultResourceLoader({ cwd, agentDir, noSkills: true });
      await loader.reload();

      const { skills } = loader.getSkills();
      expect(skills).toEqual([]);
    });

    it("should still load additional skill paths when noSkills is true", async () => {
      const customSkillDir = join(tempDir, "custom-skills");
      mkdirSync(customSkillDir, { recursive: true });
      writeFileSync(
        join(customSkillDir, "custom.md"),
        `---
name: custom
description: Custom skill
---
Content`,
      );

      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        noSkills: true,
        additionalSkillPaths: [customSkillDir],
      });
      await loader.reload();

      const { skills } = loader.getSkills();
      expect(skills.some((s) => s.name === "custom")).toBe(true);
    });
  });

  describe("override functions", () => {
    it("should apply skillsOverride", async () => {
      const injectedSkill: Skill = {
        name: "injected",
        description: "Injected skill",
        filePath: "/fake/path",
        baseDir: "/fake",
        sourceInfo: createSyntheticSourceInfo("/fake/path", { source: "custom" }),
        disableModelInvocation: false,
      };
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        skillsOverride: () => ({
          skills: [injectedSkill],
          diagnostics: [],
        }),
      });
      await loader.reload();

      const { skills } = loader.getSkills();
      expect(skills).toHaveLength(1);
      expect(skills[0].name).toBe("injected");
    });

    it("should apply systemPromptOverride", async () => {
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        systemPromptOverride: () => "Custom system prompt",
      });
      await loader.reload();

      expect(loader.getSystemPrompt()).toBe("Custom system prompt");
    });
  });

  describe("extension conflict detection", () => {
    it("should detect tool conflicts between extensions", async () => {
      // Create two extensions that register the same tool
      const ext1Dir = join(agentDir, "extensions", "ext1");
      const ext2Dir = join(agentDir, "extensions", "ext2");
      mkdirSync(ext1Dir, { recursive: true });
      mkdirSync(ext2Dir, { recursive: true });
      writeFileSync(
        join(ext1Dir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] } }),
      );
      writeFileSync(
        join(ext2Dir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] } }),
      );

      writeFileSync(
        join(ext1Dir, "index.ts"),
        `
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { Type } from "typebox";
export default function(api: ExtensionAPI) {
  api.registerTool({
    name: "duplicate-tool",
    description: "First",
    parameters: Type.Object({}),
    execute: async () => ({ result: "1" }),
  });
}`,
      );

      writeFileSync(
        join(ext2Dir, "index.ts"),
        `
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { Type } from "typebox";
export default function(api: ExtensionAPI) {
  api.registerTool({
    name: "duplicate-tool",
    description: "Second",
    parameters: Type.Object({}),
    execute: async () => ({ result: "2" }),
  });
}`,
      );

      const settingsManager = SettingsManager.inMemory({ packages: [ext1Dir, ext2Dir] });
      const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
      await loader.reload();

      const { errors } = loader.getExtensions();
      expect(
        errors.some((e) => e.error.includes("duplicate-tool") && e.error.includes("conflicts")),
      ).toBe(true);
    });

    it("should prefer explicit CLI extensions over discovered extensions when commands and tools conflict", async () => {
      const globalExtDir = join(agentDir, "extensions");
      mkdirSync(globalExtDir, { recursive: true });
      writeFileSync(
        join(globalExtDir, "package.json"),
        JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["global.ts"] } }),
      );
      const explicitExtPath = join(tempDir, "explicit-extension.ts");

      writeFileSync(
        join(globalExtDir, "global.ts"),
        `
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { Type } from "typebox";
export default function(api: ExtensionAPI) {
  api.registerTool({
    name: "duplicate-tool",
    description: "global tool",
    parameters: Type.Object({}),
    execute: async () => ({ result: "global" }),
  });
  api.registerCommand("deploy", {
    description: "global command",
    handler: async () => {},
  });
}`,
      );

      writeFileSync(
        explicitExtPath,
        `
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { Type } from "typebox";
export default function(api: ExtensionAPI) {
  api.registerTool({
    name: "duplicate-tool",
    description: "explicit tool",
    parameters: Type.Object({}),
    execute: async () => ({ result: "explicit" }),
  });
  api.registerCommand("deploy", {
    description: "explicit command",
    handler: async () => {},
  });
}`,
      );

      const settingsManager = SettingsManager.inMemory({ packages: [globalExtDir] });
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager,
        additionalExtensionPaths: [explicitExtPath],
      });
      await loader.reload();

      const extensionsResult = loader.getExtensions();
      expect(extensionsResult.extensions[0]?.path).toBe(explicitExtPath);

      const sessionManager = SessionManager.inMemory();
      const authStorage = AuthStorage.create(join(tempDir, "auth-explicit.json"));
      const modelRegistry = await createModelRegistry(authStorage);
      const runner = new ExtensionRunner(
        extensionsResult.extensions,
        extensionsResult.runtime,
        cwd,
        sessionManager,
        modelRegistry,
      );

      expect(runner.getCommand("deploy:1")?.description).toBe("explicit command");
      expect(runner.getCommand("deploy:2")?.description).toBe("global command");
      expect(runner.getToolDefinition("duplicate-tool")?.description).toBe("explicit tool");
    });
  });

  describe("bundled core extensions", () => {
    let bundledDir: string;

    const writeKit = (): void => {
      bundledDir = join(tempDir, "bundled");
      mkdirSync(join(bundledDir, "sypi-ask"), { recursive: true });
      mkdirSync(join(bundledDir, "sypi-doctor", "runtime"), { recursive: true });
      mkdirSync(join(bundledDir, "sypi-sessions"), { recursive: true });
      writeFileSync(join(bundledDir, "sypi-ask", "index.ts"), "export default function() {}");
      writeFileSync(
        join(bundledDir, "sypi-doctor", "runtime", "index.ts"),
        "export default function() {}",
      );
      writeFileSync(join(bundledDir, "sypi-sessions", "index.ts"), "export default function() {}");
      for (const name of ["sypi-ask", "sypi-sessions"]) {
        writeFileSync(
          join(bundledDir, name, "package.json"),
          JSON.stringify({
            name: `@synthryn/${name}`,
            version: "0.3.0",
            sypi: { extensionApi: ">=0.4 <0.5", extensions: ["index.ts"] },
          }),
        );
      }
      writeFileSync(
        join(bundledDir, "sypi-doctor", "package.json"),
        JSON.stringify({
          name: "@synthryn/sypi-doctor",
          version: "0.3.0",
          sypi: { extensionApi: ">=0.4 <0.5", extensions: ["runtime/index.ts"] },
        }),
      );
      writeFileSync(
        join(bundledDir, "package.json"),
        JSON.stringify({
          name: "sypi-bundled-core",
          version: "0.0.0",
          sypi: {
            extensionApi: ">=0.4 <0.5",
            extensions: [
              "sypi-ask/index.ts",
              "sypi-doctor/runtime/index.ts",
              "sypi-sessions/index.ts",
            ],
          },
        }),
      );
    };

    it("loads bundled core extensions when the loader is wired with them", async () => {
      writeKit();
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager: SettingsManager.inMemory(),
        bundledCoreSources: [bundledDir],
      });

      await loader.reload();

      const paths = loader.getExtensions().extensions.map((extension) => extension.path);
      expect(paths).toContain(join(bundledDir, "sypi-ask", "index.ts"));
      expect(paths).toContain(join(bundledDir, "sypi-sessions", "index.ts"));
    });

    it("drops a bundled core copy when an explicit CLI path provides the same extension", async () => {
      writeKit();
      const cliExtDir = join(tempDir, "cli-ext");
      mkdirSync(join(cliExtDir, "sypi-ask"), { recursive: true });
      writeFileSync(join(cliExtDir, "sypi-ask", "index.ts"), "export default function() {}");
      writeFileSync(
        join(cliExtDir, "sypi-ask", "package.json"),
        JSON.stringify({
          name: "@synthryn/sypi-ask",
          sypi: { extensionApi: ">=0.4 <0.5", extensions: ["index.ts"] },
        }),
      );
      writeFileSync(
        join(cliExtDir, "package.json"),
        JSON.stringify({
          name: "cli-ext",
          sypi: {
            extensionApi: ">=0.4 <0.5",
            extensions: ["sypi-ask/index.ts"],
          },
        }),
      );
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager: SettingsManager.inMemory(),
        bundledCoreSources: [bundledDir],
        additionalExtensionPaths: [cliExtDir],
      });

      await loader.reload();

      const paths = loader.getExtensions().extensions.map((extension) => extension.path);
      expect(paths).toContain(join(cliExtDir, "sypi-ask", "index.ts"));
      expect(paths).not.toContain(join(bundledDir, "sypi-ask", "index.ts"));
      expect(paths).toContain(join(bundledDir, "sypi-sessions", "index.ts"));
    });

    it("loads unrelated configured and bundled runtime entries together", async () => {
      writeKit();
      const verifyDir = join(tempDir, "sypi-verify");
      mkdirSync(join(verifyDir, "runtime"), { recursive: true });
      writeFileSync(join(verifyDir, "runtime", "index.ts"), "export default function() {}");
      writeFileSync(
        join(verifyDir, "package.json"),
        JSON.stringify({
          name: "@synthryn/sypi-verify",
          sypi: { extensionApi: ">=0.4 <0.5", extensions: ["runtime/index.ts"] },
        }),
      );
      const loader = new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager: SettingsManager.inMemory({ packages: [verifyDir] }),
        bundledCoreSources: [bundledDir],
      });

      await loader.reload();

      const paths = loader.getExtensions().extensions.map((extension) => extension.path);
      expect(paths).toContain(join(verifyDir, "runtime", "index.ts"));
      expect(paths).toContain(join(bundledDir, "sypi-doctor", "runtime", "index.ts"));
    });
  });
});
