import type { SelectedMcpTool } from "../agent/file-turn-core.ts";
import type { McpServerSetting } from "./settings.ts";

const discoveryCatalogues = new WeakSet<object>();
export const isMcpDiscoveryCatalogue = (catalogue: object): boolean =>
  discoveryCatalogues.has(catalogue);

const onDemandCatalogues = new WeakSet<object>();
export const isOnDemandMcpCatalogue = (catalogue: object): boolean =>
  onDemandCatalogues.has(catalogue);

/** Selection-local publication never changes a server's identity or invocation authority. */
export function configureMcpDiscovery(
  groups: readonly {
    readonly tools: readonly SelectedMcpTool[];
    readonly setting: McpServerSetting;
    readonly current: () => boolean;
  }[],
): readonly SelectedMcpTool[] {
  const pending: { tool: SelectedMcpTool; current: () => boolean; publish: () => void }[] = [];
  const selectedTools = groups.flatMap(({ tools, setting, current }) => {
    if (!setting.enabled) return [];
    const discovery = setting.discovery;
    if (!discovery || discovery.strategy === "all") return tools;
    if (discovery.strategy === "pinned")
      return tools.filter((tool) => discovery.tools.includes(tool.entry.provenance.name));
    return tools.map((tool) => {
      let published = false;
      pending.push({
        tool,
        current: () => current() && tool.catalogue.entries?.includes(tool.entry) === true,
        publish: () => {
          published = true;
        },
      });
      const catalogue: SelectedMcpTool["catalogue"] = {
        get entries() {
          return published && current() ? tool.catalogue.entries : [];
        },
        invokeTool: (input) =>
          published && current()
            ? tool.catalogue.invokeTool(input)
            : Promise.resolve({ status: "denied" as const }),
      };
      onDemandCatalogues.add(catalogue);
      return { ...tool, catalogue };
    });
  });
  const first = pending[0];
  if (!first) return selectedTools;
  const entry: SelectedMcpTool["entry"] = {
    provenance: { ...first.tool.entry.provenance, name: "search_mcp_tools" },
    descriptor: {
      name: "search_mcp_tools",
      description:
        "Find and describe one MCP tool by name or description. Its alias becomes callable on the following request. Query: 1–256 characters. No remote call is made.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", minLength: 1, maxLength: 256 } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  };
  const catalogue: SelectedMcpTool["catalogue"] = {
    get entries() {
      return pending.some((item) => item.current()) ? [entry] : [];
    },
    async invokeTool(input) {
      const query = input.arguments["query"];
      if (
        input.entry !== entry ||
        !pending.some((item) => item.current()) ||
        input.signal?.aborted ||
        !input.authorizeInvocation?.() ||
        Object.keys(input.arguments).length !== 1 ||
        typeof query !== "string" ||
        !query.trim() ||
        query.length > 256 ||
        query.includes("\0")
      )
        return { status: "denied" };
      const normalized = query.toLowerCase();
      const found =
        pending.find(
          ({ tool, current }) =>
            current() && tool.entry.provenance.name.toLowerCase() === normalized,
        ) ??
        pending.find(({ tool, current }) => {
          const description = tool.entry.descriptor["description"];
          return (
            current() &&
            `${tool.entry.provenance.name} ${typeof description === "string" ? description : ""}`
              .toLowerCase()
              .includes(normalized)
          );
        });
      if (!found) return { status: "completed", value: { found: false } };
      const value = { alias: found.tool.alias, descriptor: found.tool.entry.descriptor };
      if (Buffer.byteLength(JSON.stringify(value)) > 16_384)
        return {
          status: "completed",
          value: { found: false, reason: "description exceeds discovery bound" },
        };
      found.publish();
      return { status: "completed", value };
    },
  };
  discoveryCatalogues.add(catalogue);
  return [
    ...selectedTools,
    {
      alias: "search_mcp_tools",
      entry,
      catalogue,
      execution: first.tool.execution,
      authorizeInvocation: () => pending.some((item) => item.current()),
    },
  ];
}
