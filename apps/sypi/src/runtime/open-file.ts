import type { PluginOpenFile } from "./control.ts";
import type { PluginPermissionAnswer } from "./plugin-outcomes.ts";

/**
 * Fans a package's "show this file" (`runtime.plugin.workspace.open`) and "open this address"
 * (`runtime.plugin.url.open`) and "continue in a new session" (`runtime.plugin.session.handoff`) notices out to listeners, for the session the screen is on only.
 */
export function pluginOpenFeed(activeSession: () => string | undefined) {
  const files = new Set<(request: PluginOpenFile) => void>();
  const urls = new Set<(url: string) => void>();
  const handoffs = new Set<(note: string) => void>();
  const permissions = new Set<(answer: PluginPermissionAnswer) => void>();
  return {
    /** A notification of the runtime; anything but the two open notices is ignored. */
    receive(method: string, params: Record<string, unknown> | undefined): void {
      const { sessionId, path, line, url, note, name, folder, choice } = params ?? {};
      if (sessionId !== activeSession()) return;
      if (method === "runtime.plugin.workspace.open" && typeof path === "string")
        for (const listener of files)
          listener(typeof line === "number" ? { path, line } : { path });
      else if (method === "runtime.plugin.url.open" && typeof url === "string")
        for (const listener of urls) listener(url);
      else if (method === "runtime.plugin.session.handoff" && typeof note === "string")
        for (const listener of handoffs) listener(note);
      else if (
        method === "runtime.plugin.permission.answered" &&
        typeof name === "string" &&
        typeof folder === "string" &&
        (choice === "allow" || choice === "deny")
      )
        for (const listener of permissions) listener({ name, folder, choice });
    },
    /** The listeners' side of the control: each returns its unsubscribe. */
    control: {
      onPluginOpenFile(listener: (request: PluginOpenFile) => void): () => void {
        files.add(listener);
        return () => void files.delete(listener);
      },
      onPluginHandoff(listener: (note: string) => void): () => void {
        handoffs.add(listener);
        return () => void handoffs.delete(listener);
      },
      onPluginPermission(listener: (answer: PluginPermissionAnswer) => void): () => void {
        permissions.add(listener);
        return () => void permissions.delete(listener);
      },
      onPluginOpenUrl(listener: (url: string) => void): () => void {
        urls.add(listener);
        return () => void urls.delete(listener);
      },
    },
  };
}
