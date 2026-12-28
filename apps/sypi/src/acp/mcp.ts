import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import { picked } from "./permission.ts";

export type McpPassthrough = "off" | "remote" | "all";

export const mcpCapabilities = (mode: McpPassthrough): { http: boolean; sse: boolean } => ({
  http: mode !== "off",
  sse: mode !== "off",
});

/** How long a prompt waits for the editor's servers before it starts without them. */
export const CONNECT_WAIT_MS = 10_000;

const OPTIONS = [
  { optionId: "once", name: "Start it", kind: "allow_once" },
  { optionId: "deny", name: "Do not start it", kind: "reject_once" },
];
const named = (entry: unknown): string =>
  isRecord(entry) && typeof entry["name"] === "string" ? entry["name"] : "(unnamed)";
const launchKey = (entry: unknown) => JSON.stringify([entry]);
const isStdio = (entry: unknown): boolean =>
  isRecord(entry) && (entry["type"] === undefined || entry["type"] === "stdio");

/**
 * The editor's MCP servers, scoped to its ACP session. A stdio command starts only after the user
 * has seen and allowed it; a refusal or failure is a notice, never a failed `session/new`.
 */
export function acpMcp(
  session: RuntimeSession,
  mode: McpPassthrough,
  peer: { request(method: string, params: unknown): Promise<unknown> },
  update: (sessionId: string, body: Record<string, unknown>) => void,
) {
  const io = {
    ask: (params: Record<string, unknown>) => peer.request("session/request_permission", params),
    notice: (sessionId: string, body: string) =>
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `[sypi] ${body}\n` },
      }),
  };
  const attached = new Set<string>();
  const latest = new Map<string, object>(); // session id -> its newest attach; a detach clears it
  const approved = new Map<string, Set<string>>(); // session id -> stdio servers allowed, by launch

  const connecting = new Map<string, Promise<void>>(); // session id -> its unfinished attach
  const afterReply = new WeakMap<object, () => void>(); // request params -> its queued attach

  const allowLaunch = async (sessionId: string, entry: unknown): Promise<boolean> => {
    const { command, args, env } = isRecord(entry)
      ? entry
      : { command: undefined, args: undefined, env: undefined };
    // Names only: the values are often secrets.
    const variables = Array.isArray(env) ? env.map(named).join(", ") : "";
    const argv = Array.isArray(args) ? args.map(String) : [];
    const shown = [String(command), ...argv].map((part) => JSON.stringify(part)).join(" ");
    const request = {
      sessionId,
      toolCall: {
        toolCallId: `mcp-launch-${named(entry)}`,
        title: `Start MCP server "${named(entry)}"`,
        kind: "execute",
        status: "pending",
        rawInput: { command, args: argv },
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text:
                `The editor asked SyPi to start this command for this session:\n${shown}` +
                (variables === "" ? "" : `\nWith environment variables: ${variables}`),
            },
          },
        ],
      },
      options: OPTIONS,
    };
    try {
      return picked(await io.ask(request), OPTIONS) !== undefined;
    } catch (error) {
      // Nothing starts without an answer.
      io.notice(
        sessionId,
        `MCP server "${named(entry)}" was not started: the approval request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  };

  return {
    /** A detach or a newer attach while this one waits makes it stop and undo its work. */
    async attach(sessionId: string, params: Record<string, unknown>): Promise<void> {
      const listed = params["mcpServers"];
      const entries = Array.isArray(listed) ? listed : [];
      if (mode === "off") {
        if (entries.length > 0)
          io.notice(
            sessionId,
            'MCP servers from the editor were not connected: acp.mcpPassthrough is "off"; set it to "remote" or "all"',
          );
        return;
      }
      const source = session.mcp;
      if (entries.length === 0 && !attached.has(sessionId)) return;
      if (source.attachAcpServers === undefined) {
        io.notice(
          sessionId,
          "MCP servers from the editor were not connected: this runtime cannot host them",
        );
        return;
      }
      const mine = {};
      latest.set(sessionId, mine);
      const send: unknown[] = [];
      const stdioApproved: string[] = [];
      const said = approved.get(sessionId) ?? new Set<string>();
      approved.set(sessionId, said);
      for (const entry of entries) {
        if (!isStdio(entry)) {
          send.push(entry);
        } else if (mode !== "all") {
          io.notice(
            sessionId,
            `MCP server "${named(entry)}" was not started: it is a stdio command and acp.mcpPassthrough is "remote"`,
          );
        } else if (said.has(launchKey(entry)) || (await allowLaunch(sessionId, entry))) {
          if (latest.get(sessionId) !== mine) return;
          said.add(launchKey(entry));
          send.push(entry);
          stdioApproved.push(named(entry));
        } else {
          io.notice(
            sessionId,
            `MCP server "${named(entry)}" was not started: you refused its command`,
          );
        }
      }
      if (latest.get(sessionId) !== mine) return;
      try {
        const result = await source.attachAcpServers(sessionId, send, stdioApproved);
        if (latest.get(sessionId) === undefined) {
          await source.detachAcpServers?.(sessionId); // the session closed while this connected
          return;
        }
        if (latest.get(sessionId) !== mine) return;
        attached.add(sessionId);
        for (const failure of result.failed)
          io.notice(sessionId, `MCP server "${failure.name}" was not connected: ${failure.error}`);
      } catch (error) {
        io.notice(
          sessionId,
          `MCP servers from the editor were not connected: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    /**
     * Attaches once the reply to `params` is written (see `replied`), so a held approval or a slow
     * server never holds the session up.
     */
    attachAfterReply(sessionId: string, params: Record<string, unknown>): void {
      afterReply.set(params, () => {
        // Sent in the reply's own tick, so the runtime judges it before any later request's switch.
        const attaching = this.attach(sessionId, params)
          .catch((error: unknown) =>
            io.notice(
              sessionId,
              `MCP servers from the editor were not connected: ${error instanceof Error ? error.message : String(error)}`,
            ),
          )
          .finally(() => {
            if (connecting.get(sessionId) === attaching) connecting.delete(sessionId);
          });
        connecting.set(sessionId, attaching);
      });
    },
    /**
     * Waits for the session's servers, so its first turn has their tools. A launch question nobody
     * answers or a server that hangs holds the turn for `CONNECT_WAIT_MS` at most; `signal` ends
     * the wait early.
     */
    async connected(sessionId: string, signal: AbortSignal): Promise<void> {
      const attaching = connecting.get(sessionId);
      if (attaching === undefined || signal.aborted) return;
      let stop!: () => void;
      const stopped = new Promise<void>((resolve) => (stop = resolve));
      const timer = setTimeout(stop, CONNECT_WAIT_MS);
      signal.addEventListener("abort", stop, { once: true });
      await Promise.race([attaching, stopped]);
      clearTimeout(timer);
    },
    replied(params: unknown): void {
      if (typeof params !== "object" || params === null) return;
      const run = afterReply.get(params);
      afterReply.delete(params);
      run?.();
    },
    async detach(sessionId: string): Promise<void> {
      approved.delete(sessionId);
      latest.delete(sessionId);
      if (!attached.delete(sessionId)) return;
      try {
        await session.mcp.detachAcpServers?.(sessionId);
      } catch (error) {
        io.notice(
          sessionId,
          `MCP servers from the editor were not disconnected: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    async detachAll(): Promise<void> {
      await Promise.all([...attached].map((id) => this.detach(id)));
    },
  };
}
