import type { Connection, McpConnectionRuntimeOptions } from "./connection-types.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import type { McpServerSetting } from "./settings.ts";
import { openMcpStdioTransport, requireCleanup } from "./stdio-transport.ts";

/** Start one connection's server process and track its command and cleanup on the connection. */
export async function launchStdioServer(
  launch: McpConnectionRuntimeOptions["launch"],
  connection: Connection,
  definition: McpServerSetting,
  isCurrent: () => boolean,
  signal: AbortSignal,
  retry?: true,
): Promise<CurrentMcpTransport> {
  const transport = openMcpStdioTransport({
    launch: async (onStdout, launchSignal) => {
      const abort = () => transport.close();
      signal.addEventListener("abort", abort, { once: true });
      try {
        if (signal.aborted) throw new Error("MCP connection cancelled");
        const owned = await launch({
          profileId: connection.profileId,
          start: connection,
          ...(retry ? { retry } : {}),
          server: definition as Parameters<McpConnectionRuntimeOptions["launch"]>[0]["server"],
          signal: launchSignal,
          isCurrent,
          onStdout,
        });
        connection.commandOutcome = "running";
        if (owned.env) connection.env = owned.env;
        connection.cleanup = Promise.all([
          owned.session.completed.then(requireCleanup),
          owned.settled.then((outcome) => {
            connection.commandOutcome = outcome;
            return undefined;
          }),
        ])
          .then(() => undefined)
          .finally(() => signal.removeEventListener("abort", abort));
        void connection.cleanup.catch(() => {});
        return owned.session;
      } catch (error) {
        signal.removeEventListener("abort", abort);
        throw error;
      }
    },
  });
  // Command approval may wait for a person; protocol timeouts start after it.
  await transport.ready;
  return transport;
}
