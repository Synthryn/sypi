import { createHash } from "node:crypto";
import type { ManagedFileExecution } from "../tools/managed-files/types.ts";
import type { SelectedMcpTool } from "../agent/file-turn-core.ts";
import type { McpCredential } from "./credentials.ts";
import type { McpConnectionRuntime } from "./connection-runtime.ts";
import { isMcpHeaderToken } from "./header-names.ts";
import { parseMcpServerSetting, type McpServerSetting } from "./settings.ts";

/** An MCP server an ACP editor asked for in `session/new` or `session/load`, with its secrets kept out of the setting. */
export interface AcpMcpServer {
  readonly setting: McpServerSetting;
  readonly headers: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, string>>;
}

const record = (value: unknown, what: string): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${what} must be an object`);
  return value as Record<string, unknown>;
};

const text = (value: unknown, what: string): string => {
  if (typeof value !== "string" || value === "") throw new TypeError(`${what} must be text`);
  return value;
};

function pairs(value: unknown, what: string): Record<string, string> {
  if (value === undefined) return {};
  if (!Array.isArray(value)) throw new TypeError(`${what} must be a list of name/value pairs`);
  const found: Record<string, string> = Object.create(null);
  for (const item of value) {
    const pair = record(item, what);
    const name = text(pair["name"], `${what} name`);
    if (name in found) throw new TypeError(`${what} "${name}" is given twice`);
    found[name] = typeof pair["value"] === "string" ? pair["value"] : "";
  }
  return found;
}

/**
 * One ACP `mcpServers` entry as a session server. `http` and `sse` are remote; an entry with no
 * `type` is a stdio server, which is refused unless `allowStdio` (`acp.mcpPassthrough` is `all`).
 * The error names the server.
 */
export function parseAcpMcpServer(raw: unknown, allowStdio: boolean): AcpMcpServer {
  const entry = record(raw, "MCP server");
  const name = text(entry["name"], "MCP server name");
  const label = `MCP server "${name}"`;
  try {
    const type = entry["type"];
    if (type === "http" || type === "sse") {
      const headers = pairs(entry["headers"], "header");
      for (const header of Object.keys(headers))
        if (!isMcpHeaderToken(header)) throw new TypeError(`header "${header}" is not allowed`);
      return {
        setting: parseMcpServerSetting({
          id: name,
          name,
          enabled: true,
          transport: {
            kind: "remote",
            url: text(entry["url"], "url"),
            ...(type === "sse" ? { protocolVersion: "2024-11-05" } : {}),
          },
        }),
        headers,
        env: {},
      };
    }
    if (type !== undefined && type !== "stdio")
      throw new TypeError(`transport ${JSON.stringify(type)} is not supported`);
    if (!allowStdio)
      throw new TypeError(
        "stdio servers are refused; set acp.mcpPassthrough to all to let an editor start a command",
      );
    const env = pairs(entry["env"], "environment variable");
    const args = entry["args"] ?? [];
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string"))
      throw new TypeError("args must be a list of text");
    return {
      setting: parseMcpServerSetting({
        id: name,
        name,
        enabled: true,
        transport: {
          kind: "stdio",
          command: text(entry["command"], "command"),
          argv: args,
          env: Object.keys(env),
        },
      }),
      headers: {},
      env,
    };
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

export type RuntimeHooks = {
  readonly workspaceIdentity: string;
  readonly settings: () => {
    readonly revision: number;
    readonly servers: Readonly<
      Record<string, { readonly definition: McpServerSetting; readonly source: "profile" }>
    >;
  };
  readonly credential: (profileId: string, server: McpServerSetting) => McpCredential | undefined;
  readonly env: (server: McpServerSetting) => Readonly<Record<string, string>>;
};

interface Entry {
  readonly connectionId: string;
  readonly profileId: string;
  readonly names: ReadonlySet<string>;
  readonly runtime: McpConnectionRuntime;
}

const keyOf = (folder: string, sessionId: string) => `${folder}\0${sessionId}`;

/**
 * The MCP servers editors attached to their ACP sessions, one runtime per folder and session.
 * Nothing here is saved; a session's servers end with `close`, the connection that attached them,
 * or the runtime.
 */
export class AcpMcpSessions {
  readonly #entries = new Map<string, Entry>();
  /** The stdio launches each session's editor approval has already started. */
  readonly #taken = new Map<string, Set<string>>();

  /**
   * True the first time a session asks for `launch`: the editor asks its person once per launch
   * and session, so one yes starts it once. Forgotten when the session's servers end.
   */
  takeApproval(folder: string, sessionId: string, launch: string): boolean {
    const key = keyOf(folder, sessionId);
    const taken = this.#taken.get(key) ?? new Set<string>();
    this.#taken.set(key, taken);
    if (taken.has(launch)) return false;
    taken.add(launch);
    return true;
  }

  /**
   * Replaces the session's servers with `servers` and connects them; a failure is reported, never
   * thrown. `undefined` when another connection owns the session's servers: that answers like a
   * session this folder does not have. The new entry is in place before anything is awaited, so
   * overlapping calls end with exactly one live runtime, and each await re-checks that this call's
   * entry is still the current one and its connection still open.
   */
  async open(input: {
    readonly folder: string;
    readonly sessionId: string;
    readonly connectionId: string;
    readonly profileId: string;
    readonly servers: readonly AcpMcpServer[];
    readonly signal: AbortSignal;
    readonly build: (hooks: RuntimeHooks) => McpConnectionRuntime;
  }): Promise<{ connected: string[]; failed: { name: string; error: string }[] } | undefined> {
    const key = keyOf(input.folder, input.sessionId);
    const previous = this.#entries.get(key);
    if (previous && previous.connectionId !== input.connectionId) return undefined;
    const byId = new Map(input.servers.map((server) => [server.setting.id, server]));
    const revision = createHash("sha256")
      .update(JSON.stringify([...byId.keys()]))
      .digest("hex");
    const runtime = input.build({
      // The session id keeps a server's identity apart from the same server in another session.
      workspaceIdentity: `${input.folder}#acp:${input.sessionId}`,
      settings: () => ({
        revision: 0,
        servers: Object.fromEntries(
          [...byId].map(([id, { setting }]) => [id, { definition: setting, source: "profile" }]),
        ),
      }),
      credential: (_profileId, setting) => {
        const server = byId.get(setting.id);
        if (setting.transport.kind !== "remote" || !server || !Object.keys(server.headers).length)
          return undefined;
        return {
          revision: createHash("sha256")
            .update(JSON.stringify([revision, server.headers]))
            .digest("hex"),
          authentication: {
            origin: new URL(setting.transport.url).origin,
            headers: server.headers,
          },
        };
      },
      env: (setting) => byId.get(setting.id)?.env ?? {},
    });
    const entry: Entry = {
      connectionId: input.connectionId,
      profileId: input.profileId,
      names: new Set(byId.keys()),
      runtime,
    };
    this.#entries.set(key, entry);
    const abandoned = async (why: string) => {
      if (this.#entries.get(key) === entry) this.#entries.delete(key);
      await runtime.close();
      return {
        connected: [],
        failed: [...byId.keys()].map((name) => ({
          name,
          error: `MCP server "${name}" did not connect: ${why}`,
        })),
      };
    };
    const stale = () =>
      this.#entries.get(key) !== entry
        ? "a later attach or a detach replaced it"
        : input.signal.aborted
          ? "its connection closed"
          : undefined;
    await previous?.runtime.close();
    const beforeConnect = stale();
    if (beforeConnect !== undefined) return abandoned(beforeConnect);
    const connected: string[] = [];
    const failed: { name: string; error: string }[] = [];
    await Promise.all(
      [...byId.keys()].map(async (name) => {
        try {
          await runtime.connect(input.profileId, name, input.signal);
          connected.push(name);
        } catch (error) {
          failed.push({
            name,
            error: `MCP server "${name}" did not connect: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }),
    );
    const afterConnect = stale();
    return afterConnect === undefined ? { connected, failed } : abandoned(afterConnect);
  }

  /** The names the session's servers go by; they hide a profile server of the same name in that session. */
  names(folder: string, sessionId: string): ReadonlySet<string> {
    return this.#entries.get(keyOf(folder, sessionId))?.names ?? new Set();
  }

  /** The tools of the session's connected servers, for a run of this session in this folder only. */
  select(
    folder: string,
    sessionId: string,
    execution: ManagedFileExecution,
  ): readonly SelectedMcpTool[] {
    const entry = this.#entries.get(keyOf(folder, sessionId));
    return entry
      ? entry.runtime.select(execution, entry.runtime.references(execution.profileId))
      : [];
  }

  /** `references` without the profile servers a session server of the same name replaces in that session. */
  visible(
    folder: string,
    sessionId: string,
    references: Readonly<Record<string, string>>,
  ): Readonly<Record<string, string>> {
    const names = this.names(folder, sessionId);
    return Object.fromEntries(
      Object.entries(references).filter(([key]) => !names.has(key.slice(4))),
    );
  }

  /** Ends the session's servers; another connection's are left alone, as if there were none. */
  async close(folder: string, sessionId: string, connectionId: string): Promise<void> {
    const id = keyOf(folder, sessionId);
    const entry = this.#entries.get(id);
    if (entry?.connectionId !== connectionId) return;
    this.#entries.delete(id);
    this.#taken.delete(id);
    await entry.runtime.close();
  }

  async closeConnection(connectionId: string): Promise<void> {
    await Promise.all(
      [...this.#entries]
        .filter(([, entry]) => entry.connectionId === connectionId)
        .map(async ([id, entry]) => {
          this.#entries.delete(id);
          this.#taken.delete(id);
          await entry.runtime.close();
        }),
    );
  }

  async closeAll(): Promise<void> {
    const all = [...this.#entries.values()];
    this.#entries.clear();
    this.#taken.clear();
    await Promise.all(all.map((entry) => entry.runtime.close()));
  }
}
