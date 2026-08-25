import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { CONFIG_DIR_NAME } from "../config.ts";
import { loadThemeFromPath, type Theme } from "../modes/interactive/theme/theme.ts";
import type { ResourceDiagnostic } from "./diagnostics.ts";
import { canonicalizePath, isLocalPath, resolvePath } from "../utils/paths.ts";
import type { Extension } from "./extensions/types.ts";
import type { PathMetadata, ResolvedResource } from "./package-manager.ts";
import { type PromptTemplate, loadPromptTemplates } from "./prompt-templates.ts";
import { type Skill, loadSkills } from "./skills.ts";
import { createSourceInfo, type SourceInfo } from "./source-info.ts";

type SkillResult = { skills: Skill[]; diagnostics: ResourceDiagnostic[] };
type PromptResult = { prompts: PromptTemplate[]; diagnostics: ResourceDiagnostic[] };
type ThemeResult = { themes: Theme[]; diagnostics: ResourceDiagnostic[] };

export interface ResourceLoaderResourcesOptions {
  cwd: string;
  agentDir: string;
  noSkills: boolean;
  noPromptTemplates: boolean;
  noThemes: boolean;
  skillsOverride?: (base: SkillResult) => SkillResult;
  promptsOverride?: (base: PromptResult) => PromptResult;
  themesOverride?: (base: ThemeResult) => ThemeResult;
}

export interface ResourceLoaderResourcePaths {
  skillPaths?: Array<{ path: string; metadata: PathMetadata }>;
  promptPaths?: Array<{ path: string; metadata: PathMetadata }>;
  themePaths?: Array<{ path: string; metadata: PathMetadata }>;
}

type ResourceKind = "skill" | "prompt" | "theme";

export class ResourceLoaderResources {
  private readonly cwd: string;
  private readonly agentDir: string;
  private readonly noSkills: boolean;
  private readonly noPromptTemplates: boolean;
  private readonly noThemes: boolean;
  private readonly skillsOverride: ((base: SkillResult) => SkillResult) | undefined;
  private readonly promptsOverride: ((base: PromptResult) => PromptResult) | undefined;
  private readonly themesOverride: ((base: ThemeResult) => ThemeResult) | undefined;

  private skills: Skill[] = [];
  private skillDiagnostics: ResourceDiagnostic[] = [];
  private prompts: PromptTemplate[] = [];
  private promptDiagnostics: ResourceDiagnostic[] = [];
  private themes: Theme[] = [];
  private themeDiagnostics: ResourceDiagnostic[] = [];
  private lastSkillPaths: string[] = [];
  private lastPromptPaths: string[] = [];
  private lastThemePaths: string[] = [];
  private extensionSkillSourceInfos = new Map<string, SourceInfo>();
  private extensionPromptSourceInfos = new Map<string, SourceInfo>();
  private extensionThemeSourceInfos = new Map<string, SourceInfo>();
  private resourceMetadataByPath = new Map<string, PathMetadata>();

  constructor(options: ResourceLoaderResourcesOptions) {
    this.cwd = resolvePath(options.cwd);
    this.agentDir = resolvePath(options.agentDir);
    this.noSkills = options.noSkills;
    this.noPromptTemplates = options.noPromptTemplates;
    this.noThemes = options.noThemes;
    this.skillsOverride = options.skillsOverride;
    this.promptsOverride = options.promptsOverride;
    this.themesOverride = options.themesOverride;
  }

  getSkills(): SkillResult {
    return { skills: this.skills, diagnostics: this.skillDiagnostics };
  }

  getPrompts(): PromptResult {
    return { prompts: this.prompts, diagnostics: this.promptDiagnostics };
  }

  getThemes(): ThemeResult {
    return { themes: this.themes, diagnostics: this.themeDiagnostics };
  }

  reset(): void {
    this.resourceMetadataByPath = new Map();
    this.extensionSkillSourceInfos = new Map();
    this.extensionPromptSourceInfos = new Map();
    this.extensionThemeSourceInfos = new Map();
  }

  recordResolvedResources(resources: ResolvedResource[]): ResolvedResource[] {
    for (const resource of resources) {
      if (!this.resourceMetadataByPath.has(resource.path)) {
        this.resourceMetadataByPath.set(resource.path, resource.metadata);
      }
    }
    return resources.filter((resource) => resource.enabled);
  }

  getEnabledPaths(resources: ResolvedResource[]): string[] {
    return this.recordResolvedResources(resources).map((resource) => resource.path);
  }

  addCliMetadata(resources: ResolvedResource[]): void {
    for (const resource of resources) {
      if (!this.resourceMetadataByPath.has(resource.path)) {
        this.resourceMetadataByPath.set(resource.path, {
          source: "cli",
          scope: "temporary",
          origin: "top-level",
        });
      }
    }
  }

  mapSkillPath(resource: ResolvedResource): string {
    if (resource.metadata.source !== "auto" && resource.metadata.origin !== "package") {
      return resource.path;
    }
    try {
      const stats = statSync(resource.path);
      if (!stats.isDirectory()) {
        return resource.path;
      }
    } catch {
      return resource.path;
    }
    const skillFile = join(resource.path, "SKILL.md");
    if (existsSync(skillFile)) {
      if (!this.resourceMetadataByPath.has(skillFile)) {
        this.resourceMetadataByPath.set(skillFile, resource.metadata);
      }
      return skillFile;
    }
    return resource.path;
  }

  normalizeExtensionPaths(
    entries: Array<{ path: string; metadata: PathMetadata }>,
  ): Array<{ path: string; metadata: PathMetadata }> {
    return entries.map((entry) => {
      const metadata = entry.metadata.baseDir
        ? { ...entry.metadata, baseDir: this.resolveResourcePath(entry.metadata.baseDir) }
        : entry.metadata;
      return {
        path: this.resolveResourcePath(entry.path),
        metadata,
      };
    });
  }

  extendResources(paths: ResourceLoaderResourcePaths): void {
    const skillPaths = this.normalizeExtensionPaths(paths.skillPaths ?? []);
    const promptPaths = this.normalizeExtensionPaths(paths.promptPaths ?? []);
    const themePaths = this.normalizeExtensionPaths(paths.themePaths ?? []);

    for (const entry of skillPaths) {
      this.extensionSkillSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
    }
    for (const entry of promptPaths) {
      this.extensionPromptSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
    }
    for (const entry of themePaths) {
      this.extensionThemeSourceInfos.set(entry.path, createSourceInfo(entry.path, entry.metadata));
    }

    if (skillPaths.length > 0) {
      this.lastSkillPaths = this.mergePaths(
        this.lastSkillPaths,
        skillPaths.map((entry) => entry.path),
      );
      this.updateSkillsFromPaths(this.lastSkillPaths);
    }

    if (promptPaths.length > 0) {
      this.lastPromptPaths = this.mergePaths(
        this.lastPromptPaths,
        promptPaths.map((entry) => entry.path),
      );
      this.updatePromptsFromPaths(this.lastPromptPaths);
    }

    if (themePaths.length > 0) {
      this.lastThemePaths = this.mergePaths(
        this.lastThemePaths,
        themePaths.map((entry) => entry.path),
      );
      this.updateThemesFromPaths(this.lastThemePaths);
    }
  }

  setSkillPaths(paths: string[]): void {
    this.lastSkillPaths = paths;
    this.updateSkillsFromPaths(paths);
  }

  setPromptPaths(paths: string[]): void {
    this.lastPromptPaths = paths;
    this.updatePromptsFromPaths(paths);
  }

  setThemePaths(paths: string[]): void {
    this.lastThemePaths = paths;
    this.updateThemesFromPaths(paths);
  }

  appendMissingPathDiagnostics(kind: ResourceKind, paths: string[]): void {
    for (const path of paths) {
      if (kind !== "theme" && !isLocalPath(path)) {
        continue;
      }
      const resolved = this.resolveResourcePath(path);
      if (kind === "skill") {
        if (!existsSync(resolved) && !this.skillDiagnostics.some((d) => d.path === resolved)) {
          this.skillDiagnostics.push({
            type: "error",
            message: "Skill path does not exist",
            path: resolved,
          });
        }
      } else if (kind === "prompt") {
        if (!existsSync(resolved) && !this.promptDiagnostics.some((d) => d.path === resolved)) {
          this.promptDiagnostics.push({
            type: "error",
            message: "Prompt template path does not exist",
            path: resolved,
          });
        }
      } else if (!existsSync(resolved) && !this.themeDiagnostics.some((d) => d.path === resolved)) {
        this.themeDiagnostics.push({
          type: "error",
          message: "Theme path does not exist",
          path: resolved,
        });
      }
    }
  }

  applyExtensionSourceInfo(extensions: Extension[]): void {
    for (const extension of extensions) {
      extension.sourceInfo =
        this.findSourceInfoForPath(extension.path) ??
        this.getDefaultSourceInfoForPath(extension.path);
      for (const command of extension.commands.values()) {
        command.sourceInfo = extension.sourceInfo;
      }
      for (const tool of extension.tools.values()) {
        tool.sourceInfo = extension.sourceInfo;
      }
    }
  }

  mergePaths(primary: string[], additional: string[]): string[] {
    const merged: string[] = [];
    const seen = new Set<string>();

    for (const path of [...primary, ...additional]) {
      const resolved = this.resolveResourcePath(path);
      const canonicalPath = canonicalizePath(resolved);
      if (seen.has(canonicalPath)) continue;
      seen.add(canonicalPath);
      merged.push(resolved);
    }

    return merged;
  }

  resolveResourcePath(path: string): string {
    return resolvePath(path, this.cwd, { trim: true });
  }

  private updateSkillsFromPaths(skillPaths: string[]): void {
    let skillsResult: SkillResult;
    if (this.noSkills && skillPaths.length === 0) {
      skillsResult = { skills: [], diagnostics: [] };
    } else {
      skillsResult = loadSkills({
        cwd: this.cwd,
        agentDir: this.agentDir,
        skillPaths,
        includeDefaults: false,
      });
    }
    const resolvedSkills = this.skillsOverride ? this.skillsOverride(skillsResult) : skillsResult;
    this.skills = resolvedSkills.skills.map((skill) => ({
      ...skill,
      sourceInfo:
        this.findSourceInfoForPath(skill.filePath, this.extensionSkillSourceInfos) ??
        skill.sourceInfo ??
        this.getDefaultSourceInfoForPath(skill.filePath),
    }));
    this.skillDiagnostics = resolvedSkills.diagnostics;
  }

  private updatePromptsFromPaths(promptPaths: string[]): void {
    let promptsResult: PromptResult;
    if (this.noPromptTemplates && promptPaths.length === 0) {
      promptsResult = { prompts: [], diagnostics: [] };
    } else {
      const allPrompts = loadPromptTemplates({
        cwd: this.cwd,
        agentDir: this.agentDir,
        promptPaths,
        includeDefaults: false,
      });
      promptsResult = this.dedupePrompts(allPrompts);
    }
    const resolvedPrompts = this.promptsOverride
      ? this.promptsOverride(promptsResult)
      : promptsResult;
    this.prompts = resolvedPrompts.prompts.map((prompt) => ({
      ...prompt,
      sourceInfo:
        this.findSourceInfoForPath(prompt.filePath, this.extensionPromptSourceInfos) ??
        prompt.sourceInfo ??
        this.getDefaultSourceInfoForPath(prompt.filePath),
    }));
    this.promptDiagnostics = resolvedPrompts.diagnostics;
  }

  private updateThemesFromPaths(themePaths: string[]): void {
    let themesResult: ThemeResult;
    if (this.noThemes && themePaths.length === 0) {
      themesResult = { themes: [], diagnostics: [] };
    } else {
      const loaded = this.loadThemes(themePaths, false);
      const deduped = this.dedupeThemes(loaded.themes);
      themesResult = {
        themes: deduped.themes,
        diagnostics: [...loaded.diagnostics, ...deduped.diagnostics],
      };
    }
    const resolvedThemes = this.themesOverride ? this.themesOverride(themesResult) : themesResult;
    this.themes = resolvedThemes.themes.map((theme) => {
      const sourcePath = theme.sourcePath;
      theme.sourceInfo = sourcePath
        ? (this.findSourceInfoForPath(sourcePath, this.extensionThemeSourceInfos) ??
          theme.sourceInfo ??
          this.getDefaultSourceInfoForPath(sourcePath))
        : theme.sourceInfo;
      return theme;
    });
    this.themeDiagnostics = resolvedThemes.diagnostics;
  }

  private findSourceInfoForPath(
    resourcePath: string,
    extraSourceInfos?: Map<string, SourceInfo>,
  ): SourceInfo | undefined {
    if (!resourcePath) {
      return undefined;
    }

    if (resourcePath.startsWith("<")) {
      return this.getDefaultSourceInfoForPath(resourcePath);
    }

    const normalizedResourcePath = resolve(resourcePath);
    if (extraSourceInfos) {
      for (const [sourcePath, sourceInfo] of extraSourceInfos.entries()) {
        const normalizedSourcePath = resolve(sourcePath);
        if (
          normalizedResourcePath === normalizedSourcePath ||
          normalizedResourcePath.startsWith(normalizedSourcePath + sep)
        ) {
          return { ...sourceInfo, path: resourcePath };
        }
      }
    }

    const exact =
      this.resourceMetadataByPath.get(normalizedResourcePath) ??
      this.resourceMetadataByPath.get(resourcePath);
    if (exact) {
      return createSourceInfo(resourcePath, exact);
    }

    for (const [sourcePath, metadata] of this.resourceMetadataByPath.entries()) {
      const normalizedSourcePath = resolve(sourcePath);
      if (
        normalizedResourcePath === normalizedSourcePath ||
        normalizedResourcePath.startsWith(normalizedSourcePath + sep)
      ) {
        return createSourceInfo(resourcePath, metadata);
      }
    }

    return undefined;
  }

  private getDefaultSourceInfoForPath(filePath: string): SourceInfo {
    if (filePath.startsWith("<") && filePath.endsWith(">")) {
      return {
        path: filePath,
        source: filePath.slice(1, -1).split(":")[0] || "temporary",
        scope: "temporary",
        origin: "top-level",
      };
    }

    const normalizedPath = resolve(filePath);
    const agentRoots = [
      join(this.agentDir, "skills"),
      join(this.agentDir, "prompts"),
      join(this.agentDir, "themes"),
      join(this.agentDir, "extensions"),
    ];
    const projectRoots = [
      join(this.cwd, CONFIG_DIR_NAME, "skills"),
      join(this.cwd, CONFIG_DIR_NAME, "prompts"),
      join(this.cwd, CONFIG_DIR_NAME, "themes"),
      join(this.cwd, CONFIG_DIR_NAME, "extensions"),
    ];

    for (const root of agentRoots) {
      if (this.isUnderPath(normalizedPath, root)) {
        return {
          path: filePath,
          source: "local",
          scope: "user",
          origin: "top-level",
          baseDir: root,
        };
      }
    }

    for (const root of projectRoots) {
      if (this.isUnderPath(normalizedPath, root)) {
        return {
          path: filePath,
          source: "local",
          scope: "project",
          origin: "top-level",
          baseDir: root,
        };
      }
    }

    return {
      path: filePath,
      source: "local",
      scope: "temporary",
      origin: "top-level",
      baseDir: statSync(normalizedPath).isDirectory()
        ? normalizedPath
        : resolve(normalizedPath, ".."),
    };
  }

  private loadThemes(paths: string[], includeDefaults: boolean = true): ThemeResult {
    const themes: Theme[] = [];
    const diagnostics: ResourceDiagnostic[] = [];
    if (includeDefaults) {
      const defaultDirs = [
        join(this.agentDir, "themes"),
        join(this.cwd, CONFIG_DIR_NAME, "themes"),
      ];

      for (const dir of defaultDirs) {
        this.loadThemesFromDir(dir, themes, diagnostics);
      }
    }

    for (const path of paths) {
      const resolved = this.resolveResourcePath(path);
      if (!existsSync(resolved)) {
        diagnostics.push({ type: "warning", message: "theme path does not exist", path: resolved });
        continue;
      }

      try {
        const stats = statSync(resolved);
        if (stats.isDirectory()) {
          this.loadThemesFromDir(resolved, themes, diagnostics);
        } else if (stats.isFile() && resolved.endsWith(".json")) {
          this.loadThemeFromFile(resolved, themes, diagnostics);
        } else {
          diagnostics.push({
            type: "warning",
            message: "theme path is not a json file",
            path: resolved,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "failed to read theme path";
        diagnostics.push({ type: "warning", message, path: resolved });
      }
    }

    return { themes, diagnostics };
  }

  private loadThemesFromDir(dir: string, themes: Theme[], diagnostics: ResourceDiagnostic[]): void {
    if (!existsSync(dir)) {
      return;
    }

    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        let isFile = entry.isFile();
        if (entry.isSymbolicLink()) {
          try {
            isFile = statSync(join(dir, entry.name)).isFile();
          } catch {
            continue;
          }
        }
        if (!isFile || !entry.name.endsWith(".json")) {
          continue;
        }
        this.loadThemeFromFile(join(dir, entry.name), themes, diagnostics);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "failed to read theme directory";
      diagnostics.push({ type: "warning", message, path: dir });
    }
  }

  private loadThemeFromFile(
    filePath: string,
    themes: Theme[],
    diagnostics: ResourceDiagnostic[],
  ): void {
    try {
      themes.push(loadThemeFromPath(filePath));
    } catch (error) {
      const message = error instanceof Error ? error.message : "failed to load theme";
      diagnostics.push({ type: "warning", message, path: filePath });
    }
  }

  private dedupePrompts(prompts: PromptTemplate[]): PromptResult {
    const seen = new Map<string, PromptTemplate>();
    const diagnostics: ResourceDiagnostic[] = [];

    for (const prompt of prompts) {
      const existing = seen.get(prompt.name);
      if (existing) {
        diagnostics.push({
          type: "collision",
          message: "name /" + prompt.name + " collision",
          path: prompt.filePath,
          collision: {
            resourceType: "prompt",
            name: prompt.name,
            winnerPath: existing.filePath,
            loserPath: prompt.filePath,
          },
        });
      } else {
        seen.set(prompt.name, prompt);
      }
    }

    return { prompts: Array.from(seen.values()), diagnostics };
  }

  private dedupeThemes(themes: Theme[]): ThemeResult {
    const seen = new Map<string, Theme>();
    const diagnostics: ResourceDiagnostic[] = [];

    for (const theme of themes) {
      const name = theme.name ?? "unnamed";
      const existing = seen.get(name);
      if (existing) {
        diagnostics.push({
          type: "collision",
          message: "name " + name + " collision",
          ...(theme.sourcePath === undefined ? {} : { path: theme.sourcePath }),
          collision: {
            resourceType: "theme",
            name,
            winnerPath: existing.sourcePath ?? "<builtin>",
            loserPath: theme.sourcePath ?? "<builtin>",
          },
        });
      } else {
        seen.set(name, theme);
      }
    }

    return { themes: Array.from(seen.values()), diagnostics };
  }

  private isUnderPath(target: string, root: string): boolean {
    const normalizedRoot = resolve(root);
    if (target === normalizedRoot) {
      return true;
    }
    const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;
    return target.startsWith(prefix);
  }
}
