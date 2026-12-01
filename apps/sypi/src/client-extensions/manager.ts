import type { InstalledExtension } from "../runtime/extensions.ts";
import type { RuntimeControl } from "../runtime/control.ts";
import type { FeatureContext } from "../features/feature.ts";
import type { ClientModule } from "./api.ts";
import { createPages } from "./pages.ts";
import { createSharedTerminals } from "./terminals.ts";

export type ClientModuleLoaders = Readonly<Record<string, () => Promise<ClientModule>>>;

export interface ClientExtensions {
  /** Makes the screen match `installed`: modules of enabled packages run, the rest are undone. */
  sync(installed: readonly InstalledExtension[]): void;
  dispose(): void;
  /** Resolves when every module started so far has finished loading (for tests and shutdown). */
  idle(): Promise<void>;
}

interface Running {
  readonly version: string;
  readonly module: string;
  /** Stops it and drops everything it added. Absent until the module has loaded. */
  undo: (() => void) | undefined;
}

/**
 * Runs the client half of every enabled package that declares `clientSurfaces`, and only while it
 * is enabled: turning a package off, removing it or changing its version undoes what it added
 * (pages closed, terminals ended, actions gone) without a restart. A module the client does not
 * ship adds nothing.
 */
export function createClientExtensions(deps: {
  readonly context: FeatureContext;
  readonly control: RuntimeControl;
  readonly home: string;
  readonly loaders: ClientModuleLoaders;
}): ClientExtensions {
  const running = new Map<string, Running>();
  const starting = new Set<Promise<unknown>>();
  const shared = createSharedTerminals();
  let closed = false;
  const stop = (id: string): void => {
    const entry = running.get(id);
    running.delete(id);
    entry?.undo?.();
  };
  const start = (extension: InstalledExtension): void => {
    const declared = extension.clientSurfaces;
    const load = declared === undefined ? undefined : deps.loaders[declared.module];
    if (declared === undefined || load === undefined) return;
    const entry: Running = { version: extension.version, module: declared.module, undo: undefined };
    running.set(extension.id, entry);
    const run = async (): Promise<void> => {
      const module = await load();
      const held =
        declared.terminals.length > 0 ? await shared.acquire(declared, deps.context) : undefined;
      // Turned off or replaced while the module was loading.
      if (closed || running.get(extension.id) !== entry) {
        held?.dispose();
        return;
      }
      const surfaces = createPages(deps.context, extension.id, declared);
      try {
        const undo = module.activate({
          package: { id: extension.id, version: extension.version },
          context: deps.context,
          control: deps.control,
          home: deps.home,
          pages: surfaces.pages,
          terminals: held?.terminals,
        });
        entry.undo = () => {
          undo();
          surfaces.dispose();
          held?.dispose();
        };
      } catch {
        // A module that breaks adds nothing; what it had registered is dropped.
        surfaces.dispose();
        held?.dispose();
        running.delete(extension.id);
      }
    };
    const pending = run().catch(
      () => running.get(extension.id) === entry && running.delete(extension.id),
    );
    starting.add(pending);
    void pending.finally(() => starting.delete(pending));
  };
  return {
    sync(installed) {
      const wanted = new Map(
        installed
          .filter((extension) => extension.enabled && extension.failed !== true)
          .map((extension) => [extension.id, extension]),
      );
      for (const [id, entry] of running) {
        const next = wanted.get(id);
        if (
          next === undefined ||
          next.version !== entry.version ||
          next.clientSurfaces?.module !== entry.module
        )
          stop(id);
      }
      for (const [id, extension] of wanted) if (!running.has(id)) start(extension);
    },
    idle: async () => void (await Promise.all(starting)),
    dispose() {
      closed = true;
      for (const id of running.keys()) stop(id);
      shared.dispose();
    },
  };
}
