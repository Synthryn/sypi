/**
 * The extension-facing discovery surface (`@synthryn/sypi-coding-agent/
 * discovery`): the pure scan/dedupe module re-exported, plus the
 * process-lifetime registry an extension feeds at factory time (the
 * sypi-discovery lane) and the read-only effective-trust helper that lane
 * uses to decide how loudly to warn.
 *
 * The registry is deliberately NOT part of the pure discovery module barrel
 * (index.ts): it holds mutable process-global state, while that barrel is
 * documented as pure and read-only. The sypi-discovery extension is the only
 * intended writer; the feeds below (skills loader, sypi-mcp) are the readers.
 * This file IS the subpath an extension sees, so it re-exports the pure
 * barrel for scanning without pulling mutable state into it.
 *
 * SESSION-LOCALITY: the registry is process-global, so it survives across
 * sessions and across test files that share one worker process. Hermetic
 * suites MUST call `clearExternalResources()` in their teardown; a suite that
 * forgets leaks roots/servers into later suites that never set them.
 */
import { ProjectTrustStore } from "../trust-manager.ts";
import { SettingsManager } from "../settings-manager.ts";
import type { McpTransport } from "./types.ts";
export * from "./index.ts";

/** One external MCP server the extension wants sypi-mcp to connect. */
export interface ExternalMcpServer {
  name: string;
  transport: McpTransport;
}

let externalSkillRoots: string[] = [];
let externalMcpServers: ExternalMcpServer[] = [];

function copyTransport(transport: McpTransport): McpTransport {
  return {
    ...transport,
    ...(transport.args === undefined ? {} : { args: [...transport.args] }),
    ...(transport.env === undefined ? {} : { env: { ...transport.env } }),
    ...(transport.headers === undefined ? {} : { headers: { ...transport.headers } }),
  };
}

/** Overwrite the external skill roots (empty clears). */
export function setExternalSkillRoots(roots: string[]): void {
  externalSkillRoots = [...roots];
}

/** Snapshot copy; mutating the result never touches the registry. */
export function getExternalSkillRoots(): string[] {
  return [...externalSkillRoots];
}

/** Overwrite the external MCP servers (empty clears). */
export function setExternalMcpServers(servers: ExternalMcpServer[]): void {
  externalMcpServers = servers.map((server) => ({
    ...server,
    transport: copyTransport(server.transport),
  }));
}

/** Snapshot copy; mutating the result never touches the registry. */
export function getExternalMcpServers(): ExternalMcpServer[] {
  return externalMcpServers.map((server) => ({
    ...server,
    transport: copyTransport(server.transport),
  }));
}

/** Test hook: drop every registered external resource. */
export function clearExternalResources(): void {
  externalSkillRoots = [];
  externalMcpServers = [];
}

export type EffectiveProjectTrust = "trusted" | "untrusted" | "unknown";

/**
 * Read-only effective project trust for a factory-time call: never prompts
 * and never fires the project_trust event (no side effects at all).
 *
 * Resolution mirrors the interactive flow's decision order (trust-manager
 * nearest-ancestor entry, then the global defaultProjectTrust setting) minus
 * the prompt: an explicit store entry decides; otherwise a non-"ask" default
 * resolves deterministically (both "always" and "never" mean the user has a
 * standing decision, so no prompt would fire) and "ask" — the only value that
 * WOULD have prompted — resolves to "unknown". "never" means the user has
 * decided NOT to trust by default, so discovery must be opt-in: it resolves
 * to "untrusted". The extension treats "unknown" as untrusted with a warning,
 * matching the product rule that untrusted dirs are opt-in.
 *
 * `homeDir` is accepted for the extension contract's uniform options shape;
 * the trust store and the global setting both live under `agentDir`, so it is
 * not consulted here.
 */
export function effectiveProjectTrust(options: {
  cwd: string;
  agentDir: string;
  homeDir?: string;
}): EffectiveProjectTrust {
  const entry = new ProjectTrustStore(options.agentDir).getEntry(options.cwd);
  if (entry !== null) {
    return entry.decision ? "trusted" : "untrusted";
  }
  const settingsManager = SettingsManager.create(options.cwd, options.agentDir);
  switch (settingsManager.getDefaultProjectTrust()) {
    case "always":
      return "trusted";
    case "never":
      return "untrusted";
    case "ask":
      return "unknown";
  }
}
