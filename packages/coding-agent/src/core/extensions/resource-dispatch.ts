import { runWithToolAuthority } from "../tool-authority.ts";
import type { ResourcesDiscoverEvent, ResourcesDiscoverResult } from "./types.ts";
import type { ExtensionEventDispatcherDeps } from "./runner-events.ts";

export async function dispatchResourcesDiscover(
  deps: ExtensionEventDispatcherDeps,
  cwd: string,
  reason: ResourcesDiscoverEvent["reason"],
): Promise<{
  skillPaths: Array<{ path: string; extensionPath: string }>;
  promptPaths: Array<{ path: string; extensionPath: string }>;
  themePaths: Array<{ path: string; extensionPath: string }>;
}> {
  const generation = deps.getGeneration();
  const ctx = deps.createContext();
  const skillPaths: Array<{ path: string; extensionPath: string }> = [];
  const promptPaths: Array<{ path: string; extensionPath: string }> = [];
  const themePaths: Array<{ path: string; extensionPath: string }> = [];

  for (const ext of deps.extensions) {
    const handlers = ext.handlers.get("resources_discover");
    if (!handlers || handlers.length === 0) continue;

    for (const handler of handlers) {
      try {
        const event: ResourcesDiscoverEvent = { type: "resources_discover", cwd, reason };
        const handlerResult = await runWithToolAuthority(deps.runtime.toolAuthority, () =>
          handler(event, ctx),
        );
        if (!deps.isGenerationCurrent(generation)) {
          return { skillPaths: [], promptPaths: [], themePaths: [] };
        }
        const result = handlerResult as ResourcesDiscoverResult | undefined;

        if (result?.skillPaths?.length) {
          skillPaths.push(...result.skillPaths.map((path) => ({ path, extensionPath: ext.path })));
        }
        if (result?.promptPaths?.length) {
          promptPaths.push(
            ...result.promptPaths.map((path) => ({ path, extensionPath: ext.path })),
          );
        }
        if (result?.themePaths?.length) {
          themePaths.push(...result.themePaths.map((path) => ({ path, extensionPath: ext.path })));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        deps.emitError({
          extensionPath: ext.path,
          event: "resources_discover",
          error: message,
          stack,
        });
      }
    }
  }

  return { skillPaths, promptPaths, themePaths };
}
