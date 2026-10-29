export type McpPromptMappingsState = "loading" | "failed" | "ready";

/** Unknown mappings must not turn a possible prompt invocation into model input. */
export function mcpPromptCommandHold(
  text: string,
  state: McpPromptMappingsState,
): string | undefined {
  if (state === "ready" || !/^\/\S+/u.test(text.trim())) return undefined;
  return state === "loading" ? "MCP prompt mappings loading" : "MCP prompt mappings unavailable";
}
