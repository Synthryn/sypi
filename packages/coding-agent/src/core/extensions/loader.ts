/**
 * Extension loader - loads TypeScript extension modules using jiti.
 *
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "../../config.ts";
import { resolvePath } from "../../utils/paths.ts";
import { createEventBus, type EventBus } from "../event-bus.ts";
import { clearExtensionApiCache, extensionApiRefusal } from "../extension-api-gate.ts";
import { parseSypiPackageManifest, type SypiExtensionManifest } from "../package-manifest.ts";
import { extensionGateName } from "../profile.ts";
import { createSyntheticSourceInfo } from "../source-info.ts";
import { time } from "../timings.ts";
import { runWithToolAuthority, ToolAuthority } from "../tool-authority.ts";
import type {
  Extension,
  ExtensionFactory,
  ExtensionRuntime,
  LoadExtensionsResult,
} from "./types.ts";
import { createExtensionJiti } from "./jiti.ts";
import { createExtensionAPI } from "./loader-api.ts";
import {
  createExtensionRuntimeScope,
  deduplicateExtensionActivation,
  restoreFailedExtensionRuntime,
  type ExtensionLoadResult,
} from "./activation.ts";
import { STALE_EXTENSION_CONTEXT_MESSAGE } from "./runtime-types.ts";

export { createExtensionModuleImporter } from "./jiti.ts";

let extensionCacheCwd: string | undefined;
let extensionCacheGeneration = 0;
const extensionCache = new Map<string, ExtensionFactory>();

interface ExtensionCacheToken {
  cwd: string;
  generation: number;
}

export function clearExtensionCache(): void {
  extensionCache.clear();
  // A reload must re-read declared ranges too: an edited manifest that still
  // answered from cache would load an extension the gate has since refused.
  clearExtensionApiCache();
  extensionCacheCwd = undefined;
  extensionCacheGeneration++;
}

function useExtensionCacheCwd(cwd: string): ExtensionCacheToken {
  const resolvedCwd = resolvePath(cwd);
  if (extensionCacheCwd !== undefined && extensionCacheCwd !== resolvedCwd) {
    clearExtensionCache();
  }
  extensionCacheCwd = resolvedCwd;
  return { cwd: resolvedCwd, generation: extensionCacheGeneration };
}

/**
 * Throwing stub used before Runner.bindCore() replaces action methods.
 */
function notInitialized(): never {
  throw new Error(
    "Extension runtime not initialized. Action methods cannot be called during extension loading.",
  );
}

/**
 * Create a runtime with throwing stubs for action methods.
 * Runner.bindCore() replaces these with real implementations.
 */
export function createExtensionRuntime(
  readRegistrationScopedSettings: ExtensionRuntime["readRegistrationScopedSettings"] = () =>
    undefined,
): ExtensionRuntime {
  const state: { staleMessage?: string } = {};
  const assertActive = () => {
    if (state.staleMessage) {
      throw new Error(state.staleMessage);
    }
  };

  const runtime: ExtensionRuntime = {
    toolAuthority: new ToolAuthority(),
    readRegistrationScopedSettings,
    sendMessage: notInitialized,
    sendUserMessage: notInitialized,
    appendEntry: notInitialized,
    setSessionName: notInitialized,
    getSessionName: notInitialized,
    setLabel: notInitialized,
    getActiveTools: notInitialized,
    getAllTools: notInitialized,
    setActiveTools: notInitialized,
    // registerTool() is valid during extension load; refresh is only needed post-bind.
    refreshTools: () => {},
    getCommands: notInitialized,
    setModel: () => Promise.reject(new Error("Extension runtime not initialized")),
    getThinkingLevel: notInitialized,
    setThinkingLevel: notInitialized,
    flagValues: new Map(),
    pendingProviderRegistrations: [],
    pendingNativeProviderRegistrations: [],
    assertActive,
    invalidate: (message) => {
      state.staleMessage ??= message ?? STALE_EXTENSION_CONTEXT_MESSAGE;
    },
    // Pre-bind: queue registrations so bindCore() can flush them once the
    // model registry is available. bindCore() replaces both with direct calls.
    registerProvider: (name, config, extensionPath = "<unknown>") => {
      runtime.pendingProviderRegistrations.push({ name, config, extensionPath });
    },
    registerNativeProvider: (provider, extensionPath = "<unknown>") => {
      runtime.pendingNativeProviderRegistrations.push({ provider, extensionPath });
    },
    unregisterProvider: (name) => {
      runtime.pendingProviderRegistrations = runtime.pendingProviderRegistrations.filter(
        (r) => r.name !== name,
      );
      runtime.pendingNativeProviderRegistrations =
        runtime.pendingNativeProviderRegistrations.filter((r) => r.provider.id !== name);
    },
  };

  return runtime;
}

function isCurrentCacheToken(
  cacheToken: ExtensionCacheToken | undefined,
): cacheToken is ExtensionCacheToken {
  return (
    cacheToken !== undefined &&
    extensionCacheCwd === cacheToken.cwd &&
    extensionCacheGeneration === cacheToken.generation
  );
}

function isCurrentLoadGeneration(token: ExtensionCacheToken): boolean {
  return extensionCacheGeneration === token.generation;
}

async function loadExtensionModule(
  extensionPath: string,
  jiti: ReturnType<typeof createExtensionJiti>,
  cacheToken?: ExtensionCacheToken,
) {
  if (isCurrentCacheToken(cacheToken)) {
    const cachedFactory = extensionCache.get(extensionPath);
    if (cachedFactory) {
      return cachedFactory;
    }
  }

  const containmentError = extensionRealpathContainmentError(extensionPath);
  if (containmentError !== undefined) throw new Error(containmentError);
  const module = await jiti.import(extensionPath, { default: true });
  const factory = module as ExtensionFactory;
  if (typeof factory !== "function") {
    return undefined;
  }
  if (isCurrentCacheToken(cacheToken)) {
    extensionCache.set(extensionPath, factory);
  }
  return factory;
}

/**
 * Create an Extension object with empty collections.
 */
function createExtension(extensionPath: string, resolvedPath: string): Extension {
  const source =
    extensionPath.startsWith("<") && extensionPath.endsWith(">")
      ? extensionPath.slice(1, -1).split(":")[0] || "temporary"
      : "local";
  const baseDir = extensionPath.startsWith("<") ? undefined : path.dirname(resolvedPath);

  return {
    path: extensionPath,
    resolvedPath,
    sourceInfo: createSyntheticSourceInfo(extensionPath, {
      source,
      ...(baseDir === undefined ? {} : { baseDir }),
    }),
    handlers: new Map(),
    tools: new Map(),
    messageRenderers: new Map(),
    entryRenderers: new Map(),
    commands: new Map(),
    settingsRoutes: new Map(),
    settingsTabs: new Map(),
    settingsRows: new Map(),
    flags: new Map(),
    shortcuts: new Map(),
  };
}

async function loadExtension(
  extensionPath: string,
  cwd: string,
  eventBus: EventBus,
  runtime: ExtensionRuntime,
  jiti: ReturnType<typeof createExtensionJiti>,
  cacheToken?: ExtensionCacheToken,
): Promise<ExtensionLoadResult> {
  const resolvedPath = resolvePath(extensionPath, cwd, { normalizeUnicodeSpaces: true });
  const token = cacheToken ?? { cwd, generation: extensionCacheGeneration };

  return deduplicateExtensionActivation(runtime, resolvedPath, async () => {
    if (!isCurrentLoadGeneration(token)) return { extension: null, error: null, stale: true };

    // Gated before import: an extension built against an API it was never
    // checked against fails later, deeper, and less legibly than it fails here.
    const refusal = extensionApiRefusal(resolvedPath, extensionGateName(resolvedPath));
    if (refusal !== undefined) {
      return { extension: null, error: refusal };
    }

    return runWithToolAuthority(runtime.toolAuthority, async () => {
      const scope = createExtensionRuntimeScope(runtime, eventBus);
      const pendingProviderRegistrations = [...runtime.pendingProviderRegistrations];
      const pendingNativeProviderRegistrations = [...runtime.pendingNativeProviderRegistrations];
      const flagValues = new Map(runtime.flagValues);
      try {
        const factory = await loadExtensionModule(resolvedPath, jiti, cacheToken);
        time(`${extensionPath} module import`, "extensions");
        if (!factory) {
          return {
            extension: null,
            error: `Extension does not export a valid factory function: ${extensionPath}`,
          };
        }

        const extension = createExtension(extensionPath, resolvedPath);
        const api = createExtensionAPI(extension, scope.runtime, cwd, scope.eventBus);
        await factory(api);
        time(`${extensionPath} factory`, "extensions");
        if (!isCurrentLoadGeneration(token)) {
          scope.close();
          restoreFailedExtensionRuntime(
            runtime,
            pendingProviderRegistrations,
            pendingNativeProviderRegistrations,
            flagValues,
          );
          return { extension: null, error: null, stale: true };
        }

        return { extension, error: null };
      } catch (err) {
        scope.close();
        restoreFailedExtensionRuntime(
          runtime,
          pendingProviderRegistrations,
          pendingNativeProviderRegistrations,
          flagValues,
        );
        if (!isCurrentLoadGeneration(token)) {
          return { extension: null, error: null, stale: true };
        }
        const message = err instanceof Error ? err.message : String(err);
        return { extension: null, error: `Failed to load extension: ${message}` };
      }
    });
  });
}

/**
 * An extension entry is authorized by the nearest package manifest found from
 * its lexical path. Resolve both immediately before import so a symlinked
 * manifest entry cannot escape that package, including after discovery.
 */
function extensionRealpathContainmentError(entryPath: string): string | undefined {
  let packageDir = path.dirname(entryPath);
  for (;;) {
    if (fs.existsSync(path.join(packageDir, "package.json"))) break;
    const parent = path.dirname(packageDir);
    if (parent === packageDir) return "Extension package manifest not found";
    packageDir = parent;
  }

  try {
    const realPackageDir = fs.realpathSync(packageDir);
    const realEntryPath = fs.realpathSync(entryPath);
    const relative = path.relative(realPackageDir, realEntryPath);
    if (relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== "..") {
      return undefined;
    }
    return "Extension entry escapes its package directory";
  } catch {
    return "Extension entry could not be resolved safely";
  }
}

/**
 * Create an Extension from an inline factory function.
 */
export async function loadExtensionFromFactory(
  factory: ExtensionFactory,
  cwd: string,
  eventBus: EventBus,
  runtime: ExtensionRuntime,
  extensionPath = "<inline>",
): Promise<Extension> {
  const token = { cwd: resolvePath(cwd), generation: extensionCacheGeneration };
  const result = await deduplicateExtensionActivation(runtime, extensionPath, async () => {
    if (!isCurrentLoadGeneration(token)) throw new Error(STALE_EXTENSION_CONTEXT_MESSAGE);
    return runWithToolAuthority(runtime.toolAuthority, async () => {
      const scope = createExtensionRuntimeScope(runtime, eventBus);
      const pendingProviderRegistrations = [...runtime.pendingProviderRegistrations];
      const pendingNativeProviderRegistrations = [...runtime.pendingNativeProviderRegistrations];
      const flagValues = new Map(runtime.flagValues);
      try {
        const extension = createExtension(extensionPath, extensionPath);
        const api = createExtensionAPI(extension, scope.runtime, token.cwd, scope.eventBus);
        await factory(api);
        time(`${extensionPath} factory`, "extensions");
        if (!isCurrentLoadGeneration(token)) throw new Error(STALE_EXTENSION_CONTEXT_MESSAGE);
        return { extension, error: null };
      } catch (error) {
        scope.close();
        restoreFailedExtensionRuntime(
          runtime,
          pendingProviderRegistrations,
          pendingNativeProviderRegistrations,
          flagValues,
        );
        throw error;
      }
    });
  });
  if (result.extension === null) {
    throw new Error(result.error ?? STALE_EXTENSION_CONTEXT_MESSAGE);
  }
  return result.extension;
}

/**
 * Load extensions from paths.
 */
async function loadExtensionsInternal(
  paths: string[],
  cwd: string,
  eventBus?: EventBus,
  runtime?: ExtensionRuntime,
  useCache = false,
): Promise<LoadExtensionsResult> {
  const extensions: Extension[] = [];
  const errors: Array<{ path: string; error: string }> = [];
  const cacheToken = useCache ? useExtensionCacheCwd(cwd) : undefined;
  const resolvedCwd = cacheToken?.cwd ?? resolvePath(cwd);
  const resolvedEventBus = eventBus ?? createEventBus();
  const resolvedRuntime = runtime ?? createExtensionRuntime();
  const jiti = createExtensionJiti();
  let stale = false;

  for (const extPath of paths) {
    const result = await loadExtension(
      extPath,
      resolvedCwd,
      resolvedEventBus,
      resolvedRuntime,
      jiti,
      cacheToken,
    );
    if (result.stale) {
      stale = true;
      break;
    }
    const { extension, error } = result;

    if (error) {
      errors.push({ path: extPath, error });
      continue;
    }

    if (extension) {
      extensions.push(extension);
    }
  }

  if (stale) throw new Error(STALE_EXTENSION_CONTEXT_MESSAGE);

  return {
    extensions,
    errors,
    runtime: resolvedRuntime,
  };
}

export async function loadExtensions(
  paths: string[],
  cwd: string,
  eventBus?: EventBus,
  runtime?: ExtensionRuntime,
): Promise<LoadExtensionsResult> {
  return loadExtensionsInternal(paths, cwd, eventBus, runtime);
}

export async function loadExtensionsCached(
  paths: string[],
  cwd: string,
  eventBus?: EventBus,
  runtime?: ExtensionRuntime,
): Promise<LoadExtensionsResult> {
  return loadExtensionsInternal(paths, cwd, eventBus, runtime, true);
}

function readSypiExtensionManifest(packageJsonPath: string): SypiExtensionManifest | null {
  try {
    const result = parseSypiPackageManifest(fs.readFileSync(packageJsonPath, "utf-8"));
    return result.status === "valid" && result.manifest.kind === "extension"
      ? result.manifest
      : null;
  } catch {
    return null;
  }
}

function isExtensionFile(name: string): boolean {
  return name.endsWith(".ts") || name.endsWith(".js");
}

/**
 * Resolve extension entry points from a directory.
 *
 * Checks for:
 * 1. package.json with "sypi.extensions" field -> returns declared paths
 * 2. index.ts or index.js -> returns the index file
 *
 * Returns resolved paths or null if no entry points found.
 */
function resolveExtensionEntries(dir: string): string[] | null {
  // Check for package.json with a SyPi extension manifest first.
  const packageJsonPath = path.join(dir, "package.json");
  if (fs.existsSync(packageJsonPath)) {
    const manifest = readSypiExtensionManifest(packageJsonPath);
    // A valid declared list owns this package's entrypoints. Missing declared
    // files are skipped, but must never cause an undeclared index to load.
    if (manifest?.extensions !== undefined) {
      const entries: string[] = [];
      for (const extPath of manifest.extensions) {
        const resolvedExtPath = path.resolve(dir, extPath);
        if (fs.existsSync(resolvedExtPath)) {
          entries.push(resolvedExtPath);
        }
      }
      if (entries.length > 0) {
        return entries;
      }
    }
  }

  // Check for index.ts or index.js
  const indexTs = path.join(dir, "index.ts");
  const indexJs = path.join(dir, "index.js");
  if (fs.existsSync(indexTs)) {
    return [indexTs];
  }
  if (fs.existsSync(indexJs)) {
    return [indexJs];
  }

  return null;
}

/**
 * Discover extensions in a directory.
 *
 * Discovery rules:
 * 1. Direct files: `extensions/*.ts` or `*.js` → load
 * 2. Subdirectory with index: `extensions/* /index.ts` or `index.js` → load
 * 3. Subdirectory with package.json: `extensions/* /package.json` with a "sypi.extensions" field → load what it declares
 *
 * No recursion beyond one level. Complex packages must use package.json manifest.
 */
function discoverExtensionsInDir(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }

  const discovered: string[] = [];

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });

    for (const entry of entries) {
      const entryPath = path.join(dir, entry.name);

      // 1. Direct files: *.ts or *.js
      if ((entry.isFile() || entry.isSymbolicLink()) && isExtensionFile(entry.name)) {
        discovered.push(entryPath);
        continue;
      }

      // 2 & 3. Subdirectories
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        const subEntries = resolveExtensionEntries(entryPath);
        if (subEntries) {
          discovered.push(...subEntries);
        }
      }
    }
  } catch {
    return [];
  }

  return discovered;
}

/**
 * Discover and load extensions from standard locations.
 */
export async function discoverAndLoadExtensions(
  configuredPaths: string[],
  cwd: string,
  agentDir: string = getAgentDir(),
  eventBus?: EventBus,
  options?: { readonly projectTrusted?: boolean },
): Promise<LoadExtensionsResult> {
  const resolvedCwd = resolvePath(cwd);
  const resolvedAgentDir = resolvePath(agentDir);
  const allPaths: string[] = [];
  const seen = new Set<string>();

  const addPaths = (paths: string[]) => {
    for (const p of paths) {
      const resolved = path.resolve(p);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        allPaths.push(p);
      }
    }
  };

  // 1. Project-local extensions: cwd/${CONFIG_DIR_NAME}/extensions/
  if (options?.projectTrusted !== false) {
    const localExtDir = path.join(resolvedCwd, CONFIG_DIR_NAME, "extensions");
    addPaths(discoverExtensionsInDir(localExtDir));
  }

  // 2. Global extensions: agentDir/extensions/
  const globalExtDir = path.join(resolvedAgentDir, "extensions");
  addPaths(discoverExtensionsInDir(globalExtDir));

  // 3. Explicitly configured paths
  for (const p of configuredPaths) {
    const resolved = resolvePath(p, resolvedCwd, { normalizeUnicodeSpaces: true });
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      // Check for package.json with a SyPi manifest or index.ts.
      const entries = resolveExtensionEntries(resolved);
      if (entries) {
        addPaths(entries);
        continue;
      }
      // No explicit entries - discover individual files in directory
      addPaths(discoverExtensionsInDir(resolved));
      continue;
    }

    addPaths([resolved]);
  }

  return loadExtensions(allPaths, resolvedCwd, eventBus);
}
