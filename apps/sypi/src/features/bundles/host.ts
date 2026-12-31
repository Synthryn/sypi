import {
  createBundleHost,
  type BundleHost,
  type BundleMcpSink,
} from "../../../../../packages/runtime/src/plugins/bundle-host.ts";
import {
  commandDeny,
  sandboxGitOverSsh,
  sandboxHiddenFolders,
  sandboxMode,
  sandboxNetwork,
} from "../../config/domains/command-safety.ts";
import { deniedPaths } from "../../config/domains/denied-paths.ts";
import {
  pluginBundleConsent,
  pluginBundleDirectories,
} from "../../config/domains/plugin-bundles.ts";
import { commaList } from "../../config/registry.ts";
import type { Settings } from "../../config/settings.ts";
import type { McpSource } from "../../runtime/mcp.ts";

/** Bundle MCP servers go to the runtime's own MCP settings, so they connect, show and remove like any other. */
function mcpSink(source: McpSource): BundleMcpSink {
  return {
    async list() {
      const listing = await source.list();
      return listing.ok ? listing.servers.map((server) => server.id) : [];
    },
    async save(server) {
      const result = await source.save({
        id: server.id,
        name: server.name,
        enabled: true,
        scope: "global",
        transport:
          server.kind === "remote"
            ? { kind: "remote", url: server.url }
            : {
                kind: "stdio",
                command: server.command,
                argv: server.argv,
                env: Object.keys(server.env),
              },
        ...(server.kind === "stdio" && Object.keys(server.env).length > 0
          ? { envValues: server.env }
          : {}),
      });
      return result.ok ? { ok: true } : { ok: false, reason: result.reason };
    },
    remove: (id) => source.remove(id),
  };
}

/** The one bundle host of a run: folders and consent live in settings, MCP servers in the MCP settings. */
export function createAppBundleHost(
  settings: Settings,
  mcp: McpSource,
  stateDirectory?: string,
  /** The runtime is someone else's (`--connect`): the servers saved there are its owner's alone. */
  guest = false,
): BundleHost {
  // Hooks run in this process, so it needs the sandbox the runtime has: network, hidden folders, deny list.
  // Read now, applied when hooks run, which is what loads the sandbox.
  const mode = settings.get(sandboxMode);
  const network = settings.get(sandboxNetwork);
  const rules = {
    deny: commaList(settings.get(commandDeny)),
    gitOverSsh: settings.get(sandboxGitOverSsh),
    hiddenFolders: commaList(settings.get(sandboxHiddenFolders)),
  };
  const denied = commaList(settings.get(deniedPaths));
  const applySandbox = async (): Promise<void> => {
    const { setSandbox, setSandboxStateDirectory } =
      await import("../../../../../packages/runtime/src/commands/sandbox.ts");
    setSandbox(mode, undefined, network, rules);
    setSandboxStateDirectory(stateDirectory);
  };
  // At each run, as an entry can be relative to the workspace.
  const denyPaths = async (workspace: string): Promise<void> => {
    const { setDeniedPaths } =
      await import("../../../../../packages/runtime/src/tools/denied-paths.ts");
    setDeniedPaths(denied, workspace);
  };
  let sandboxed: Promise<void> | undefined;
  const host = createBundleHost({
    directories: () => settings.get(pluginBundleDirectories),
    ...(guest ? {} : { mcp: mcpSink(mcp) }),
    consent: {
      read: () => settings.get(pluginBundleConsent),
      write: (next) => {
        // A profile's own record is changed where it lives; a live-only (read-only file) run keeps it for this run.
        const layer = settings.effective(pluginBundleConsent).source.layer;
        const saved = settings.set(
          pluginBundleConsent,
          next,
          layer === "default" ? "global" : layer,
        );
        if (!saved.ok) settings.set(pluginBundleConsent, next, "live");
      },
    },
  });
  return {
    ...host,
    async run(event, payload, where) {
      await (sandboxed ??= applySandbox());
      await denyPaths(where.workspace);
      return host.run(event, payload, where);
    },
  };
}
