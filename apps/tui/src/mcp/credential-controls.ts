import type { McpServerSetting } from "../../../../packages/runtime/src/mcp/settings.ts";

export function supportsBearerToken(transport: McpServerSetting["transport"] | undefined): boolean {
  return transport?.kind === "remote" && new URL(transport.url).protocol === "https:";
}

export function credentialAction(
  transport: McpServerSetting["transport"] | undefined,
  hasInput: boolean,
  remove: boolean,
): "set" | "clear" | "none" {
  if (!supportsBearerToken(transport)) return "none";
  return remove ? "clear" : hasInput ? "set" : "none";
}

// Only fixed RPC diagnostics may reach the screen; arbitrary errors can contain secrets.
export function mcpConnectionFailure(error: unknown): string {
  if (error instanceof Error && "code" in error && error.code === -32010) {
    switch (error.message) {
      case "MCP HTTP authentication failed (401)":
        return "Authentication failed (401) · check the bearer token";
      case "MCP HTTP authentication failed (403)":
        return "Authentication failed (403) · check server access and the bearer token";
      case "MCP HTTPS TLS verification failed":
        return "TLS verification failed · check the server certificate; verification cannot be bypassed";
    }
  }
  return "Connection unavailable · Refresh to reconcile; no automatic retry";
}

export function mcpCredentialFailure(error: unknown): string {
  if (
    error instanceof Error &&
    "code" in error &&
    error.code === -32004 &&
    error.message === "MCP server origin changed; refresh before setting a token"
  )
    return "Server origin changed · token not saved; Refresh and review the destination";
  return "Credential change outcome unknown · Refresh to reconcile";
}
