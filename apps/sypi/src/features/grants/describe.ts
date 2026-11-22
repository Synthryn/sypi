import type { GrantsConfig } from "../../config/domains/grants.ts";
import type { GrantRecord } from "../../runtime/grants.ts";
import { fill } from "../session-commands/model.ts";

type Selector = GrantRecord["selector"];

/** One selector in words, from the labels in `labels`; what a person is agreeing to. */
export function describeSelector(selector: Selector, labels: GrantsConfig): string {
  switch (selector.family) {
    case "file":
      return fill(labels.fileLine, {
        operations: selector.operations.join("/"),
        kind: selector.resource.kind,
        path: selector.resource.path,
      });
    case "command": {
      const modes: Record<string, string> = {
        exact: labels.modeExact,
        positions: labels.modePositions,
      };
      return fill(labels.commandLine, {
        executable: selector.executable,
        cwd: selector.cwd.path,
        mode: modes[selector.mode] ?? labels.modeProgram,
      });
    }
    case "plugin":
      return fill(labels.pluginLine, {
        packageId: selector.packageId,
        capability: selector.capability,
      });
    case "mcp":
      return fill(labels.mcpLine, {
        serverIdentity: selector.serverIdentity,
        tool: selector.tool,
      });
    case "mcp-context":
      return fill(labels.mcpContextLine, {
        serverIdentity: selector.serverIdentity,
        operation: selector.operation,
        target: selector.target,
      });
  }
}

export const describeScope = (grant: GrantRecord, labels: GrantsConfig): string =>
  grant.scope.kind === "workspace" ? labels.workspaceScope : labels.allScope;

export function describeSource(grant: GrantRecord, labels: GrantsConfig): string {
  const source = grant.source ?? "manual";
  const names: Record<string, string> = {
    manual: labels.sourceManual,
    starter: labels.sourceStarter,
  };
  return fill(labels.sourceLine, {
    source: names[source] ?? labels.sourceLegacy,
    revision: grant.revision,
  });
}
