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
  /** Stop a connection unused this many minutes; it restarts on the next run. 0 never stops one. */
  readonly idleStopMinutes: number;
  /** Act on a current-era server's list-changed and resource-updated notifications. */
  readonly notifications: boolean;
  /** Notifications arriving within this many ms of each other are acted on once. */
  readonly notificationDebounceMs: number;
  /** Let windows and clients of one runtime process share a connection to an identical server. */
  readonly shared: boolean;
  /** A server with more tools than this is folded into one tool for the model. 0 never folds. */
  readonly namespaceThreshold: number;
}

export const DEFAULT_MCP_CLIENT_POLICY: McpClientPolicy = Object.freeze({
  injectInstructions: false,
  roots: "ask",
  readProjectFile: "off",
  elicitation: true,
  elicitationSeconds: 120,
  idleStopMinutes: 5,
  notifications: true,
  notificationDebounceMs: 500,
  shared: true,
  namespaceThreshold: 0,
});

const KEYS = [
  "injectInstructions",
  "roots",
  "readProjectFile",
  "elicitation",
  "elicitationSeconds",
  "idleStopMinutes",
  "notifications",
  "notificationDebounceMs",
  "shared",
  "namespaceThreshold",
] as const;

const access = (value: unknown): value is McpAccess =>
  value === "off" || value === "ask" || value === "on";

const whole = (n: unknown, max: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max;

/** Checks an untrusted policy; `undefined` when a key is missing, unknown or out of bounds. */
export function parseMcpClientPolicy(value: unknown): McpClientPolicy | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const {
    injectInstructions,
    roots,
    readProjectFile,
    elicitation,
    elicitationSeconds,
    idleStopMinutes,
    notifications,
    notificationDebounceMs,
    shared,
    namespaceThreshold,
  } = record;
  if (
    Object.keys(record).length !== KEYS.length ||
    !KEYS.every((key) => key in record) ||
    typeof injectInstructions !== "boolean" ||
    !access(roots) ||
    !access(readProjectFile) ||
    typeof elicitation !== "boolean" ||
    !whole(elicitationSeconds, 600) ||
    elicitationSeconds < 10 ||
    !whole(idleStopMinutes, 1440) ||
    typeof notifications !== "boolean" ||
    !whole(notificationDebounceMs, 10_000) ||
    typeof shared !== "boolean" ||
    !whole(namespaceThreshold, 500)
  )
    return undefined;
  return {
    injectInstructions,
    roots,
    readProjectFile,
    elicitation,
    elicitationSeconds,
    idleStopMinutes,
    notifications,
    notificationDebounceMs,
    shared,
    namespaceThreshold,
  };
}
