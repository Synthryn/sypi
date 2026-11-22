import { failure, type ControlResult } from "./control.ts";

export type McpScope = "global" | "project" | "profile";
export type McpStatus = "connecting" | "connected" | "disconnected" | "unavailable";

export type McpTransport =
  | {
      readonly kind: "stdio";
      readonly command: string;
      readonly argv: readonly string[];
      /** Names of the environment variables the server is started with; their values are secrets. */
      readonly env?: readonly string[];
    }
  | { readonly kind: "remote"; readonly url: string };

/** One configured server with what the runtime knows of its connection. */
export interface McpServerView {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly scope: McpScope;
  readonly transport: McpTransport;
  /** A bearer token is stored for it; the token itself never reaches the client. */
  readonly hasSecret: boolean;
  /** The declared environment variables that have a stored value; the values never reach the client. */
  readonly envSet: readonly string[];
  readonly status: McpStatus;
  /** Names of the tools it offers; empty until a connection listed them. */
  readonly tools: readonly string[];
}

/** What the form saves. `secret` is a remote server's bearer token: absent keeps the stored one, `""` deletes it. */
export interface McpServerDraft {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly scope: McpScope;
  readonly transport: McpTransport;
  readonly secret?: string;
  /** New values of declared environment variables; a declared name left out keeps its stored value. */
  readonly envValues?: Readonly<Record<string, string>>;
}

export type McpListing =
  | { readonly ok: true; readonly servers: readonly McpServerView[] }
  | { readonly ok: false; readonly reason: string };

/** What the MCP settings ask of the runtime, which owns the configuration files. */
export interface McpSource {
  list(): Promise<McpListing>;
  /** Add the server or replace the one with this id (its scope stays). */
  save(draft: McpServerDraft): Promise<ControlResult>;
  remove(id: string): Promise<ControlResult>;
  setEnabled(id: string, enabled: boolean): Promise<ControlResult>;
  /** Connect to the server; the listing afterwards says whether it worked and which tools it has. */
  test(id: string): Promise<ControlResult>;
}

const UNAVAILABLE = "this runtime does not expose its MCP settings";

export function unavailableMcp(): McpSource {
  const refuse = (): Promise<ControlResult> => Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return {
    list: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    save: refuse,
    remove: refuse,
    setEnabled: refuse,
    test: refuse,
  };
}

/** What a fake connection returns: the tool names, or why it failed. */
export type McpConnect = (
  server: McpServerView,
) => Promise<{ readonly tools: readonly string[] } | { readonly error: string }>;

/** MCP settings held in this process, for the scripted fixture and tests. */
export function inMemoryMcp(
  initial: readonly McpServerView[] = [],
  connect: McpConnect = () => Promise.resolve({ tools: [] }),
): McpSource & {
  readonly secrets: ReadonlyMap<string, string>;
  /** Stored environment values by `<server id>:<name>`. */
  readonly envValues: ReadonlyMap<string, string>;
} {
  let servers = [...initial];
  const secrets = new Map<string, string>();
  const envValues = new Map<string, string>();
  const missing: ControlResult = { ok: false, reason: "that server no longer exists" };
  const replace = (id: string, change: (server: McpServerView) => McpServerView): void => {
    servers = servers.map((server) => (server.id === id ? change(server) : server));
  };
  return {
    secrets,
    envValues,
    list: () => Promise.resolve({ ok: true, servers }),
    save(draft) {
      if (draft.secret !== undefined) {
        if (draft.secret === "") secrets.delete(draft.id);
        else secrets.set(draft.id, draft.secret);
      }
      const declared = draft.transport.kind === "stdio" ? (draft.transport.env ?? []) : [];
      const kept = servers.find((server) => server.id === draft.id)?.envSet ?? [];
      const envSet = declared.filter(
        (name) => draft.envValues?.[name] !== undefined || kept.includes(name),
      );
      for (const [name, value] of Object.entries(draft.envValues ?? {})) {
        envValues.set(`${draft.id}:${name}`, value);
      }
      const view = (previous?: McpServerView): McpServerView => ({
        id: draft.id,
        name: draft.name,
        enabled: draft.enabled,
        scope: previous?.scope ?? draft.scope,
        transport: draft.transport,
        hasSecret: secrets.has(draft.id),
        envSet,
        status: "disconnected",
        tools: [],
      });
      const existing = servers.find((server) => server.id === draft.id);
      if (existing === undefined) servers = [...servers, view()];
      else replace(draft.id, view);
      return Promise.resolve({ ok: true });
    },
    remove(id) {
      if (!servers.some((server) => server.id === id)) return Promise.resolve(missing);
      servers = servers.filter((server) => server.id !== id);
      secrets.delete(id);
      return Promise.resolve({ ok: true });
    },
    setEnabled(id, enabled) {
      if (!servers.some((server) => server.id === id)) return Promise.resolve(missing);
      replace(id, (server) => ({ ...server, enabled }));
      return Promise.resolve({ ok: true });
    },
    async test(id) {
      const server = servers.find((candidate) => candidate.id === id);
      if (server === undefined) return missing;
      try {
        const result = await connect(server);
        if ("error" in result) {
          replace(id, (s) => ({ ...s, status: "unavailable", tools: [] }));
          return { ok: false, reason: result.error };
        }
        replace(id, (s) => ({ ...s, status: "connected", tools: result.tools }));
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
