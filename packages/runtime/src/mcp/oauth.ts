import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { parsePasted } from "../providers/_shared/browser-login.ts";
import type { McpCredentials } from "./credentials.ts";
import { oauthStatus, type McpOAuthGrant, type McpOAuthStatus } from "./oauth-grant.ts";
import {
  OAuthGrantRejected,
  accountLabel,
  authorizationUrl,
  createPkce,
  discoverOAuth,
  exchangeCode,
  refreshTokens,
  registerClient,
  revokeToken,
  type OAuthClient,
  type OAuthEndpoints,
  type OAuthIo,
  type OAuthTokens,
  type Pkce,
} from "./oauth-protocol.ts";
import type { McpServerSetting } from "./settings.ts";

type RemoteServer = McpServerSetting & {
  readonly transport: Extract<McpServerSetting["transport"], { readonly kind: "remote" }>;
};

/** What the person must see before approving: where they are sent, and for what. */
export interface McpOAuthChallenge {
  readonly url: string;
  /** The authorization server the browser is sent to. */
  readonly authorizationOrigin: string;
  readonly scope?: string;
  /** A loopback listener waits for the browser; without one, only a pasted code can finish. */
  readonly callbackListening: boolean;
}

type McpOAuthPending =
  | { readonly phase: "waiting" | "exchanging" }
  | { readonly phase: "failed"; readonly error: string };

export interface McpOAuthView extends McpOAuthStatus {
  readonly pending?: McpOAuthPending;
}

interface Pending {
  readonly profileId: string;
  readonly server: RemoteServer;
  readonly endpoints: OAuthEndpoints;
  readonly client: OAuthClient;
  readonly pkce: Pkce;
  readonly state: string;
  readonly redirectUri: string;
  readonly abort: AbortController;
  readonly timer: NodeJS.Timeout;
  listener: Server | undefined;
  phase: "waiting" | "exchanging" | "failed";
  error?: string;
}

const LOGIN_MS = 10 * 60_000;
/** A token this close to its end is renewed before connecting. */
const RENEW_BEFORE_MS = 60_000;
const key = (profileId: string, serverId: string): string => `${profileId}\u0000${serverId}`;

interface McpOAuthOptions {
  readonly credentials: McpCredentials;
  readonly now?: () => number;
  /** Replaces the pinned fetch; tests only. */
  readonly fetchFor?: OAuthIo["fetchFor"];
}

export class McpOAuth {
  readonly #input: McpOAuthOptions;
  readonly #pending = new Map<string, Pending>();
  readonly #renewals = new Map<string, Promise<void>>();
  constructor(input: McpOAuthOptions) {
    this.#input = input;
  }

  #now(): number {
    return (this.#input.now ?? Date.now)();
  }
  #io(server: RemoteServer, signal: AbortSignal): OAuthIo {
    return {
      signal,
      now: () => this.#now(),
      allowPrivateAddresses: server.transport.allowPrivateAddresses === true,
      ...(this.#input.fetchFor ? { fetchFor: this.#input.fetchFor } : {}),
    };
  }

  /** Where the person is in signing in to this server; never a token. */
  status(profileId: string, server: RemoteServer): McpOAuthView {
    const pending = this.#pending.get(key(profileId, server.id));
    const base = oauthStatus(this.#input.credentials.readGrant(profileId, server), this.#now());
    if (pending === undefined) return base;
    return {
      ...base,
      pending:
        pending.phase === "failed"
          ? { phase: "failed", error: pending.error ?? "sign-in failed" }
          : { phase: pending.phase },
    };
  }

  /**
   * Discover, register if the server allows it, listen for the browser and return the address the
   * person opens. Starting again replaces an earlier attempt for the same server.
   */
  async begin(
    profileId: string,
    server: RemoteServer,
    requestSignal: AbortSignal,
  ): Promise<McpOAuthChallenge> {
    this.#drop(key(profileId, server.id));
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, requestSignal]);
    const io = this.#io(server, signal);
    const settings = server.transport.oauth;
    try {
      const endpoints = await discoverOAuth(server.transport.url, settings?.scopes, io);
      const listener = await listen();
      const redirectUri = listener?.redirectUri ?? FALLBACK_REDIRECT;
      let client: OAuthClient;
      try {
        const known =
          settings?.clientId ??
          (endpoints.clientMetadataDocuments ? settings?.clientMetadataUrl : undefined);
        client =
          known === undefined
            ? await registerClient(endpoints, redirectUri, "SyPi", io)
            : { clientId: known };
      } catch (error) {
        listener?.server.close();
        throw error;
      }
      const state = randomBytes(24).toString("base64url");
      const pkce = createPkce();
      const entry: Pending = {
        profileId,
        server,
        endpoints,
        client,
        pkce,
        state,
        redirectUri,
        abort,
        listener: listener?.server,
        phase: "waiting",
        timer: setTimeout(() => this.#drop(key(profileId, server.id)), LOGIN_MS),
      };
      entry.timer.unref();
      this.#pending.set(key(profileId, server.id), entry);
      listener?.onCallback((callback) => this.#callback(entry, callback));
      return {
        url: authorizationUrl(endpoints, client, redirectUri, state, pkce),
        authorizationOrigin: new URL(endpoints.authorizationEndpoint).origin,
        ...(endpoints.scope === undefined ? {} : { scope: endpoints.scope }),
        callbackListening: listener !== undefined,
      };
    } catch (error) {
      abort.abort();
      throw error;
    }
  }

  /** Finish with what the person pasted: the redirect address, `code#state`, or the code. */
  async complete(profileId: string, server: RemoteServer, pasted: string): Promise<void> {
    const entry = this.#pending.get(key(profileId, server.id));
    if (entry === undefined || entry.phase === "exchanging")
      throw new Error("Sign-in expired or unavailable; start again");
    const { code, state } = parsePasted(pasted, entry.redirectUri);
    if (code === "" || (state !== undefined && state !== entry.state))
      throw new Error("The pasted text is not this sign-in's authorization response");
    // A bare code is not a response, so only a pasted address can be checked.
    const address = URL.parse(pasted.trim());
    if (address !== null && !fromIssuer(entry.endpoints, address))
      throw new Error("The authorization response is from another server");
    await this.#exchange(entry, code);
  }

  cancel(profileId: string, serverId: string): void {
    this.#drop(key(profileId, serverId));
  }

  /** Revoke at the authorization server when it supports that, then forget the grant. */
  async signOut(profileId: string, server: RemoteServer, signal: AbortSignal): Promise<void> {
    this.cancel(profileId, server.id);
    const grant = this.#input.credentials.readGrant(profileId, server);
    this.#input.credentials.clear(profileId, server);
    if (grant?.revocationEndpoint === undefined) return;
    const io = this.#io(server, signal);
    const client = clientOf(grant);
    if (grant.refreshToken !== undefined)
      await revokeToken(grant.revocationEndpoint, client, grant.refreshToken, "refresh_token", io);
    await revokeToken(grant.revocationEndpoint, client, grant.accessToken, "access_token", io);
  }

  /**
   * Renew a lapsing access token before a connection uses it. A refused refresh token leaves the
   * server "expired" (the person signs in again); a network failure only matters once the token
   * has lapsed.
   */
  ensureFresh(profileId: string, server: RemoteServer, signal: AbortSignal): Promise<void> {
    const id = key(profileId, server.id);
    const running = this.#renewals.get(id);
    if (running !== undefined) return running;
    const work = this.#renew(profileId, server, signal).finally(() => this.#renewals.delete(id));
    this.#renewals.set(id, work);
    return work;
  }

  async #renew(profileId: string, server: RemoteServer, signal: AbortSignal): Promise<void> {
    const grant = this.#input.credentials.readGrant(profileId, server);
    if (
      grant?.refreshToken === undefined ||
      grant.expiresAt === undefined ||
      grant.expiresAt - this.#now() > RENEW_BEFORE_MS
    )
      return;
    try {
      const tokens = await refreshTokens(
        grant,
        clientOf(grant),
        grant.refreshToken,
        this.#io(server, signal),
      );
      this.#input.credentials.saveGrant(profileId, server, withTokens(grant, tokens));
    } catch (error) {
      if (error instanceof OAuthGrantRejected) {
        const { refreshToken: _gone, ...rest } = grant;
        this.#input.credentials.saveGrant(profileId, server, rest);
      } else if (grant.expiresAt <= this.#now()) throw error;
    }
  }

  #callback(entry: Pending, callback: URL): string {
    if (callback.searchParams.get("state") !== entry.state) return "Invalid sign-in callback.";
    const denied = callback.searchParams.get("error");
    const code = callback.searchParams.get("code");
    if (!fromIssuer(entry.endpoints, callback)) {
      entry.phase = "failed";
      entry.error = "The authorization response is from another server";
      return "Sign-in was refused. Return to SyPi.";
    }
    if (denied !== null || code === null) {
      entry.phase = "failed";
      entry.error = `The authorization server refused: ${denied ?? "no code"}`;
      return "Sign-in was refused. Return to SyPi.";
    }
    void this.#exchange(entry, code).catch(() => undefined);
    return "Signed in. Return to SyPi.";
  }

  async #exchange(entry: Pending, code: string): Promise<void> {
    const id = key(entry.profileId, entry.server.id);
    entry.phase = "exchanging";
    try {
      const tokens = await exchangeCode(
        entry.endpoints,
        entry.client,
        code,
        entry.redirectUri,
        entry.pkce.verifier,
        this.#io(entry.server, entry.abort.signal),
      );
      const grantScope = tokens.scope ?? entry.endpoints.scope;
      if (this.#pending.get(id) !== entry) throw new Error("Sign-in was cancelled");
      this.#input.credentials.saveGrant(entry.profileId, entry.server, {
        clientId: entry.client.clientId,
        ...(entry.client.clientSecret === undefined
          ? {}
          : { clientSecret: entry.client.clientSecret }),
        issuer: entry.endpoints.issuer,
        tokenEndpoint: entry.endpoints.tokenEndpoint,
        ...(entry.endpoints.revocationEndpoint === undefined
          ? {}
          : { revocationEndpoint: entry.endpoints.revocationEndpoint }),
        resource: entry.endpoints.resource,
        ...(grantScope === undefined ? {} : { scope: grantScope }),
        account: accountLabel(tokens, entry.endpoints.issuer),
        ...tokenFields(tokens),
      });
      this.#drop(id);
    } catch (error) {
      if (this.#pending.get(id) === entry) {
        entry.phase = "failed";
        entry.error = error instanceof Error ? error.message : "sign-in failed";
      }
      throw error;
    }
  }

  #drop(id: string): void {
    const entry = this.#pending.get(id);
    if (entry === undefined) return;
    this.#pending.delete(id);
    clearTimeout(entry.timer);
    entry.abort.abort();
    entry.listener?.close();
  }

  close(): void {
    for (const id of this.#pending.keys()) this.#drop(id);
  }
}

/** RFC 9207: a mixed-up server is caught by the `iss` it sends, or fails to send. */
function fromIssuer(endpoints: OAuthEndpoints, response: URL): boolean {
  const iss = response.searchParams.get("iss");
  return iss === null ? !endpoints.responseIssuerRequired : iss === endpoints.responseIssuer;
}

const FALLBACK_REDIRECT = "http://127.0.0.1/callback";

const clientOf = (grant: McpOAuthGrant): OAuthClient => ({
  clientId: grant.clientId,
  ...(grant.clientSecret === undefined ? {} : { clientSecret: grant.clientSecret }),
});

function tokenFields(
  tokens: OAuthTokens,
): Pick<McpOAuthGrant, "accessToken" | "refreshToken" | "expiresAt"> {
  return {
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken === undefined ? {} : { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
  };
}

function withTokens(grant: McpOAuthGrant, tokens: OAuthTokens): McpOAuthGrant {
  const { refreshToken: _old, expiresAt: _expiry, ...rest } = grant;
  return { ...rest, ...tokenFields(tokens) };
}

interface Listener {
  readonly server: Server;
  readonly redirectUri: string;
  readonly onCallback: (handle: (callback: URL) => string) => void;
}

/**
 * A loopback listener on an ephemeral port. `undefined` when none can be opened; the sign-in then
 * completes by pasting.
 */
async function listen(): Promise<Listener | undefined> {
  let handler: ((callback: URL) => string) | undefined;
  const server = createServer((request, response) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      response.writeHead(400, { "content-type": "text/plain" }).end("Bad request");
      return;
    }
    if (request.method !== "GET" || url.pathname !== "/callback" || handler === undefined) {
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    response
      .writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" })
      .end(handler(url));
  });
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;
  const port = await new Promise<number | undefined>((resolve) => {
    server.once("error", () => resolve(undefined));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : undefined);
    });
  });
  if (port === undefined) return undefined;
  return {
    server,
    redirectUri: `http://127.0.0.1:${port}/callback`,
    onCallback: (handle) => {
      handler = handle;
    },
  };
}
