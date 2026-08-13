import { loadProviderAuthPackage } from "@synthryn/sypi-ai";
import type { EventBus } from "./event-bus.ts";
import { extensionApiRefusal } from "./extension-api-gate.ts";
import { createExtensionIdentityResolver } from "./extension-identity.ts";
import {
  createExtensionModuleImporter,
  loadExtensionFromFactory,
  loadExtensionsCached,
} from "./extensions/loader.ts";
import type {
  Extension,
  ExtensionRuntime,
  InlineExtension,
  LoadExtensionsResult,
} from "./extensions/types.ts";
import type {
  DefaultPackageManager,
  ResolvedProviderAuthPackage,
  ResolvedResource,
} from "./package-manager.ts";
import { resolvePath } from "../utils/paths.ts";
import type { PackageSource } from "./settings-manager.ts";

export interface ResourceLoaderExtensionOptions {
  cwd: string;
  eventBus: EventBus;
  packageManager: DefaultPackageManager;
  additionalExtensionPaths: string[];
  extensionFactories: () => readonly InlineExtension[];
  bundledCoreSources: PackageSource[];
  noExtensions: boolean;
  createHostExtensionRuntime: () => ExtensionRuntime;
  mergePaths: (primary: string[], additional: string[]) => string[];
}

export class ResourceLoaderExtensions {
  private readonly cwd: string;
  private readonly eventBus: EventBus;
  private readonly packageManager: DefaultPackageManager;
  private readonly additionalExtensionPaths: string[];
  private readonly extensionFactories: () => readonly InlineExtension[];
  private readonly bundledCoreSources: PackageSource[];
  private readonly noExtensions: boolean;
  private readonly createHostExtensionRuntime: () => ExtensionRuntime;
  private readonly mergePaths: (primary: string[], additional: string[]) => string[];

  constructor(options: ResourceLoaderExtensionOptions) {
    this.cwd = options.cwd;
    this.eventBus = options.eventBus;
    this.packageManager = options.packageManager;
    this.additionalExtensionPaths = options.additionalExtensionPaths;
    this.extensionFactories = options.extensionFactories;
    this.bundledCoreSources = options.bundledCoreSources;
    this.noExtensions = options.noExtensions;
    this.createHostExtensionRuntime = options.createHostExtensionRuntime;
    this.mergePaths = options.mergePaths;
  }

  suppressBundledDuplicates(
    extensions: readonly ResolvedResource[],
    replacements: readonly ResolvedResource[],
  ): ResolvedResource[] {
    const identities = createExtensionIdentityResolver();
    const replacementIdentities = new Set(
      replacements.map((resource) => identities.resolve(resource.path, resource.metadata.baseDir)),
    );
    return extensions.filter(
      (resource) =>
        !this.isBundledCoreResource(resource) ||
        !replacementIdentities.has(identities.resolve(resource.path, resource.metadata.baseDir)),
    );
  }

  async loadCurrentExtensionSet(options: {
    includeInlineFactories: boolean;
  }): Promise<LoadExtensionsResult> {
    const resolvedPaths = await this.packageManager.resolve();
    const cliExtensionPaths = await this.packageManager.resolveExtensionSources(
      this.additionalExtensionPaths,
      {
        temporary: true,
      },
    );
    const cliEnabledResources = cliExtensionPaths.extensions.filter((resource) => resource.enabled);
    const enabledExtensions = this.suppressBundledDuplicates(
      resolvedPaths.extensions.filter((resource) => resource.enabled),
      cliEnabledResources,
    ).map((resource) => resource.path);
    const cliEnabledExtensions = cliEnabledResources.map((resource) => resource.path);
    const extensionPaths = this.noExtensions
      ? cliEnabledExtensions
      : this.mergePaths(cliEnabledExtensions, enabledExtensions);
    const providerAuth = this.mergeProviderAuthDeclarations(
      (cliExtensionPaths.providerAuth ?? []).filter((entry) => entry.enabled),
      this.noExtensions ? [] : (resolvedPaths.providerAuth ?? []).filter((entry) => entry.enabled),
    );
    const extensionsResult = await loadExtensionsCached(
      extensionPaths,
      this.cwd,
      this.eventBus,
      this.createHostExtensionRuntime(),
    );
    const providerAuthExtensions = await this.loadProviderAuthDeclarations(
      providerAuth,
      extensionsResult.runtime,
    );
    extensionsResult.extensions.push(...providerAuthExtensions.extensions);
    extensionsResult.errors.push(...providerAuthExtensions.errors);
    if (!options.includeInlineFactories) {
      return extensionsResult;
    }

    const inlineExtensions = await this.loadExtensionFactories(extensionsResult.runtime);
    extensionsResult.extensions.push(...inlineExtensions.extensions);
    extensionsResult.errors.push(...inlineExtensions.errors);
    return extensionsResult;
  }

  mergeProviderAuthDeclarations(
    ...groups: readonly (readonly ResolvedProviderAuthPackage[])[]
  ): ResolvedProviderAuthPackage[] {
    const merged = new Map<string, ResolvedProviderAuthPackage>();
    for (const group of groups) {
      for (const entry of group) {
        if (!merged.has(entry.provider)) merged.set(entry.provider, entry);
      }
    }
    return [...merged.values()];
  }

  async loadFinalExtensionSet(
    extensionPaths: string[],
    providerAuth: readonly ResolvedProviderAuthPackage[],
    preTrustExtensions: LoadExtensionsResult | undefined,
  ): Promise<LoadExtensionsResult> {
    if (!preTrustExtensions) {
      const extensionsResult = await loadExtensionsCached(
        extensionPaths,
        this.cwd,
        this.eventBus,
        this.createHostExtensionRuntime(),
      );
      const inlineExtensions = await this.loadExtensionFactories(extensionsResult.runtime);
      const providerAuthExtensions = await this.loadProviderAuthDeclarations(
        providerAuth,
        extensionsResult.runtime,
      );
      extensionsResult.extensions.push(...inlineExtensions.extensions);
      extensionsResult.extensions.push(...providerAuthExtensions.extensions);
      extensionsResult.errors.push(...inlineExtensions.errors);
      extensionsResult.errors.push(...providerAuthExtensions.errors);
      this.addExtensionConflictDiagnostics(extensionsResult);
      return extensionsResult;
    }

    const preloadedByPath = new Map(
      preTrustExtensions.extensions
        .filter((extension) => !extension.path.startsWith("<inline:"))
        .map((extension) => [extension.resolvedPath, extension]),
    );
    const failedPreloadPaths = new Set(
      preTrustExtensions.errors.map((error) => this.resolveExtensionLoadPath(error.path)),
    );
    const remainingPaths = extensionPaths.filter((path) => {
      const resolvedPath = this.resolveExtensionLoadPath(path);
      return !preloadedByPath.has(resolvedPath) && !failedPreloadPaths.has(resolvedPath);
    });
    const remainingExtensions = await loadExtensionsCached(
      remainingPaths,
      this.cwd,
      this.eventBus,
      preTrustExtensions.runtime,
    );
    const loadedByPath = new Map(preloadedByPath);
    for (const extension of remainingExtensions.extensions) {
      loadedByPath.set(extension.resolvedPath, extension);
    }

    const inlineExtensions = await this.loadExtensionFactories(preTrustExtensions.runtime);
    const providerAuthPaths = new Set(providerAuth.map((entry) => entry.path));
    const preloadedProviderAuth = preTrustExtensions.extensions.filter((extension) =>
      providerAuthPaths.has(extension.path),
    );
    const remainingProviderAuth = providerAuth.filter(
      (entry) => !preloadedByPath.has(this.resolveExtensionLoadPath(entry.path)),
    );
    const providerAuthExtensions = await this.loadProviderAuthDeclarations(
      remainingProviderAuth,
      remainingExtensions.runtime,
    );
    const orderedExtensions = extensionPaths
      .map((path) => loadedByPath.get(this.resolveExtensionLoadPath(path)))
      .filter((extension): extension is Extension => extension !== undefined);
    orderedExtensions.push(...inlineExtensions.extensions);
    orderedExtensions.push(...preloadedProviderAuth, ...providerAuthExtensions.extensions);

    const extensionsResult: LoadExtensionsResult = {
      extensions: orderedExtensions,
      errors: [
        ...preTrustExtensions.errors,
        ...remainingExtensions.errors,
        ...inlineExtensions.errors,
        ...providerAuthExtensions.errors,
      ],
      runtime: preTrustExtensions.runtime,
    };
    this.addExtensionConflictDiagnostics(extensionsResult);
    return extensionsResult;
  }

  private isBundledCoreResource(resource: ResolvedResource): boolean {
    return this.bundledCoreSources.some((source) => {
      const sourceString = typeof source === "string" ? source : source.source;
      return resource.metadata.source === sourceString;
    });
  }

  private resolveExtensionLoadPath(path: string): string {
    return resolvePath(path, this.cwd, { normalizeUnicodeSpaces: true });
  }

  private async loadProviderAuthDeclarations(
    entries: readonly ResolvedProviderAuthPackage[],
    runtime: ExtensionRuntime,
  ): Promise<{ extensions: Extension[]; errors: Array<{ path: string; error: string }> }> {
    const extensions: Extension[] = [];
    const errors: Array<{ path: string; error: string }> = [];
    const importer = createExtensionModuleImporter();
    for (const entry of entries) {
      const refusal = extensionApiRefusal(entry.path, entry.provider);
      if (refusal !== undefined) {
        errors.push({ path: entry.path, error: refusal });
        continue;
      }
      try {
        const provider = await loadProviderAuthPackage(
          {
            provider: entry.provider,
            name: entry.name,
            modes: entry.modes,
            specifier: entry.path,
          },
          importer,
        );
        const extension = await loadExtensionFromFactory(
          (api) => {
            api.registerProvider(provider);
          },
          this.cwd,
          this.eventBus,
          runtime,
          entry.path,
        );
        extensions.push(extension);
      } catch (error) {
        errors.push({
          path: entry.path,
          error:
            error instanceof Error ? error.message : "failed to load provider auth declaration",
        });
      }
    }
    return { extensions, errors };
  }

  private async loadExtensionFactories(runtime: ExtensionRuntime): Promise<{
    extensions: Extension[];
    errors: Array<{ path: string; error: string }>;
  }> {
    const extensions: Extension[] = [];
    const errors: Array<{ path: string; error: string }> = [];

    for (const [index, input] of this.extensionFactories().entries()) {
      const isNamed = typeof input !== "function";
      const factory = isNamed ? input.factory : input;
      const extensionPath = "<inline:" + (isNamed ? input.name : index + 1) + ">";
      try {
        const extension = await loadExtensionFromFactory(
          factory,
          this.cwd,
          this.eventBus,
          runtime,
          extensionPath,
        );
        if (isNamed && input.hidden !== undefined) {
          extension.hidden = input.hidden;
        }
        extensions.push(extension);
      } catch (error) {
        const message = error instanceof Error ? error.message : "failed to load extension";
        errors.push({ path: extensionPath, error: message });
      }
    }

    return { extensions, errors };
  }

  private addExtensionConflictDiagnostics(extensionsResult: LoadExtensionsResult): void {
    const conflicts = this.detectExtensionConflicts(extensionsResult.extensions);
    for (const conflict of conflicts) {
      extensionsResult.errors.push({ path: conflict.path, error: conflict.message });
    }
  }

  private detectExtensionConflicts(
    extensions: Extension[],
  ): Array<{ path: string; message: string }> {
    const conflicts: Array<{ path: string; message: string }> = [];
    const toolOwners = new Map<string, string>();
    const flagOwners = new Map<string, string>();

    for (const extension of extensions) {
      for (const toolName of extension.tools.keys()) {
        const existingOwner = toolOwners.get(toolName);
        if (existingOwner && existingOwner !== extension.path) {
          conflicts.push({
            path: extension.path,
            message: 'Tool "' + toolName + '" conflicts with ' + existingOwner,
          });
        } else {
          toolOwners.set(toolName, extension.path);
        }
      }

      for (const flagName of extension.flags.keys()) {
        const existingOwner = flagOwners.get(flagName);
        if (existingOwner && existingOwner !== extension.path) {
          conflicts.push({
            path: extension.path,
            message: 'Flag "--' + flagName + '" conflicts with ' + existingOwner,
          });
        } else {
          flagOwners.set(flagName, extension.path);
        }
      }
    }

    return conflicts;
  }
}
