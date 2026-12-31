import type { GrantsConfig } from "../../config/domains/grants.ts";
import type { GrantRecord } from "../../runtime/grants.ts";
import { position } from "../../runtime/approval-patterns.ts";
import { fill } from "../../text/template.ts";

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
      const line = fill(labels.commandLine, {
        executable: selector.executable,
        cwd: selector.cwd.path,
        mode: modes[selector.mode] ?? labels.modeProgram,
      });
      if (selector.mode === "program-in-folder") return line;
      // Always there, however the line is worded: they are what is allowed.
      return `${line}: ${selector.argv.map(position).join(" ") || "<none>"}`;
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

const day = (time: string): string => time.slice(0, 10);

/** The days a grant was given and, when it has an end, stops applying. */
export const describeDates = (grant: GrantRecord, labels: GrantsConfig): readonly string[] => [
  fill(labels.savedLine, { date: day(grant.createdAt) }),
  ...(grant.expiresAt === undefined
    ? []
    : [fill(labels.untilLine, { date: day(grant.expiresAt) })]),
];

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

/** A grant's short human name for button text: the path, program, plugin capability or tool it covers. */
export function describeName(selector: Selector): string {
  switch (selector.family) {
    case "file":
      return selector.resource.path;
    case "command":
      return selector.executable.split(/[\\/]/u).at(-1) ?? selector.executable;
    case "plugin":
      return selector.capability;
    case "mcp":
      return selector.tool;
    case "mcp-context":
      return selector.target;
  }
}
