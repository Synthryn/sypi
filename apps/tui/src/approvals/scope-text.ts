import type {
  GrantSelector,
  PathSelector,
} from "../../../../packages/runtime/src/permissions/grants.ts";

function place(path: PathSelector): string {
  return path.kind === "exact" ? path.path : `paths matching ${path.path}`;
}

/** Plain-language reading of a grant selector; the exact selector stays available separately. */
export function describeScope(selector: GrantSelector): string {
  switch (selector.family) {
    case "file":
      return `${selector.operations.join(" and ")} ${place(selector.resource)}`;
    case "command":
      if (selector.mode === "exact")
        return `run ${[selector.executable, ...selector.argv].join(" ")} in ${place(selector.cwd)}`;
      if (selector.mode === "positions")
        return `run ${selector.executable} with ${selector.argv.length} checked arguments in ${place(selector.cwd)}`;
      return `run ${selector.executable} with any arguments in ${place(selector.cwd)}`;
    case "plugin":
      return `${selector.packageId} ${selector.capability} to ${selector.destinationId}`;
    case "mcp":
      return `call ${selector.tool} on ${selector.serverIdentity}`;
    case "mcp-context":
      return `${selector.operation === "resource.read" ? "read" : "get prompt"} ${selector.target} on ${selector.serverIdentity}`;
  }
}
