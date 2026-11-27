/** Everything kept after an MCP OAuth sign-in: the client, the endpoints that refresh it, the tokens. */
export interface McpOAuthGrant {
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string;
  readonly resource: string;
  readonly scope?: string;
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** Epoch milliseconds; absent when the server stated no lifetime. */
  readonly expiresAt?: number;
  /** Who signed in, for display. */
  readonly account: string;
}

export type McpOAuthState = "none" | "signed-in" | "expired";

/** What the client may learn of a grant: never a token. */
export interface McpOAuthStatus {
  readonly state: McpOAuthState;
  readonly account?: string;
  readonly scope?: string;
  readonly issuer?: string;
  readonly expiresAt?: number;
}

/** Marks a stored secret as a grant rather than a pasted bearer token. */
const PREFIX = "sypi-oauth.";

export const encodeGrant = (grant: McpOAuthGrant): string =>
  PREFIX + Buffer.from(JSON.stringify(grant), "utf8").toString("base64url");

export function decodeGrant(secret: string): McpOAuthGrant | undefined {
  if (!secret.startsWith(PREFIX)) return undefined;
  const grant = JSON.parse(
    Buffer.from(secret.slice(PREFIX.length), "base64url").toString("utf8"),
  ) as McpOAuthGrant;
  if (typeof grant.accessToken !== "string" || typeof grant.clientId !== "string")
    throw new Error("Invalid MCP OAuth credential");
  return grant;
}

/** Expired means the access token has lapsed and nothing can renew it without signing in again. */
export function oauthStatus(grant: McpOAuthGrant | undefined, now: number): McpOAuthStatus {
  if (grant === undefined) return { state: "none" };
  const lapsed = grant.expiresAt !== undefined && grant.expiresAt <= now;
  return {
    state: lapsed && grant.refreshToken === undefined ? "expired" : "signed-in",
    account: grant.account,
    issuer: grant.issuer,
    ...(grant.scope === undefined ? {} : { scope: grant.scope }),
    ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
  };
}
