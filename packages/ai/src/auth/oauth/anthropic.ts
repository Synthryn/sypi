/** Core Anthropic subscription sign-in for Claude Pro/Max accounts. */

import { createServer, type Server, type ServerResponse } from "node:http";
import type { AuthInteraction, OAuthAuth, OAuthCredential } from "../types.ts";
import { oauthError } from "./error.ts";
import { formatCallbackHost, getCallbackHost, isLoopbackRequestHost } from "./loopback.ts";
import { oauthErrorHtml, oauthSuccessHtml } from "./oauth-page.ts";
import { generatePKCE } from "./pkce.ts";

const CLIENT_ID = "9d1c250a-e61b-4d99-88ed-594dd1962f5e";
const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
const TOKEN_URL = "https://api.anthropic.com/v1/oauth/token";
const CALLBACK_PORT = 54545;
const CALLBACK_PATH = "/callback";
const REDIRECT_URI = `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const OAUTH_BETA = "oauth-2025-04-20";
const OAUTH_SCOPES =
  "org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload";

interface OAuthTokenResponse {
  readonly access_token?: unknown;
  readonly refresh_token?: unknown;
  readonly expires_in?: unknown;
}

interface CallbackResult {
  readonly code: string;
  readonly state: string;
}

interface CallbackServer {
  readonly waitForCode: () => Promise<CallbackResult | null>;
  readonly cancelWait: () => void;
  readonly close: () => void;
}

function sendHtml(response: ServerResponse, status: number, html: string): void {
  response.statusCode = status;
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  response.end(html);
}

function parseAuthorizationInput(input: string): { code?: string; state?: string } {
  const value = input.trim();
  if (value === "") return {};

  try {
    const url = new URL(value);
    return {
      code: url.searchParams.get("code") ?? undefined,
      state: url.searchParams.get("state") ?? undefined,
    };
  } catch {
    // A pasted authorization code is not a URL.
  }

  if (value.includes("#")) {
    const [code, state] = value.split("#", 2);
    return { code, state };
  }

  if (value.includes("code=")) {
    const params = new URLSearchParams(value);
    return {
      code: params.get("code") ?? undefined,
      state: params.get("state") ?? undefined,
    };
  }

  return { code: value };
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

function tokenCredential(
  response: OAuthTokenResponse,
  operation: "exchange" | "refresh",
  fallbackRefresh?: string,
): OAuthCredential {
  const access = typeof response.access_token === "string" ? response.access_token : undefined;
  const refresh =
    typeof response.refresh_token === "string" && response.refresh_token !== ""
      ? response.refresh_token
      : fallbackRefresh;
  const expiresIn =
    typeof response.expires_in === "number" &&
    Number.isFinite(response.expires_in) &&
    response.expires_in > 0
      ? response.expires_in
      : undefined;
  if (access === undefined || refresh === undefined || expiresIn === undefined) {
    throw oauthError(`Anthropic OAuth ${operation} response is missing token fields`);
  }
  return {
    type: "oauth",
    access,
    refresh,
    expires: Date.now() + Math.max(0, expiresIn - 300) * 1000,
  };
}

async function exchangeToken(
  body: Readonly<Record<string, string>>,
  operation: "exchange" | "refresh",
  signal?: AbortSignal,
  fallbackRefresh?: string,
): Promise<OAuthCredential> {
  let response: Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...(operation === "refresh" ? { "anthropic-beta": OAUTH_BETA } : {}),
      },
      body: JSON.stringify(body),
      signal: requestSignal(signal),
    });
  } catch (error) {
    if (signal?.aborted) throw new Error("Anthropic OAuth login cancelled", { cause: error });
    throw oauthError(`Anthropic OAuth ${operation} request failed`);
  }

  if (!response.ok) {
    await response.body?.cancel();
    throw oauthError(`Anthropic OAuth ${operation} failed`, response.status);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw oauthError(`Anthropic OAuth ${operation} returned invalid JSON`);
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw oauthError(`Anthropic OAuth ${operation} returned an invalid response`);
  }
  return tokenCredential(payload as OAuthTokenResponse, operation, fallbackRefresh);
}

function startCallbackServer(state: string, signal?: AbortSignal): Promise<CallbackServer> {
  if (signal?.aborted) return Promise.reject(new Error("Anthropic OAuth login cancelled"));

  const callbackHost = getCallbackHost();
  let server: Server;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let settled = false;
  let resolveCode: ((result: CallbackResult | null) => void) | undefined;
  let rejectCode: ((error: Error) => void) | undefined;
  const codePromise = new Promise<CallbackResult | null>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const close = (): void => {
    if (timeout !== undefined) clearTimeout(timeout);
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    server.close();
  };
  const finish = (
    result: { readonly code: CallbackResult | null } | { readonly error: Error },
  ): void => {
    if (settled) return;
    settled = true;
    close();
    if ("code" in result) resolveCode?.(result.code);
    else rejectCode?.(result.error);
  };

  server = createServer((request, response) => {
    void (async () => {
      const requestUrl = new URL(request.url ?? "/", `http://${formatCallbackHost(callbackHost)}`);
      if (request.method !== "GET" || requestUrl.pathname !== CALLBACK_PATH) {
        sendHtml(response, 404, oauthErrorHtml("Anthropic OAuth callback route not found."));
        return;
      }
      if (!isLoopbackRequestHost(request.headers.host)) {
        sendHtml(response, 403, oauthErrorHtml("Anthropic OAuth callback host not allowed."));
        return;
      }
      if (settled) {
        sendHtml(
          response,
          409,
          oauthErrorHtml("This Anthropic OAuth callback has already been used."),
        );
        return;
      }
      if (requestUrl.searchParams.has("error")) {
        sendHtml(response, 400, oauthErrorHtml("Anthropic authorization was denied."));
        finish({ error: oauthError("Anthropic authorization failed") });
        return;
      }
      const callbackState = requestUrl.searchParams.get("state");
      const code = requestUrl.searchParams.get("code");
      if (callbackState !== state) {
        sendHtml(response, 400, oauthErrorHtml("Anthropic OAuth state did not match."));
        return;
      }
      if (code === null || code === "") {
        sendHtml(response, 400, oauthErrorHtml("Anthropic returned no authorization code."));
        return;
      }
      sendHtml(
        response,
        200,
        oauthSuccessHtml("Anthropic sign-in received. Return to SyPi to finish setup."),
      );
      finish({ code: { code, state: callbackState } });
    })().catch((error: unknown) => {
      sendHtml(response, 502, oauthErrorHtml("Anthropic OAuth callback failed."));
      finish({ error: error instanceof Error ? error : new Error(String(error)) });
    });
  });

  return new Promise<CallbackServer>((resolve, reject) => {
    const onListenError = (error: Error): void => {
      server.removeListener("error", onListenError);
      reject(error);
    };
    server.once("error", onListenError);
    server.listen(CALLBACK_PORT, callbackHost, () => {
      server.removeListener("error", onListenError);
      onAbort = () => finish({ error: new Error("Anthropic OAuth login cancelled") });
      signal?.addEventListener("abort", onAbort, { once: true });
      timeout = setTimeout(
        () => finish({ error: new Error("Anthropic OAuth login timed out") }),
        LOGIN_TIMEOUT_MS,
      );
      resolve({
        waitForCode: () => codePromise,
        cancelWait: () => finish({ code: null }),
        close,
      });
    });
  });
}

async function loginAnthropic(interaction: AuthInteraction): Promise<OAuthCredential> {
  const { verifier, challenge } = await generatePKCE();
  const state = crypto.randomUUID();
  const authorizeUrl = new URL(AUTHORIZE_URL);
  authorizeUrl.search = new URLSearchParams({
    code: "true",
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: OAUTH_SCOPES,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  }).toString();

  let callback: CallbackServer | undefined;
  try {
    callback = await startCallbackServer(state, interaction.signal);
  } catch (error) {
    interaction.notify({
      type: "info",
      message: `anthropic: browser callback unavailable (${error instanceof Error ? error.message : String(error)}); paste the redirect URL below`,
    });
  }

  const manualAbort = new AbortController();
  const manual = interaction
    .prompt({
      type: "manual_code",
      message: "Complete Anthropic sign-in in your browser, then paste the redirect URL or code",
      placeholder: REDIRECT_URI,
      signal: manualAbort.signal,
    })
    .then((input) => ({ kind: "manual" as const, input }))
    .catch((error: unknown) => ({
      kind: "error" as const,
      error: error instanceof Error ? error : new Error(String(error)),
    }));

  interaction.notify({
    type: "auth_url",
    url: authorizeUrl.toString(),
    instructions:
      "Complete sign-in in your browser. If the browser cannot reach this machine, paste the final redirect URL or authorization code here.",
  });

  try {
    const callbackResult = callback?.waitForCode().then((result) => ({
      kind: "callback" as const,
      result,
    }));
    const winner =
      callbackResult === undefined ? await manual : await Promise.race([manual, callbackResult]);
    if (winner.kind === "error") throw winner.error;

    let code: string | undefined;
    let returnedState: string | undefined;
    if (winner.kind === "callback") {
      code = winner.result?.code;
      returnedState = winner.result?.state;
      manualAbort.abort();
    } else {
      callback?.cancelWait();
      const parsed = parseAuthorizationInput(winner.input);
      code = parsed.code;
      returnedState = parsed.state;
    }
    if (code === undefined || code === "") {
      throw new Error("Anthropic sign-in did not return an authorization code");
    }
    if (returnedState !== undefined && returnedState !== state) {
      throw new Error("Anthropic sign-in state did not match");
    }
    interaction.notify({ type: "progress", message: "Exchanging Anthropic sign-in code" });
    return await exchangeToken(
      {
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        code,
        state,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      },
      "exchange",
      interaction.signal,
    );
  } finally {
    manualAbort.abort();
    callback?.close();
  }
}

export const anthropicOAuth: OAuthAuth = {
  name: "Anthropic (Claude Pro/Max)",
  loginLabel: "Sign in with Claude Pro/Max",
  login: loginAnthropic,
  refresh: (credential, signal) =>
    exchangeToken(
      {
        grant_type: "refresh_token",
        client_id: CLIENT_ID,
        refresh_token: credential.refresh,
      },
      "refresh",
      signal,
      credential.refresh,
    ),
  async toAuth(credential) {
    return {
      apiKey: credential.access,
      headers: { Authorization: `Bearer ${credential.access}` },
    };
  },
};
