import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import chalk from "chalk";
import { CONFIG_DIR_NAME } from "../config.ts";
import type { Theme } from "../modes/interactive/theme/theme.ts";
import type { ResourceDiagnostic } from "./diagnostics.ts";
import { isLocalPath, resolvePath } from "../utils/paths.ts";
import { createEventBus, type EventBus } from "./event-bus.ts";
import { clearExtensionCache, createExtensionRuntime } from "./extensions/loader.ts";
import type {
  ExtensionRuntime,
  InlineExtension,
  LoadExtensionsResult,
} from "./extensions/types.ts";
import { createLocalTelemetryExtension } from "./local-telemetry.ts";
import {
  DefaultPackageManager,
  isExactMaterializationReceipt,
  type PathMetadata,
  type RequirementDisclosure,
} from "./package-manager.ts";
import type { PromptTemplate } from "./prompt-templates.ts";
import { createScopedSettingsReader, extensionGateName, readExtensionGate } from "./profile.ts";
import { SettingsManager, type PackageSource } from "./settings-manager.ts";
import type { Skill } from "./skills.ts";
import { resetTimings } from "./timings.ts";
import { loadProjectContextFiles } from "./context-files.ts";
import { ResourceLoaderExtensions } from "./resource-loader-extensions.ts";
import { ResourceLoaderResources } from "./resource-loader-resources.ts";

export type { ResourceCollision, ResourceDiagnostic } from "./diagnostics.ts";
export { loadProjectContextFiles } from "./context-files.ts";

export interface ResourceExtensionPaths {
  skillPaths?: Array<{ path: string; metadata: PathMetadata }>;
  promptPaths?: Array<{ path: string; metadata: PathMetadata }>;
  themePaths?: Array<{ path: string; metadata: PathMetadata }>;
}

export interface ResourceLoaderReloadOptions {
  resolveProjectTrust?: (input: { extensionsResult: LoadExtensionsResult }) => Promise<boolean>;
}

export interface ResourceLoader {
  getExtensions(): LoadExtensionsResult;
  /** Resolved extension paths the active profile kept disabled before import. */
  getDisabledExtensionPaths?(): readonly string[];
  getSkills(): { skills: Skill[]; diagnostics: ResourceDiagnostic[] };
  getPrompts(): { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] };
  getThemes(): { themes: Theme[]; diagnostics: ResourceDiagnostic[] };
  getAgentsFiles(): { agentsFiles: Array<{ path: string; content: string }> };
  getSystemPrompt(): string | undefined;
  getAppendSystemPrompt(): string[];
  extendResources(paths: ResourceExtensionPaths): void;
  materializeOptionalPackage(receipt: RequirementDisclosure): Promise<void>;
  reload(options?: ResourceLoaderReloadOptions): Promise<void>;
}

function resolvePromptInput(input: string | undefined, description: string): string | undefined {
  if (!input) {
    return undefined;
  }

  if (existsSync(input)) {
    try {
      return readFileSync(input, "utf-8");
    } catch (error) {
      const message = chalk.bold(
        `Warning: Could not read ${description} file ${input}: ${String(error)}`,
      );
      process.stderr.write(`${message}\n`);
      return input;
    }
  }

  return input;
}

export interface DefaultResourceLoaderOptions {
  cwd: string;
  agentDir: string;
  settingsManager?: SettingsManager;
  eventBus?: EventBus;
  additionalExtensionPaths?: string[];
  additionalSkillPaths?: string[];
  additionalPromptTemplatePaths?: string[];
  additionalThemePaths?: string[];
  extensionFactories?: InlineExtension[];
  /**
   * Bundled core extensions resolved as local package sources (never
   * npm-installed). Defaults to none; the CLI wires the deployment's kit.
   */
  bundledCoreSources?: PackageSource[];
  noExtensions?: boolean;
  noSkills?: boolean;
  noPromptTemplates?: boolean;
  noThemes?: boolean;
  noContextFiles?: boolean;
  systemPrompt?: string;
  appendSystemPrompt?: string[];
  extensionsOverride?: (base: LoadExtensionsResult) => LoadExtensionsResult;
  skillsOverride?: (base: { skills: Skill[]; diagnostics: ResourceDiagnostic[] }) => {
    skills: Skill[];
    diagnostics: ResourceDiagnostic[];
  };
  promptsOverride?: (base: { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] }) => {
    prompts: PromptTemplate[];
    diagnostics: ResourceDiagnostic[];
  };
  themesOverride?: (base: { themes: Theme[]; diagnostics: ResourceDiagnostic[] }) => {
    themes: Theme[];
    diagnostics: ResourceDiagnostic[];
  };
  agentsFilesOverride?: (base: { agentsFiles: Array<{ path: string; content: string }> }) => {
    agentsFiles: Array<{ path: string; content: string }>;
  };
  systemPromptOverride?: (base: string | undefined) => string | undefined;
  appendSystemPromptOverride?: (base: string[]) => string[];
}

export class DefaultResourceLoader implements ResourceLoader {
  private cwd: string;
  private agentDir: string;
  private settingsManager: SettingsManager;
  private eventBus: EventBus;
  private packageManager: DefaultPackageManager;
  private additionalExtensionPaths: string[];
  private additionalSkillPaths: string[];
  private additionalPromptTemplatePaths: string[];
  private additionalThemePaths: string[];
  private extensionFactories: InlineExtension[];
  private bundledCoreSources: PackageSource[];
  private noExtensions: boolean;
  private noSkills: boolean;
  private noPromptTemplates: boolean;
  private noThemes: boolean;
  private noContextFiles: boolean;
  private systemPromptSource?: string;
  private appendSystemPromptSource?: string[];
  private extensionsOverride?: (base: LoadExtensionsResult) => LoadExtensionsResult;
  private skillsOverride?: (base: { skills: Skill[]; diagnostics: ResourceDiagnostic[] }) => {
    skills: Skill[];
    diagnostics: ResourceDiagnostic[];
  };
  private promptsOverride?: (base: {
    prompts: PromptTemplate[];
    diagnostics: ResourceDiagnostic[];
  }) => {
    prompts: PromptTemplate[];
    diagnostics: ResourceDiagnostic[];
  };
  private themesOverride?: (base: { themes: Theme[]; diagnostics: ResourceDiagnostic[] }) => {
    themes: Theme[];
    diagnostics: ResourceDiagnostic[];
  };
  private agentsFilesOverride?: (base: {
    agentsFiles: Array<{ path: string; content: string }>;
  }) => {
    agentsFiles: Array<{ path: string; content: string }>;
  };
  private systemPromptOverride?: (base: string | undefined) => string | undefined;
  private appendSystemPromptOverride?: (base: string[]) => string[];

  private resources: ResourceLoaderResources;
  private extensionLoader: ResourceLoaderExtensions;
  private extensionsResult: LoadExtensionsResult;
  private disabledExtensionPaths: string[];
  private agentsFiles: Array<{ path: string; content: string }>;
  private systemPrompt: string | undefined;
  private appendSystemPrompt: string[];
  private loaded: boolean;

  private createHostExtensionRuntime(): ExtensionRuntime {
    return createExtensionRuntime((name) =>
      createScopedSettingsReader({
        cwd: this.cwd,
        agentDir: this.agentDir,
        projectTrusted: this.settingsManager.isProjectTrusted(),
      })(name),
    );
  }

  constructor(options: DefaultResourceLoaderOptions) {
    this.cwd = resolvePath(options.cwd);
    this.agentDir = resolvePath(options.agentDir);
    this.settingsManager =
      options.settingsManager ?? SettingsManager.create(this.cwd, this.agentDir);
    this.eventBus = options.eventBus ?? createEventBus();
    this.packageManager = new DefaultPackageManager({
      cwd: this.cwd,
      agentDir: this.agentDir,
      settingsManager: this.settingsManager,
      ...(options.bundledCoreSources === undefined
        ? {}
        : { bundledCoreSources: options.bundledCoreSources }),
    });
    this.additionalExtensionPaths = options.additionalExtensionPaths ?? [];
    this.additionalSkillPaths = options.additionalSkillPaths ?? [];
    this.additionalPromptTemplatePaths = options.additionalPromptTemplatePaths ?? [];
    this.additionalThemePaths = options.additionalThemePaths ?? [];
    this.extensionFactories = options.extensionFactories ?? [];
    this.bundledCoreSources = options.bundledCoreSources ?? [];
    this.noExtensions = options.noExtensions ?? false;
    this.noSkills = options.noSkills ?? false;
    this.noPromptTemplates = options.noPromptTemplates ?? false;
    this.noThemes = options.noThemes ?? false;
    this.noContextFiles = options.noContextFiles ?? false;
    if (options.systemPrompt !== undefined) this.systemPromptSource = options.systemPrompt;
    if (options.appendSystemPrompt !== undefined)
      this.appendSystemPromptSource = options.appendSystemPrompt;
    if (options.extensionsOverride !== undefined)
      this.extensionsOverride = options.extensionsOverride;
    if (options.skillsOverride !== undefined) this.skillsOverride = options.skillsOverride;
    if (options.promptsOverride !== undefined) this.promptsOverride = options.promptsOverride;
    if (options.themesOverride !== undefined) this.themesOverride = options.themesOverride;
    if (options.agentsFilesOverride !== undefined)
      this.agentsFilesOverride = options.agentsFilesOverride;
    if (options.systemPromptOverride !== undefined)
      this.systemPromptOverride = options.systemPromptOverride;
    if (options.appendSystemPromptOverride !== undefined) {
      this.appendSystemPromptOverride = options.appendSystemPromptOverride;
    }

    this.resources = new ResourceLoaderResources({
      cwd: this.cwd,
      agentDir: this.agentDir,
      noSkills: this.noSkills,
      noPromptTemplates: this.noPromptTemplates,
      noThemes: this.noThemes,
      skillsOverride: this.skillsOverride,
      promptsOverride: this.promptsOverride,
      themesOverride: this.themesOverride,
    });
    this.extensionLoader = new ResourceLoaderExtensions({
      cwd: this.cwd,
      eventBus: this.eventBus,
      packageManager: this.packageManager,
      additionalExtensionPaths: this.additionalExtensionPaths,
      extensionFactories: () => [
        ...(this.settingsManager.getEnableTelemetry()
          ? [
              createLocalTelemetryExtension({
                agentDir: this.agentDir,
                enabled: () => this.settingsManager.getEnableTelemetry(),
              }),
            ]
          : []),
        ...this.extensionFactories,
      ],
      bundledCoreSources: this.bundledCoreSources,
      noExtensions: this.noExtensions,
      createHostExtensionRuntime: () => this.createHostExtensionRuntime(),
      mergePaths: (primary, additional) => this.resources.mergePaths(primary, additional),
    });
    this.extensionsResult = {
      extensions: [],
      errors: [],
      runtime: this.createHostExtensionRuntime(),
    };
    this.disabledExtensionPaths = [];
    this.agentsFiles = [];
    this.appendSystemPrompt = [];
    this.loaded = false;
  }

  getExtensions(): LoadExtensionsResult {
    return this.extensionsResult;
  }

  getDisabledExtensionPaths(): readonly string[] {
    return this.disabledExtensionPaths;
  }

  getSkills(): { skills: Skill[]; diagnostics: ResourceDiagnostic[] } {
    return this.resources.getSkills();
  }

  getPrompts(): { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] } {
    return this.resources.getPrompts();
  }

  getThemes(): { themes: Theme[]; diagnostics: ResourceDiagnostic[] } {
    return this.resources.getThemes();
  }

  getAgentsFiles(): { agentsFiles: Array<{ path: string; content: string }> } {
    return { agentsFiles: this.agentsFiles };
  }

  getSystemPrompt(): string | undefined {
    return this.systemPrompt;
  }

  getAppendSystemPrompt(): string[] {
    return this.appendSystemPrompt;
  }

  extendResources(paths: ResourceExtensionPaths): void {
    this.resources.extendResources(paths);
  }

  async loadProjectTrustExtensions(): Promise<LoadExtensionsResult> {
    // Force untrusted project settings for the bootstrap pass. This keeps project-local
    // extensions/packages out while still loading user/global and temporary CLI extensions.
    this.settingsManager.setProjectTrusted(false);
    await this.settingsManager.reload();
    return this.extensionLoader.loadCurrentExtensionSet({ includeInlineFactories: true });
  }

  async reload(options?: ResourceLoaderReloadOptions): Promise<void> {
    resetTimings("extensions");

    if (this.loaded) {
      clearExtensionCache();
    }

    let preTrustExtensions: LoadExtensionsResult | undefined;
    if (options?.resolveProjectTrust) {
      preTrustExtensions = await this.loadProjectTrustExtensions();
      const projectTrusted = await options.resolveProjectTrust({
        extensionsResult: preTrustExtensions,
      });
      this.settingsManager.setProjectTrusted(projectTrusted);
    }

    // reload() preserves SettingsManager.projectTrusted and reloads settings for that trust state.
    await this.settingsManager.reload();
    const resolvedPaths = await this.packageManager.resolve();
    const cliExtensionPaths = await this.packageManager.resolveExtensionSources(
      this.additionalExtensionPaths,
      {
        temporary: true,
      },
    );
    this.resources.reset();

    const enabledResources = this.resources.recordResolvedResources(resolvedPaths.extensions);
    const profileGate = readExtensionGate({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });
    this.disabledExtensionPaths = resolvedPaths.extensions
      .filter((resource) => !resource.enabled && !profileGate.allows(resource.path))
      .map((resource) => resource.path);
    const enabledSkillResources = this.resources.recordResolvedResources(resolvedPaths.skills);
    const enabledPrompts = this.resources.getEnabledPaths(resolvedPaths.prompts);
    const enabledThemes = this.resources.getEnabledPaths(resolvedPaths.themes);

    const enabledSkills = enabledSkillResources.map((resource) =>
      this.resources.mapSkillPath(resource),
    );

    // Add CLI paths metadata
    this.resources.addCliMetadata(cliExtensionPaths.extensions);
    this.resources.addCliMetadata(cliExtensionPaths.skills);

    const cliEnabledResources = this.resources.recordResolvedResources(
      cliExtensionPaths.extensions,
    );
    const cliGateNames = new Set(cliEnabledResources.map((r) => extensionGateName(r.path)));
    const enabledExtensions = this.extensionLoader
      .suppressBundledDuplicates(enabledResources, cliGateNames)
      .map((r) => r.path);
    const cliEnabledExtensions = cliEnabledResources.map((r) => r.path);
    const cliEnabledSkills = this.resources.getEnabledPaths(cliExtensionPaths.skills);
    const cliEnabledPrompts = this.resources.getEnabledPaths(cliExtensionPaths.prompts);
    const cliEnabledThemes = this.resources.getEnabledPaths(cliExtensionPaths.themes);

    const extensionPaths = this.noExtensions
      ? cliEnabledExtensions
      : this.resources.mergePaths(cliEnabledExtensions, enabledExtensions);
    const providerAuth = this.extensionLoader.mergeProviderAuthDeclarations(
      (cliExtensionPaths.providerAuth ?? []).filter((entry) => entry.enabled),
      this.noExtensions ? [] : (resolvedPaths.providerAuth ?? []).filter((entry) => entry.enabled),
    );

    const extensionsResult = await this.extensionLoader.loadFinalExtensionSet(
      extensionPaths,
      providerAuth,
      preTrustExtensions,
    );
    for (const p of this.additionalExtensionPaths) {
      if (isLocalPath(p)) {
        const resolved = this.resources.resolveResourcePath(p);
        if (!existsSync(resolved)) {
          extensionsResult.errors.push({
            path: resolved,
            error: `Extension path does not exist: ${resolved}`,
          });
        }
      }
    }
    this.extensionsResult = this.extensionsOverride
      ? this.extensionsOverride(extensionsResult)
      : extensionsResult;
    this.resources.applyExtensionSourceInfo(this.extensionsResult.extensions);

    const skillPaths = this.noSkills
      ? this.resources.mergePaths(cliEnabledSkills, this.additionalSkillPaths)
      : this.resources.mergePaths(
          [...cliEnabledSkills, ...enabledSkills],
          this.additionalSkillPaths,
        );

    this.resources.setSkillPaths(skillPaths);
    this.resources.appendMissingPathDiagnostics("skill", this.additionalSkillPaths);

    const promptPaths = this.noPromptTemplates
      ? this.resources.mergePaths(cliEnabledPrompts, this.additionalPromptTemplatePaths)
      : this.resources.mergePaths(
          [...cliEnabledPrompts, ...enabledPrompts],
          this.additionalPromptTemplatePaths,
        );

    this.resources.setPromptPaths(promptPaths);
    this.resources.appendMissingPathDiagnostics("prompt", this.additionalPromptTemplatePaths);

    const themePaths = this.noThemes
      ? this.resources.mergePaths(cliEnabledThemes, this.additionalThemePaths)
      : this.resources.mergePaths(
          [...cliEnabledThemes, ...enabledThemes],
          this.additionalThemePaths,
        );

    this.resources.setThemePaths(themePaths);
    this.resources.appendMissingPathDiagnostics("theme", this.additionalThemePaths);

    const agentsFiles = {
      agentsFiles: this.noContextFiles
        ? []
        : loadProjectContextFiles({
            cwd: this.cwd,
            agentDir: this.agentDir,
          }),
    };
    const resolvedAgentsFiles = this.agentsFilesOverride
      ? this.agentsFilesOverride(agentsFiles)
      : agentsFiles;
    this.agentsFiles = resolvedAgentsFiles.agentsFiles;

    const baseSystemPrompt = resolvePromptInput(
      this.systemPromptSource ?? this.discoverSystemPromptFile(),
      "system prompt",
    );
    this.systemPrompt = this.systemPromptOverride
      ? this.systemPromptOverride(baseSystemPrompt)
      : baseSystemPrompt;

    const discoveredAppend = this.discoverAppendSystemPromptFile();
    const appendSources =
      this.appendSystemPromptSource ?? (discoveredAppend ? [discoveredAppend] : []);
    const baseAppend = appendSources
      .map((s) => resolvePromptInput(s, "append system prompt"))
      .filter((s): s is string => s !== undefined);
    this.appendSystemPrompt = this.appendSystemPromptOverride
      ? this.appendSystemPromptOverride(baseAppend)
      : baseAppend;
    this.loaded = true;
  }

  async materializeOptionalPackage(receipt: RequirementDisclosure): Promise<void> {
    if (!isExactMaterializationReceipt(receipt, receipt.request)) {
      throw new Error("Optional package materialization requires an exact accepted receipt");
    }
    await this.packageManager.installAndPersist(receipt.request.source);
  }
  private discoverSystemPromptFile(): string | undefined {
    const projectPath = join(this.cwd, CONFIG_DIR_NAME, "SYSTEM.md");
    if (this.settingsManager.isProjectTrusted() && existsSync(projectPath)) {
      return projectPath;
    }

    const globalPath = join(this.agentDir, "SYSTEM.md");
    if (existsSync(globalPath)) {
      return globalPath;
    }

    return undefined;
  }

  private discoverAppendSystemPromptFile(): string | undefined {
    const projectPath = join(this.cwd, CONFIG_DIR_NAME, "APPEND_SYSTEM.md");
    if (this.settingsManager.isProjectTrusted() && existsSync(projectPath)) {
      return projectPath;
    }

    const globalPath = join(this.agentDir, "APPEND_SYSTEM.md");
    if (existsSync(globalPath)) {
      return globalPath;
    }

    return undefined;
  }
}
