import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { parseJsonObject } from "../../../../packages/protocol/src/value-guards.ts";

export interface FakeOAuthOptions {
  /** Lifetime in seconds of issued access tokens. */
  readonly expiresIn?: number;
  readonly registration?: boolean;
  readonly metadataDocuments?: boolean;
  readonly pkce?: readonly string[];
  readonly refreshing?: "rotate" | "reject";
}

interface FakeOAuth {
  readonly origin: string;
  readonly mcpUrl: string;
  readonly registrations: Record<string, unknown>[];
  readonly tokenRequests: URLSearchParams[];
  readonly revocations: URLSearchParams[];
  /** Bearer tokens the MCP endpoint accepts right now. */
  readonly valid: Set<string>;
  readonly mcpCalls: { readonly authorization: string | undefined }[];
  setRefreshing(mode: "rotate" | "reject"): void;
  close(): Promise<void>;
}

const body = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

const jtiOf = (token: string): string => {
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof claims.jti === "string" ? claims.jti : "";
  } catch {
    return "";
  }
};

const jwt = (claims: Record<string, unknown>): string =>
  ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");

/** One server playing the MCP endpoint, the resource metadata and the authorization server. */
export async function startFakeOAuth(options: FakeOAuthOptions = {}): Promise<FakeOAuth> {
  const registrations: Record<string, unknown>[] = [];
  const tokenRequests: URLSearchParams[] = [];
  const revocations: URLSearchParams[] = [];
  const mcpCalls: { authorization: string | undefined }[] = [];
  const valid = new Set<string>();
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const refreshTokens = new Set<string>();
  let refreshing = options.refreshing ?? "rotate";
  let origin = "";
  const issue = () => {
    const accessToken = randomBytes(12).toString("hex");
    const refreshToken = randomBytes(12).toString("hex");
    valid.add(accessToken);
    refreshTokens.add(refreshToken);
    return {
      access_token: jwt({ email: "ada@example.com", jti: accessToken }),
      refresh_token: refreshToken,
      token_type: "Bearer",
      expires_in: options.expiresIn ?? 3600,
      id_token: jwt({ email: "ada@example.com" }),
    };
  };
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", origin);
      const send = (status: number, payload: unknown, headers: Record<string, string> = {}) =>
        response
          .writeHead(status, { "content-type": "application/json", ...headers })
          .end(JSON.stringify(payload));
      if (url.pathname === "/mcp") {
        mcpCalls.push({ authorization: request.headers.authorization });
        const token = request.headers.authorization?.replace(/^Bearer /u, "") ?? "";
        const accepted = valid.has(jtiOf(token));
        if (!accepted)
          return send(
            401,
            {},
            {
              "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="read write"`,
            },
          );
        return send(200, { jsonrpc: "2.0", id: 0, result: {} });
      }
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
        return send(200, { resource: `${origin}/mcp`, authorization_servers: [`${origin}/as`] });
      if (url.pathname === "/.well-known/oauth-authorization-server/as")
        return send(200, {
          issuer: `${origin}/as`,
          authorization_endpoint: `${origin}/as/authorize`,
          token_endpoint: `${origin}/as/token`,
          revocation_endpoint: `${origin}/as/revoke`,
          ...(options.registration === false
            ? {}
            : { registration_endpoint: `${origin}/as/register` }),
          ...(options.metadataDocuments ? { client_id_metadata_document_supported: true } : {}),
          code_challenge_methods_supported: options.pkce ?? ["S256"],
        });
      if (url.pathname === "/as/register") {
        registrations.push(parseJsonObject(await body(request), "registration request"));
        return send(201, { client_id: `client-${registrations.length}` });
      }
      if (url.pathname === "/as/authorize") {
        const code = randomBytes(8).toString("hex");
        const redirect = url.searchParams.get("redirect_uri") ?? "";
        codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", redirect });
        const back = new URL(redirect);
        back.searchParams.set("code", code);
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        response.writeHead(302, { location: back.href }).end();
        return;
      }
      if (url.pathname === "/as/token") {
        const form = new URLSearchParams(await body(request));
        tokenRequests.push(form);
        if (form.get("grant_type") === "refresh_token") {
          const old = form.get("refresh_token") ?? "";
          if (refreshing === "reject" || !refreshTokens.delete(old))
            return send(400, { error: "invalid_grant" });
          return send(200, issue());
        }
        const grant = codes.get(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        if (
          grant === undefined ||
          grant.redirect !== form.get("redirect_uri") ||
          createHash("sha256").update(verifier).digest("base64url") !== grant.challenge
        )
          return send(400, { error: "invalid_grant" });
        codes.delete(form.get("code") ?? "");
        return send(200, issue());
      }
      if (url.pathname === "/as/revoke") {
        revocations.push(new URLSearchParams(await body(request)));
        return send(200, {});
      }
      return send(404, {});
    })();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no fake OAuth port");
  origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    mcpUrl: `${origin}/mcp`,
    registrations,
    tokenRequests,
    revocations,
    valid,
    mcpCalls,
    setRefreshing: (mode) => {
      refreshing = mode;
    },
    close: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
}
