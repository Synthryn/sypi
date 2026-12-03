export type McpAccess = "off" | "ask" | "on";

/** The user's choices for what an MCP server may reach in the client. */
export interface McpClientPolicy {
  /** Add each connected server's usage notes to the model's instructions. */
  readonly injectInstructions: boolean;
  /** Tell servers which workspace folders exist: never, after asking the user, or always. */
  readonly roots: McpAccess;
  /** List the servers a workspace `.mcp.json` names: never, with approval, or without. */
  readonly readProjectFile: McpAccess;
  /** Let a server ask the user for form input. */
  readonly elicitation: boolean;
  /** How long one question waits for an answer. */
  readonly elicitationSeconds: number;
}

export const DEFAULT_MCP_CLIENT_POLICY: McpClientPolicy = Object.freeze({
  injectInstructions: false,
  roots: "ask",
  readProjectFile: "off",
  elicitation: true,
  elicitationSeconds: 120,
});

const KEYS = [
  "injectInstructions",
  "roots",
  "readProjectFile",
  "elicitation",
  "elicitationSeconds",
] as const;

const access = (value: unknown): value is McpAccess =>
  value === "off" || value === "ask" || value === "on";

/** Checks an untrusted policy; `undefined` when a key is missing, unknown or out of bounds. */
export function parseMcpClientPolicy(value: unknown): McpClientPolicy | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const { injectInstructions, roots, readProjectFile, elicitation, elicitationSeconds } = record;
  if (
    Object.keys(record).length !== KEYS.length ||
    !KEYS.every((key) => key in record) ||
    typeof injectInstructions !== "boolean" ||
    !access(roots) ||
    !access(readProjectFile) ||
    typeof elicitation !== "boolean" ||
    typeof elicitationSeconds !== "number" ||
    !Number.isInteger(elicitationSeconds) ||
    elicitationSeconds < 10 ||
    elicitationSeconds > 600
  )
    return undefined;
  return { injectInstructions, roots, readProjectFile, elicitation, elicitationSeconds };
}
