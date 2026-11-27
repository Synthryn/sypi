import type { McpOAuthChallenge, McpOAuthView } from "../../runtime/src/mcp/oauth.ts";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const optionalText = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const invalid = (): Error => new Error("private runtime returned an invalid MCP OAuth reply");

export function parseMcpOAuthChallenge(value: unknown): McpOAuthChallenge {
  const body = record(value);
  const url = optionalText(body?.["url"]);
  const authorizationOrigin = optionalText(body?.["authorizationOrigin"]);
  if (url === undefined || authorizationOrigin === undefined) throw invalid();
  const scope = optionalText(body?.["scope"]);
  return {
    url,
    authorizationOrigin,
    callbackListening: body?.["callbackListening"] === true,
    ...(scope === undefined ? {} : { scope }),
  };
}

export function parseMcpOAuthView(value: unknown): McpOAuthView {
  const body = record(value);
  const state = body?.["state"];
  if (state !== "none" && state !== "signed-in" && state !== "expired") throw invalid();
  const account = optionalText(body?.["account"]);
  const scope = optionalText(body?.["scope"]);
  const issuer = optionalText(body?.["issuer"]);
  const expiresAt = body?.["expiresAt"];
  const pending = record(body?.["pending"]);
  const phase = pending?.["phase"];
  const error = optionalText(pending?.["error"]);
  return {
    state,
    ...(account === undefined ? {} : { account }),
    ...(scope === undefined ? {} : { scope }),
    ...(issuer === undefined ? {} : { issuer }),
    ...(typeof expiresAt === "number" ? { expiresAt } : {}),
    ...(phase === "waiting" || phase === "exchanging"
      ? { pending: { phase } }
      : phase === "failed"
        ? { pending: { phase, error: error ?? "sign-in failed" } }
        : {}),
  };
}
