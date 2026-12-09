import type { Connection } from "./connection-types.ts";
import type { McpConnectionRuntime } from "./connection-runtime.ts";

/**
 * Connections that several runtimes of one process use together, found by the digest of their
 * workspace, profile, server, transport and credential revision: only an identical configuration
 * ever joins one. A holder is a runtime that has the connection in its own map.
 */
export class SharedMcpConnections {
  readonly #entries = new Map<
    string,
    { readonly connection: Connection; readonly holders: Set<McpConnectionRuntime> }
  >();

  /** A replaced connection with the same identity must not touch its successor's holders. */
  #of(connection: Connection) {
    const entry = this.#entries.get(connection.identity);
    return entry?.connection === connection ? entry : undefined;
  }

  /** The live connection for the identity; a failed or stopped one is never joined. */
  find(identity: string): Connection | undefined {
    const connection = this.#entries.get(identity)?.connection;
    return connection &&
      !connection.controller.signal.aborted &&
      (connection.status === "connecting" || connection.status === "connected")
      ? connection
      : undefined;
  }

  add(connection: Connection, holder: McpConnectionRuntime): void {
    connection.shared = this;
    this.#entries.set(connection.identity, { connection, holders: new Set([holder]) });
  }

  hold(connection: Connection, holder: McpConnectionRuntime): void {
    this.#entries.get(connection.identity)?.holders.add(holder);
  }

  /** Returns how many holders remain. */
  release(connection: Connection, holder: McpConnectionRuntime): number {
    const holders = this.#of(connection)?.holders;
    holders?.delete(holder);
    return holders?.size ?? 0;
  }

  holders(connection: Connection): readonly McpConnectionRuntime[] {
    return [...(this.#of(connection)?.holders ?? [])];
  }

  drop(connection: Connection): void {
    if (this.#entries.get(connection.identity)?.connection === connection)
      this.#entries.delete(connection.identity);
  }
}

/** The registry production runtimes use when `mcp.shared` is on. */
export const sharedMcpConnections = new SharedMcpConnections();
