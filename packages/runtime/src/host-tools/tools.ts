import type { AdmittedSubmission, SelectedMcpTool } from "../agent/file-turn-core.ts";
import { catalogueEntry } from "../mcp/catalogue-validation.ts";
import type { CurrentMcpToolInvocation } from "../mcp/invocation.ts";
import type { CurrentMcpCatalogueEntry } from "../mcp/tool-catalogue.ts";
import {
  HOST_TOOLS_SERVER,
  hostToolsIdentity,
  type HostToolDeclaration,
} from "../../../protocol/src/host-tools-contract.ts";
import type { HostToolRegistry } from "./registry.ts";

/**
 * The tools `connectionId` offers, as model tools bound to that connection. The list is read
 * once, here: later `set` calls change what the next run sees, never what this one was admitted with.
 */
export function selectHostTools(
  registry: HostToolRegistry,
  connectionId: string,
  execution: AdmittedSubmission["execution"],
): readonly SelectedMcpTool[] {
  return registry
    .declared(connectionId)
    .map((tool) => hostTool(registry, connectionId, execution, tool));
}

function hostTool(
  registry: HostToolRegistry,
  connectionId: string,
  execution: AdmittedSubmission["execution"],
  tool: HostToolDeclaration,
): SelectedMcpTool {
  const entry = catalogueEntry(
    { name: tool.name, description: tool.description, inputSchema: tool.parameters },
    {
      source: HOST_TOOLS_SERVER,
      context: connectionId,
      account: null,
      version: "1",
      generation: 0,
      serverIdentity: hostToolsIdentity(connectionId),
    },
    { family: "tools", name: tool.name },
  ) as CurrentMcpCatalogueEntry<"tools">;
  return {
    alias: tool.name,
    entry,
    execution,
    // A closed connection settles the call as an error the model reads (see invokeTool), so the
    // run's own authorization stays true and the result is still projected.
    authorizeInvocation: () => true,
    catalogue: {
      entries: [entry],
      async invokeTool(input: CurrentMcpToolInvocation) {
        if (input.authorizeInvocation?.() === false || input.toolCallId === undefined)
          return { status: "denied" };
        const outcome = await registry.invoke(
          connectionId,
          tool.name,
          input.arguments,
          input.toolCallId,
          input.signal,
        );
        if (outcome === "cancelled") return { status: "denied" };
        return {
          status: "completed",
          value: {
            content: [...outcome.content],
            ...(outcome.isError === undefined ? {} : { isError: outcome.isError }),
          },
        };
      },
    },
  };
}
