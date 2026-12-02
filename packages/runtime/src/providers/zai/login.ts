import type { CodeLogin, LoginEnv, TokenExchange } from "../_shared/browser-login.ts";
import { LoginFailure } from "../_shared/login-failure.ts";

const BUSINESS_LOGIN = "https://api.z.ai/api/auth/z/login";
const BUSINESS_BASE = "https://api.z.ai";
const KEY_NAME = "sypi";
const ID = /^[\w-]{1,128}$/u;

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined;
const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** The host wraps answers as `{code, msg, data, success}`: 0 or 200 is success, anything else fails. */
function unwrap(body: unknown): unknown {
  const envelope = object(body);
  if (envelope === undefined || !("code" in envelope || "success" in envelope)) return body;
  const code = envelope["code"];
  const ok =
    code === null ||
    code === undefined ||
    code === 0 ||
    code === 200 ||
    code === "0" ||
    code === "200";
  if (envelope["success"] === false || !ok) throw new LoginFailure("Provider rejected the request");
  return "data" in envelope ? envelope["data"] : envelope;
}

async function request(
  env: Pick<LoginEnv, "fetcher" | "signal">,
  url: string,
  token: string | undefined,
  body?: Json,
): Promise<unknown> {
  const response = await env.fetcher(url, {
    method: body === undefined ? "GET" : "POST",
    redirect: "error",
    signal: AbortSignal.any([env.signal, AbortSignal.timeout(30_000)]),
    headers: {
      accept: "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok || text.length > 65_536) throw new LoginFailure("Provider rejected the request");
  return text === "" ? undefined : unwrap(JSON.parse(text));
}

const pick = (list: unknown): Json | undefined => {
  const items = Array.isArray(list) ? list.map(object).filter((item) => item !== undefined) : [];
  return items.find((item) => item["isDefault"] === true) ?? items[0];
};

/**
 * The browser grant yields a short-lived token that cannot call the API; the business endpoints
 * exchange it for a durable `id.secret` key (found by name, or created), and that key is what the
 * account stores and sends as its bearer.
 */
async function mintKey(oauthToken: string, env: LoginEnv): Promise<string> {
  const login = object(await request(env, BUSINESS_LOGIN, undefined, { token: oauthToken }));
  const business = nonEmpty(login?.["access_token"]) ?? nonEmpty(login?.["accessToken"]);
  if (business === undefined) throw new LoginFailure("Provider returned no business token");
  const customer = object(
    await request(env, `${BUSINESS_BASE}/api/biz/customer/getCustomerInfo`, business),
  );
  const organization = pick(customer?.["organizations"]);
  const project = pick(organization?.["projects"]);
  const organizationId = nonEmpty(organization?.["organizationId"]);
  const projectId = nonEmpty(project?.["projectId"]);
  if (
    organizationId === undefined ||
    projectId === undefined ||
    !ID.test(organizationId) ||
    !ID.test(projectId)
  )
    throw new LoginFailure("Provider account has no organization or project");
  const keys = `${BUSINESS_BASE}/api/biz/v1/organization/${organizationId}/projects/${projectId}/api_keys`;
  const listed = await request(env, keys, business);
  const records = Array.isArray(listed)
    ? listed
    : (object(listed)?.["list"] ?? object(listed)?.["keys"]);
  const existing = (Array.isArray(records) ? records : [])
    .map(object)
    .find((record) => record?.["name"] === KEY_NAME);
  const record = existing ?? object(await request(env, keys, business, { name: KEY_NAME }));
  const apiKey = nonEmpty(record?.["apiKey"]);
  if (apiKey === undefined) throw new LoginFailure("Provider returned no key");
  // The list masks the secret and a fresh key's inline copy is unreliable; the copy route is exact.
  const copied = object(await request(env, `${keys}/copy/${encodeURIComponent(apiKey)}`, business));
  const secret = nonEmpty(copied?.["secretKey"]);
  if (secret === undefined) throw new LoginFailure("Provider returned no secret");
  return `${apiKey}.${secret}`;
}

function parseToken(json: unknown): TokenExchange | undefined {
  const raw = object(json);
  const data = object(raw?.["data"]);
  const code = raw?.["code"];
  if (code !== 0 && code !== "0") return undefined;
  const accessToken = nonEmpty(object(data?.["zai"])?.["access_token"]);
  return accessToken === undefined
    ? undefined
    : { accessToken, refreshToken: "", expiresInSeconds: 0, raw: raw ?? {} };
}

/**
 * The host only accepts the desktop app's custom-scheme callback, which a terminal app cannot
 * register. The browser therefore fails to open it; the person pastes the address it tried (or the
 * bare code) back, which is the fallback the host's own flow ends in.
 */
export const zaiLogin: CodeLogin = {
  mode: "code",
  authorizeUrl: "https://chat.z.ai/api/oauth/authorize",
  tokenUrl: "https://zcode.z.ai/api/v1/oauth/token",
  clientId: "client_P8X5CMWmlaRO9gyO-KSqtg",
  redirect: "zcode://zai-auth/callback",
  listen: false,
  scopes: [],
  pkce: false,
  state: "random",
  tokenBody: "json",
  tokenFields: ({ code, state, redirect }) => ({
    provider: "zai",
    code,
    redirect_uri: redirect,
    state,
  }),
  parseToken,
  refreshes: false,
  acceptsBareCode: true,
  async complete(token, env) {
    return { secret: { type: "api-key", apiKey: await mintKey(token.accessToken, env) } };
  },
};
