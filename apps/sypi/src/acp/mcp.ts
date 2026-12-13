import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import { picked } from "./permission.ts";

/** `acp.mcpPassthrough`: which of an editor's `mcpServers` a session connects. */
export type McpPassthrough = "off" | "remote" | "all";

/** What `initialize` says of the MCP transports a session accepts. */
export const mcpCapabilities = (mode: McpPassthrough): { http: boolean; sse: boolean } => ({
  http: mode !== "off",
  sse: mode !== "off",
});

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
 * The editor's MCP servers for its ACP sessions. Off, they are ignored. Remote connects `http` and
 * `sse` servers; all also starts `stdio` commands, but only after the editor's person has seen the
 * exact command and arguments and allowed that launch for this session. The servers belong to the
 * session: they are dropped on `detach`, and a refusal or a failed connection is a notice, never a
 * failed `session/new`.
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

  const afterReply = new WeakMap<object, () => void>(); // request params -> its queued attach

  const allowLaunch = async (sessionId: string, entry: unknown): Promise<boolean> => {
    const { command, args } = isRecord(entry) ? entry : { command: undefined, args: undefined };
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
              text: `The editor asked SyPi to start this command for this session:\n${shown}`,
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
    /**
     * Connect `params.mcpServers` for the session, replacing what an earlier call attached. A
     * detach, or a newer attach, that comes while this one waits makes it stop and undo its work.
     */
    async attach(sessionId: string, params: Record<string, unknown>): Promise<void> {
      if (mode === "off") return;
      const listed = params["mcpServers"];
      const entries = Array.isArray(listed) ? listed : [];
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
     * Queue `attach` for when the reply to this `session/new` or `session/load` request (`params`)
     * has been written, so a held approval or a slow server never holds the session up; what
     * happens arrives as notices. `replied` runs it.
     */
    attachAfterReply(sessionId: string, params: Record<string, unknown>): void {
      afterReply.set(params, () => {
        // Sent in the reply's own tick, so the runtime judges it before any later request's switch.
        this.attach(sessionId, params).catch((error: unknown) =>
          io.notice(
            sessionId,
            `MCP servers from the editor were not connected: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      });
    },
    /** The reply to the request with `params` went out: send the attach it queued, if any. */
    replied(params: unknown): void {
      if (typeof params !== "object" || params === null) return;
      const run = afterReply.get(params);
      afterReply.delete(params);
      run?.();
    },
    /** Disconnect the session's servers and forget what it approved. */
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
