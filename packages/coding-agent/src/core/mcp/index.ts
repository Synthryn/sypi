/** MCP server mode: expose sypi's built-in coding tools over the stdio transport. */

export { startMcpServer, MCP_TOOL_NAMES, type McpServerOptions } from "./mcp-server.ts";
export {
  typeboxSchemaToMcpInputSchema,
  type McpToolInputSchema,
} from "./typebox-to-json-schema.ts";
