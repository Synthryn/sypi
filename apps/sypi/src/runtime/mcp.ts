import type {
  McpProjectCandidate,
  McpProjectFileView,
} from "../../../../packages/runtime/src/mcp/project-file.ts";
import { failure, type ControlResult } from "./control.ts";
import type { AcpMcpHost } from "./mcp-acp.ts";

/** Where a remote server's OAuth sign-in stands; tokens never reach the client. */
export interface McpOAuthInfo {
  readonly state: "none" | "signed-in" | "expired";
  /** Who signed in, as the authorization server names them. */
  readonly account?: string;
  /** A sign-in under way: the browser step, the code exchange, or why it failed. */
  readonly pending?:
    | { readonly phase: "waiting" | "exchanging" }
    | { readonly phase: "failed"; readonly error: string };
}

/** What the person sees before approving a sign-in, and the address to open. */
export interface McpSignIn {
  readonly url: string;
  /** The authorization server the browser goes to. */
  readonly authorizationOrigin: string;
  readonly scope?: string;
  /** The runtime listens for the browser's redirect; otherwise a pasted code finishes it. */
  readonly callbackListening: boolean;
}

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
  | {
      readonly kind: "remote";
      readonly url: string;
      /** Names of extra request headers the server receives; their values are secrets. */
      readonly headers?: readonly string[];
    };

/** Which of a server's tools the model may use: only `include` when given, never `exclude`. */
export interface McpToolFilter {
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
}

/** One configured server with what the runtime knows of its connection. */
export interface McpServerView {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly scope: McpScope;
  readonly transport: McpTransport;
  /** A bearer token is stored for it; the token itself never reaches the client. */
  readonly hasSecret: boolean;
  /** OAuth sign-in of a remote server; absent means not signed in. */
  readonly oauth?: McpOAuthInfo;
  /** The declared environment variables that have a stored value; the values never reach the client. */
  readonly envSet: readonly string[];
  /** The declared extra headers that have a stored value; the values never reach the client. */
  readonly headersSet?: readonly string[];
  /** Seconds the server gets to connect and answer, replacing the global limit. */
  readonly timeoutSeconds?: number;
  readonly toolFilter?: McpToolFilter;
  /** Tools it offers that the filter keeps from the model. */
  readonly hiddenTools?: readonly string[];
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
  /** New values of declared extra headers; a declared name left out keeps its stored value. */
  readonly headerValues?: Readonly<Record<string, string>>;
  /** Left out keeps the saved value; `null` removes it. */
  readonly timeoutSeconds?: number | null;
  /** Left out keeps the saved filter; `null` removes it. A remote draft's `headers` left out keeps the saved names. */
  readonly toolFilter?: McpToolFilter | null;
}

export type McpListing =
  | { readonly ok: true; readonly servers: readonly McpServerView[] }
  | { readonly ok: false; readonly reason: string };

/** What the MCP settings ask of the runtime, which owns the configuration files. */
export interface McpSource extends AcpMcpHost {
  list(): Promise<McpListing>;
  /** Add the server or replace the one with this id (its scope stays). */
  save(draft: McpServerDraft): Promise<ControlResult>;
  remove(id: string): Promise<ControlResult>;
  setEnabled(id: string, enabled: boolean): Promise<ControlResult>;
  /** Connect to the server; the listing afterwards says whether it worked and which tools it has. */
  test(id: string): Promise<ControlResult>;
  /** Start an OAuth sign-in: the address to open and what it asks for. */
  beginSignIn(
    id: string,
  ): Promise<
    | { readonly ok: true; readonly signIn: McpSignIn }
    | { readonly ok: false; readonly reason: string }
  >;
  /** Finish with what the person pasted back (the redirect address or the code). */
  finishSignIn(id: string, pasted: string): Promise<ControlResult>;
  /** Where the sign-in stands, for waiting on the browser's redirect. */
  signInStatus(id: string): Promise<McpOAuthInfo>;
  cancelSignIn(id: string): Promise<ControlResult>;
  /** Revoke at the authorization server when it can, and forget the tokens. */
  signOut(id: string): Promise<ControlResult>;
  /** The servers the workspace's `.mcp.json` lists, never run or saved by listing (unless `mcp.readProjectFile` is `on`, which saves new ones disabled). */
  projectFile?(): Promise<
    | { readonly ok: true; readonly file: McpProjectFileView }
    | { readonly ok: false; readonly reason: string }
  >;
  /** Save one listed server, disabled, after the person approved its exact command. */
  approveProjectFile?(id: string, digest: string): Promise<ControlResult>;
}

export const UNAVAILABLE = "this runtime does not expose its MCP settings";

export function unavailableMcp(): McpSource {
  const refuse = (): Promise<ControlResult> => Promise.resolve({ ok: false, reason: UNAVAILABLE });
  return {
    list: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    save: refuse,
    remove: refuse,
    setEnabled: refuse,
    test: refuse,
    beginSignIn: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    finishSignIn: refuse,
    signInStatus: () => Promise.resolve({ state: "none" }),
    cancelSignIn: refuse,
    signOut: refuse,
  };
}

/** Whether the filter keeps `name` from the model: only `include` when given, never `exclude`. */
export const isHidden = (filter: McpToolFilter | undefined, name: string): boolean =>
  (filter?.include !== undefined && !filter.include.includes(name)) ||
  filter?.exclude?.includes(name) === true;

/** The names of `tools` the filter keeps from the model. */
export const hiddenOf = (tools: readonly string[], filter: McpToolFilter | undefined): string[] =>
  tools.filter((name) => isHidden(filter, name));

/** Every tool the server offers: the runtime lists the ones the filter hides apart from `tools`. */
export const offeredTools = (server: McpServerView): string[] => [
  ...server.tools,
  ...(server.hiddenTools ?? []).filter((name) => !server.tools.includes(name)),
];

/** `tools` split as the runtime lists them: the ones the model may use, and the hidden ones. */
const listed = (tools: readonly string[], filter: McpToolFilter | undefined) => ({
  tools: tools.filter((name) => !isHidden(filter, name)),
  hiddenTools: hiddenOf(tools, filter),
});

/** The draft's timeout where it says so, else the saved one. */
const timeoutOf = (
  draft: McpServerDraft,
  previous: McpServerView | undefined,
): { readonly timeoutSeconds?: number } => {
  const seconds =
    draft.timeoutSeconds === undefined ? previous?.timeoutSeconds : draft.timeoutSeconds;
  return seconds === undefined || seconds === null ? {} : { timeoutSeconds: seconds };
};

/** The draft's tool filter where it says so, else the saved one. */
const filterOf = (
  draft: McpServerDraft,
  previous: McpServerView | undefined,
): { readonly toolFilter?: McpToolFilter } => {
  const filter = draft.toolFilter === undefined ? previous?.toolFilter : draft.toolFilter;
  return filter === undefined || filter === null ? {} : { toolFilter: filter };
};

/** What a fake connection returns: the tool names, or why it failed. */
export type McpConnect = (
  server: McpServerView,
) => Promise<{ readonly tools: readonly string[] } | { readonly error: string }>;

/** The authorization server a fake sign-in stands in for: the address it offers, what a pasted code yields. */
export interface McpFakeSignIn {
  begin(server: McpServerView): McpSignIn;
  finish(pasted: string): { readonly account: string } | { readonly error: string };
}

const DEFAULT_SIGN_IN: McpFakeSignIn = {
  begin: (server) => ({
    url: `https://auth.example.com/authorize?server=${server.id}`,
    authorizationOrigin: "https://auth.example.com",
    callbackListening: false,
  }),
  finish: (pasted) =>
    pasted.trim() === "" ? { error: "paste the code first" } : { account: "ada@example.com" },
};

/** MCP settings held in this process, for the scripted fixture and tests. */
export function inMemoryMcp(
  initial: readonly McpServerView[] = [],
  connect: McpConnect = () => Promise.resolve({ tools: [] }),
  fakeSignIn: McpFakeSignIn = DEFAULT_SIGN_IN,
  projectCandidates: McpProjectCandidate[] = [],
): McpSource & {
  /** Stored header values by `<server id>:<name>`. */
  readonly headerValues: ReadonlyMap<string, string>;
  /** What the workspace file lists now; replace an entry to simulate the file changing. */
  readonly projectCandidates: McpProjectCandidate[];
  readonly secrets: ReadonlyMap<string, string>;
  /** Stored environment values by `<server id>:<name>`. */
  readonly envValues: ReadonlyMap<string, string>;
} {
  let servers = [...initial];
  const secrets = new Map<string, string>();
  const envValues = new Map<string, string>();
  const headerValues = new Map<string, string>();
  const missing: ControlResult = { ok: false, reason: "that server no longer exists" };
  const replace = (id: string, change: (server: McpServerView) => McpServerView): void => {
    servers = servers.map((server) => (server.id === id ? change(server) : server));
  };
  const auth = fakeSignIn;
  return {
    secrets,
    envValues,
    headerValues,
    projectCandidates,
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
      const headers = draft.transport.kind === "remote" ? (draft.transport.headers ?? []) : [];
      const keptHeaders = servers.find((server) => server.id === draft.id)?.headersSet ?? [];
      const headersSet = headers.filter(
        (name) => draft.headerValues?.[name] !== undefined || keptHeaders.includes(name),
      );
      for (const [name, value] of Object.entries(draft.headerValues ?? {})) {
        headerValues.set(`${draft.id}:${name}`, value);
      }
      const view = (previous?: McpServerView): McpServerView => ({
        id: draft.id,
        name: draft.name,
        enabled: draft.enabled,
        scope: previous?.scope ?? draft.scope,
        transport: draft.transport,
        hasSecret: secrets.has(draft.id),
        ...(previous?.oauth === undefined ? {} : { oauth: previous.oauth }),
        envSet,
        headersSet,
        ...timeoutOf(draft, previous),
        ...filterOf(draft, previous),
        status: "disconnected",
        ...listed(
          previous === undefined ? [] : offeredTools(previous),
          filterOf(draft, previous).toolFilter,
        ),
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
        replace(id, (s) => ({
          ...s,
          status: "connected",
          ...listed(result.tools, s.toolFilter),
        }));
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    beginSignIn(id) {
      const server = servers.find((candidate) => candidate.id === id);
      if (server === undefined)
        return Promise.resolve({ ok: false, reason: "that server no longer exists" });
      replace(id, (s) => ({
        ...s,
        oauth: { state: s.oauth?.state ?? "none", pending: { phase: "waiting" } },
      }));
      return Promise.resolve({ ok: true, signIn: auth.begin(server) });
    },
    finishSignIn(id, pasted) {
      const outcome = auth.finish(pasted);
      if ("error" in outcome) {
        replace(id, (s) => ({
          ...s,
          oauth: {
            state: s.oauth?.state ?? "none",
            pending: { phase: "failed", error: outcome.error },
          },
        }));
        return Promise.resolve({ ok: false, reason: outcome.error });
      }
      replace(id, (s) => ({
        ...s,
        hasSecret: false,
        oauth: { state: "signed-in", account: outcome.account },
      }));
      return Promise.resolve({ ok: true });
    },
    signInStatus(id) {
      return Promise.resolve(servers.find((s) => s.id === id)?.oauth ?? { state: "none" });
    },
    cancelSignIn(id) {
      replace(id, (s) => ({ ...s, oauth: { state: s.oauth?.state ?? "none" } }));
      return Promise.resolve({ ok: true });
    },
    signOut(id) {
      replace(id, (s) => ({ ...s, oauth: { state: "none" } }));
      return Promise.resolve({ ok: true });
    },
    projectFile: () =>
      Promise.resolve({
        ok: true,
        file: {
          mode: "ask",
          file: ".mcp.json",
          present: projectCandidates.length > 0,
          candidates: projectCandidates,
        },
      }),
    approveProjectFile(id, digest) {
      const candidate = projectCandidates.find((entry) => entry.id === id);
      if (candidate === undefined) return Promise.resolve(missing);
      // The runtime binds an approval to what it reads now, not to what was shown.
      if (
        candidate.digest !== digest ||
        candidate.state === "rejected" ||
        candidate.kind === undefined
      )
        return Promise.resolve({ ok: false, reason: "the file changed since it was shown" });
      const transport: McpTransport =
        candidate.kind === "stdio"
          ? { kind: "stdio", command: candidate.command ?? "", argv: candidate.argv ?? [] }
          : { kind: "remote", url: candidate.url ?? "" };
      servers = [
        ...servers.filter((server) => server.id !== id),
        {
          id,
          name: candidate.name,
          enabled: false,
          scope: "project",
          transport,
          hasSecret: false,
          envSet: [],
          status: "disconnected",
          tools: [],
        },
      ];
      projectCandidates.splice(projectCandidates.indexOf(candidate), 1, {
        ...candidate,
        state: "approved",
      });
      return Promise.resolve({ ok: true });
    },
  };
}
