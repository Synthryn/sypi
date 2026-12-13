import type { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type {
  McpServerSetting,
  McpSettingsScope,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import { failure, type ControlResult } from "./control.ts";
import type { McpOAuthView } from "../../../../packages/runtime/src/mcp/oauth.ts";
import type {
  McpListing,
  McpOAuthInfo,
  McpServerDraft,
  McpServerView,
  McpSource,
  McpStatus,
} from "./mcp.ts";

const oauthInfo = (view: McpOAuthView): McpOAuthInfo => ({
  state: view.state,
  ...(view.account === undefined ? {} : { account: view.account }),
  ...(view.pending === undefined ? {} : { pending: view.pending }),
});

type Peer = ReturnType<typeof createRemoteProfilePeer>;

/** A draft field left out keeps the saved value, `null` removes it, anything else replaces it. */
const keepSaved = <T, K extends string>(
  draft: T | null | undefined,
  previous: T | undefined,
  key: K,
): { readonly [P in K]?: T } => {
  const value = draft === undefined ? previous : (draft ?? undefined);
  return (value === undefined ? {} : { [key]: value }) as { readonly [P in K]?: T };
};

const settingOf = (draft: McpServerDraft, previous?: McpServerSetting): McpServerSetting => ({
  id: draft.id,
  name: draft.name,
  enabled: draft.enabled,
  ...(previous?.discovery === undefined ? {} : { discovery: previous.discovery }),
  ...(previous?.promptCommands === undefined ? {} : { promptCommands: previous.promptCommands }),
  ...keepSaved(draft.timeoutSeconds, previous?.timeoutSeconds, "timeoutSeconds"),
  ...keepSaved(draft.toolFilter, previous?.tools, "tools"),
  transport:
    draft.transport.kind === "stdio"
      ? {
          kind: "stdio",
          command: draft.transport.command,
          argv: draft.transport.argv,
          ...(draft.transport.env === undefined || draft.transport.env.length === 0
            ? {}
            : { env: draft.transport.env }),
          ...(previous?.transport.protocolVersion === undefined
            ? {}
            : { protocolVersion: previous.transport.protocolVersion }),
        }
      : {
          kind: "remote",
          url: draft.transport.url,
          ...(previous?.transport.kind === "remote" && previous.transport.allowPrivateAddresses
            ? { allowPrivateAddresses: true }
            : {}),
          ...(previous?.transport.kind === "remote" && previous.transport.oauth
            ? { oauth: previous.transport.oauth }
            : {}),
          ...keepSaved(
            draft.transport.headers,
            previous?.transport.kind === "remote" ? previous.transport.headers : undefined,
            "headers",
          ),
          ...(previous?.transport.protocolVersion === undefined
            ? {}
            : { protocolVersion: previous.transport.protocolVersion }),
        },
});

const draftOf = (server: McpServerSetting, scope: McpSettingsScope, enabled: boolean) => ({
  id: server.id,
  name: server.name,
  enabled,
  scope,
  ...(server.timeoutSeconds === undefined ? {} : { timeoutSeconds: server.timeoutSeconds }),
  ...(server.tools === undefined ? {} : { toolFilter: server.tools }),
  transport:
    server.transport.kind === "stdio"
      ? {
          kind: "stdio" as const,
          command: server.transport.command,
          argv: server.transport.argv,
          ...(server.transport.env === undefined ? {} : { env: server.transport.env }),
        }
      : {
          kind: "remote" as const,
          url: server.transport.url,
          ...(server.transport.headers === undefined ? {} : { headers: server.transport.headers }),
        },
});

/** The MCP settings and connections of the runtime's active profile, over the private peer. */
export function peerMcp(peer: Peer, profile: () => string | undefined): McpSource {
  const guard = async (
    work: (profileId: string) => Promise<ControlResult>,
  ): Promise<ControlResult> => {
    const profileId = profile();
    if (profileId === undefined) return { ok: false, reason: "no profile is open" };
    try {
      return await work(profileId);
    } catch (error) {
      return failure(error);
    }
  };
  const storedEnv = async (
    profileId: string,
    serverId: string,
    names: readonly string[],
  ): Promise<readonly string[]> => {
    const stored = await Promise.all(
      names.map((name) => peer.getMcpEnvStatus(profileId, serverId, name)),
    );
    return names.filter((_, at) => stored[at]);
  };
  const storedHeaders = async (
    profileId: string,
    definition: McpServerSetting,
  ): Promise<readonly string[]> => {
    const names =
      definition.transport.kind === "remote" ? (definition.transport.headers ?? []) : [];
    const stored = await Promise.all(
      names.map((name) => peer.getMcpHeaderStatus(profileId, definition.id, name)),
    );
    return names.filter((_, at) => stored[at]);
  };
  const conflict: ControlResult = {
    ok: false,
    reason: "the MCP settings changed elsewhere; reopen the list and try again",
  };
  const mutated = (status: string): ControlResult =>
    status === "conflict" ? conflict : { ok: true };
  const save = (draft: McpServerDraft): Promise<ControlResult> =>
    guard(async (profileId) => {
      const current = await peer.getMcpSettings(profileId);
      const existing = current.servers[draft.id];
      const scope: McpSettingsScope = existing?.source ?? draft.scope;
      const result = await peer.setMcpSettings(
        profileId,
        scope,
        current.revision,
        settingOf(draft, existing?.definition),
      );
      const outcome = mutated(result.status);
      if (!outcome.ok) return outcome;
      if (draft.transport.kind === "stdio") {
        const kept = draft.transport.env ?? [];
        const dropped =
          existing?.definition.transport.kind === "stdio"
            ? (existing.definition.transport.env ?? []).filter((name) => !kept.includes(name))
            : [];
        for (const name of dropped) await peer.clearMcpEnvValue(profileId, draft.id, name);
        for (const [name, value] of Object.entries(draft.envValues ?? {})) {
          if (kept.includes(name)) await peer.setMcpEnvValue(profileId, draft.id, name, value);
        }
      }
      if (draft.transport.kind === "remote") {
        const saved = existing?.definition.transport;
        const declared =
          draft.transport.headers ?? (saved?.kind === "remote" ? saved.headers : undefined) ?? [];
        for (const [name, value] of Object.entries(draft.headerValues ?? {})) {
          if (declared.includes(name))
            await peer.setMcpHeaderValue(profileId, draft.id, name, value);
        }
      }
      if (draft.secret === undefined) return outcome;
      if (draft.secret === "") await peer.clearMcpCredential(profileId, draft.id);
      else if (draft.transport.kind === "remote") {
        await peer.setMcpBearerToken(
          profileId,
          draft.id,
          draft.secret,
          new URL(draft.transport.url).origin,
        );
      }
      return outcome;
    });
  const remoteAuth = async (
    profileId: string,
    definition: McpServerSetting,
  ): Promise<Pick<McpServerView, "hasSecret" | "oauth">> => {
    if (definition.transport.kind !== "remote") return { hasSecret: false };
    const [stored, oauth] = await Promise.all([
      peer.getMcpCredentialStatus(profileId, definition.id),
      peer.getMcpOAuthStatus(profileId, definition.id),
    ]);
    return { hasSecret: stored && oauth.state === "none", oauth: oauthInfo(oauth) };
  };
  return {
    async attachAcpServers(sessionId, servers, stdioApproved) {
      const profileId = profile();
      if (profileId === undefined) throw new Error("no profile is open");
      return peer.attachAcpMcp(profileId, sessionId, servers, stdioApproved);
    },
    detachAcpServers: (sessionId) => peer.detachAcpMcp(sessionId),
    async list(): Promise<McpListing> {
      const profileId = profile();
      if (profileId === undefined) return { ok: false, reason: "no profile is open" };
      try {
        const [settings, connections] = await Promise.all([
          peer.getMcpSettings(profileId),
          peer.listMcpConnections(profileId),
        ]);
        const servers = await Promise.all(
          Object.values(settings.servers).map(async ({ definition, source }) => {
            const connection = connections.find((entry) => entry.serverId === definition.id);
            const view: McpServerView = {
              ...draftOf(definition, source, definition.enabled),
              ...(await remoteAuth(profileId, definition)),
              envSet:
                definition.transport.kind === "stdio"
                  ? await storedEnv(profileId, definition.id, definition.transport.env ?? [])
                  : [],
              headersSet: await storedHeaders(profileId, definition),
              status: (connection?.status ?? "disconnected") satisfies McpStatus,
              tools: connection?.toolNames ?? [],
              hiddenTools: connection?.hiddenTools ?? [],
            };
            return view;
          }),
        );
        return { ok: true, servers: servers.toSorted((a, b) => a.id.localeCompare(b.id)) };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    save,
    remove: (id) =>
      guard(async (profileId) => {
        const current = await peer.getMcpSettings(profileId);
        const existing = current.servers[id];
        if (existing === undefined) return { ok: false, reason: "that server no longer exists" };
        const result = await peer.clearMcpSettings(
          profileId,
          existing.source,
          current.revision,
          id,
        );
        const outcome = mutated(result.status);
        if (outcome.ok && existing.definition.transport.kind === "remote") {
          await peer.clearMcpCredential(profileId, id);
        }
        return outcome;
      }),
    setEnabled: (id, enabled) =>
      guard(async (profileId) => {
        const current = await peer.getMcpSettings(profileId);
        const existing = current.servers[id];
        if (existing === undefined) return { ok: false, reason: "that server no longer exists" };
        const { definition, source } = existing;
        const result = await peer.setMcpSettings(profileId, source, current.revision, {
          ...definition,
          enabled,
        });
        return mutated(result.status);
      }),
    test: (id) =>
      guard(async (profileId) => {
        const rows = await peer.connectMcpServer(profileId, id);
        const status = rows.find((row) => row.serverId === id)?.status;
        return status === "connected"
          ? { ok: true }
          : { ok: false, reason: `the server is ${status ?? "not configured"}` };
      }),
    async beginSignIn(id) {
      const profileId = profile();
      if (profileId === undefined) return { ok: false, reason: "no profile is open" };
      try {
        return { ok: true, signIn: await peer.beginMcpOAuth(profileId, id) };
      } catch (error) {
        return failure(error);
      }
    },
    finishSignIn: (id, pasted) =>
      guard(async (profileId) => {
        await peer.completeMcpOAuth(profileId, id, pasted);
        return { ok: true };
      }),
    async signInStatus(id) {
      const profileId = profile();
      if (profileId === undefined) return { state: "none" };
      return oauthInfo(await peer.getMcpOAuthStatus(profileId, id));
    },
    cancelSignIn: (id) =>
      guard(async (profileId) => {
        await peer.cancelMcpOAuth(profileId, id);
        return { ok: true };
      }),
    signOut: (id) =>
      guard(async (profileId) => {
        await peer.signOutMcpOAuth(profileId, id);
        return { ok: true };
      }),
    async projectFile() {
      const profileId = profile();
      if (profileId === undefined) return { ok: false, reason: "no profile is open" };
      try {
        return { ok: true, file: await peer.listMcpProjectFile(profileId) };
      } catch (error) {
        return failure(error);
      }
    },
    approveProjectFile: (id, digest) =>
      guard(async (profileId) => {
        await peer.approveMcpProjectFile(profileId, id, digest);
        return { ok: true };
      }),
  };
}
