import type { PluginOpenFile } from "./control.ts";

/** Fans a package's "show this file" notice out to listeners, for the session the screen is on only. */
export function openFileFeed(activeSession: () => string | undefined) {
  const listeners = new Set<(request: PluginOpenFile) => void>();
  return {
    /** The params of `runtime.plugin.workspace.open`. */
    receive(params: Record<string, unknown> | undefined): void {
      const { sessionId, path, line } = params ?? {};
      if (sessionId !== activeSession() || typeof path !== "string") return;
      for (const listener of listeners)
        listener(typeof line === "number" ? { path, line } : { path });
    },
    subscribe(listener: (request: PluginOpenFile) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
