/** What a runtime offers to host the MCP servers an editor attached to one ACP session. */
export interface AcpMcpHost {
  /** Connect the servers for this session only (never saved); failures come back by name. */
  attachAcpServers?(
    sessionId: string,
    servers: readonly unknown[],
    stdioApproved: readonly string[],
  ): Promise<{
    readonly connected: readonly string[];
    readonly failed: readonly { readonly name: string; readonly error: string }[];
  }>;
  detachAcpServers?(sessionId: string): Promise<void>;
}
