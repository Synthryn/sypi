import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type {
  CredentialBinding,
  CredentialRecord,
  CredentialSecret,
  CredentialStore,
} from "./credentials.ts";
import { exchangeFailure, HttpStatusError, LoginFailure } from "./login-failure.ts";

/** What a host's token endpoint yielded, before the login decides what to store. */
export interface TokenExchange {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresInSeconds: number;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface LoginEnv {
  readonly fetcher: typeof fetch;
  readonly signal: AbortSignal;
  readonly binding: CredentialBinding;
  readonly now: () => number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** What a finished login stores: the secret, and the account id when the host names one. */
interface LoginOutcome {
  readonly secret: CredentialSecret;
  readonly accountId?: string;
}

/** Authorization-code grant, received on a loopback port or pasted back by the person. */
export interface CodeLogin {
  readonly mode: "code";
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly redirect: string;
  /**
   * Listen on the redirect's loopback port. A custom-scheme redirect (an app URL a terminal
   * cannot register) never listens: the browser fails to open it, and the person pastes the
   * address it tried, or the bare code, back.
   */
  readonly listen: boolean;
  readonly scopes: readonly string[];
  readonly pkce: boolean;
  readonly state: "random" | "none";
  readonly authorizeParams?: Readonly<Record<string, string>>;
  /** Token request encoding; `json` hosts name their own fields through `tokenFields`. */
  readonly tokenBody: "form" | "json";
  readonly tokenFields?: (input: {
    code: string;
    state: string;
    redirect: string;
    verifier: string;
  }) => Record<string, string>;
  readonly parseToken: (json: unknown, now: number) => TokenExchange | undefined;
  /** A refresh_token grant keeps the account signed in; hosts that never rotate set false. */
  readonly refreshes: boolean;
  /** Hosts that bind the grant to its redirect want it repeated on refresh. */
  readonly refreshRedirect?: boolean;
  readonly acceptsBareCode?: boolean;
  readonly complete?: (token: TokenExchange, env: LoginEnv) => Promise<LoginOutcome>;
}

/** The person approves in the browser while the client polls the host for the grant. */
export interface PollLogin {
  readonly mode: "poll";
  readonly loginUrl: (input: { uuid: string; challenge: string }) => string;
  readonly pollUrl: (input: { uuid: string; verifier: string }) => string;
  readonly refreshUrl: string;
  readonly clientId: string;
  readonly parseGrant: (json: unknown, now: number) => TokenExchange | undefined;
  readonly parseRefresh: (
    json: unknown,
    previousRefresh: string,
    now: number,
  ) => TokenExchange | undefined;
}

export type BrowserLogin = CodeLogin | PollLogin;

interface BrowserChallenge {
  loginId: string;
  url: string;
  callbackListening: boolean;
}

interface Pending {
  readonly owner: string;
  readonly provider: string;
  readonly binding: CredentialBinding;
  readonly login: BrowserLogin;
  readonly verifier: string;
  readonly state: string;
  readonly uuid: string;
  readonly abort: AbortController;
  readonly timer: NodeJS.Timeout;
  expiresAt: number;
  completing: boolean;
  code?: string;
  server?: Server;
}

const LOGIN_MS = 5 * 60_000;
const REQUEST_MS = 30_000;
const MAX_BODY = 65_536;
const POLL = { attempts: 150, baseMs: 1000, maxMs: 10_000, factor: 1.2 } as const;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Expiry (ms since epoch) a JWT states, or undefined. */
export function jwtExpiry(token: string): number | undefined {
  try {
    const payload = token.split(".")[1];
    if (payload === undefined) return undefined;
    const exp = object(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")))?.["exp"];
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** Standard OAuth token response. A host that never rotates may omit the refresh token. */
export function parseOAuthToken(json: unknown): TokenExchange | undefined {
  const raw = object(json);
  const accessToken = raw?.["access_token"];
  const refreshToken = raw?.["refresh_token"];
  const expiresIn = raw?.["expires_in"];
  if (
    raw === undefined ||
    typeof accessToken !== "string" ||
    accessToken === "" ||
    typeof refreshToken !== "string" ||
    refreshToken === "" ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0 ||
    expiresIn > 31_536_000
  )
    return undefined;
  return { accessToken, refreshToken, expiresInSeconds: expiresIn, raw };
}

async function postJsonOrForm(
  env: Pick<LoginEnv, "fetcher" | "signal">,
  url: string,
  body: "form" | "json",
  fields: Record<string, string>,
): Promise<unknown> {
  const response = await env.fetcher(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.any([env.signal, AbortSignal.timeout(REQUEST_MS)]),
    headers: {
      accept: "application/json",
      "content-type": body === "json" ? "application/json" : "application/x-www-form-urlencoded",
    },
    body: body === "json" ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
  });
  if (!response.ok) throw new HttpStatusError(response.status);
  const text = await response.text();
  if (text.length > MAX_BODY) throw new Error("size");
  return JSON.parse(text);
}

/** `code`, optionally with the state it came back with, from a pasted URL, `code#state` or code. */
export function parsePasted(
  pasted: string,
  redirect: string,
): { code: string; state: string | undefined } {
  const text = pasted.trim();
  if (text.length > 16_384) throw new LoginFailure("Invalid authorization response");
  if (text.includes("://")) {
    const callback = new URL(text);
    const expected = new URL(redirect);
    if (
      callback.protocol !== expected.protocol ||
      callback.host !== expected.host ||
      callback.pathname !== expected.pathname
    )
      throw new LoginFailure("Invalid authorization state");
    return {
      code: callback.searchParams.get("code") ?? "",
      state: callback.searchParams.get("state") ?? undefined,
    };
  }
  const [code = "", state] = text.split("#");
  return { code, state };
}

/**
 * Browser sign-ins for plan providers whose grant a loopback or pasted code completes. Each host
 * is data (`BrowserLogin`); this class runs the flow, keeps pending logins per owner, and refreshes
 * what it stored. Failures carry a classification only, never token or code text.
 */
export class BrowserLogins {
  private readonly pending = new Map<string, Pending>();
  private readonly store: CredentialStore;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly logins: Readonly<Record<string, BrowserLogin>>;

  constructor(
    store: CredentialStore,
    logins: Readonly<Record<string, BrowserLogin>>,
    fetcher: typeof fetch,
    now: () => number,
    sleep: (ms: number, signal: AbortSignal) => Promise<void>,
  ) {
    this.store = store;
    this.logins = logins;
    this.fetcher = fetcher;
    this.now = now;
    this.sleep = sleep;
  }

  handles(provider: string): boolean {
    return Object.hasOwn(this.logins, provider);
  }

  has(loginId: string): boolean {
    return this.pending.has(loginId);
  }

  async begin(
    owner: string,
    provider: string,
    binding: CredentialBinding,
  ): Promise<BrowserChallenge> {
    const login = this.logins[provider];
    if (login === undefined) throw new Error("Unsupported subscription login");
    this.cancelOwner(owner);
    const loginId = randomUUID();
    const verifier = randomBytes(32).toString("base64url");
    const state =
      login.mode === "code" && login.state === "none" ? "" : randomBytes(24).toString("base64url");
    const timer = setTimeout(() => this.cancel(owner, loginId), LOGIN_MS);
    timer.unref();
    const entry: Pending = {
      owner,
      provider,
      binding,
      login,
      verifier,
      state,
      uuid: randomUUID(),
      abort: new AbortController(),
      timer,
      expiresAt: this.now() + LOGIN_MS,
      completing: false,
    };
    this.pending.set(loginId, entry);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    if (login.mode === "poll")
      return {
        loginId,
        url: login.loginUrl({ uuid: entry.uuid, challenge }),
        callbackListening: false,
      };
    const callbackListening = login.listen && (await this.listen(entry, login));
    const url = new URL(login.authorizeUrl);
    if (login.clientId !== undefined) url.searchParams.set("client_id", login.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", login.redirect);
    if (login.scopes.length > 0) url.searchParams.set("scope", login.scopes.join(" "));
    if (login.pkce) {
      url.searchParams.set("code_challenge", challenge);
      url.searchParams.set("code_challenge_method", "S256");
    }
    if (state !== "") url.searchParams.set("state", state);
    for (const [key, value] of Object.entries(login.authorizeParams ?? {}))
      url.searchParams.set(key, value);
    return { loginId, url: url.href, callbackListening };
  }

  private async listen(entry: Pending, login: CodeLogin): Promise<boolean> {
    const redirect = new URL(login.redirect);
    const server = createServer((request, response) => {
      let callback: URL;
      try {
        callback = new URL(request.url ?? "/", redirect.origin);
      } catch {
        response.writeHead(400, { "Content-Type": "text/plain" }).end("Invalid login callback");
        return;
      }
      if (
        request.method !== "GET" ||
        request.headers.host !== redirect.host ||
        callback.pathname !== redirect.pathname ||
        (entry.state !== "" && callback.searchParams.get("state") !== entry.state) ||
        !callback.searchParams.get("code")
      ) {
        response.writeHead(400, { "Content-Type": "text/plain" }).end("Invalid login callback");
        return;
      }
      entry.code = callback.searchParams.get("code") ?? "";
      response
        .writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" })
        .end("Return to SyPi and choose Finish login.");
      server.close();
    });
    server.requestTimeout = 5_000;
    server.headersTimeout = 5_000;
    const listening = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(Number(redirect.port), "127.0.0.1", () => resolve(true));
    });
    if (listening) entry.server = server;
    return listening;
  }

  async finish(owner: string, loginId: string, pasted: string): Promise<CredentialRecord> {
    const entry = this.pending.get(loginId);
    if (!entry || entry.owner !== owner || entry.completing || entry.expiresAt <= this.now())
      throw new LoginFailure("Login expired or unavailable; start sign-in again");
    const { login } = entry;
    // A malformed or forged callback is refused without consuming the login, so the person can retry.
    const code = login.mode === "code" ? this.codeOf(entry, login, pasted) : "";
    entry.completing = true;
    try {
      const env: LoginEnv = {
        fetcher: this.fetcher,
        signal: entry.abort.signal,
        binding: entry.binding,
        now: this.now,
        sleep: this.sleep,
      };
      const outcome =
        login.mode === "poll"
          ? await this.poll(entry, login, env)
          : await this.exchange(entry, login, code, env);
      if (entry.expiresAt <= this.now()) throw new Error("Login cancelled or expired");
      return this.store.save(
        outcome.accountId === undefined
          ? entry.binding
          : { ...entry.binding, accountId: outcome.accountId },
        outcome.secret,
      );
    } finally {
      this.cancel(owner, loginId);
    }
  }

  /** The authorization code from the loopback callback or the pasted text; the state must match. */
  private codeOf(entry: Pending, login: CodeLogin, pasted: string): string {
    let code = entry.code;
    if (pasted.trim() !== "") {
      const parsed = parsePasted(pasted, login.redirect);
      const bare = !pasted.includes("://") && !pasted.includes("#");
      if (entry.state !== "" && parsed.state !== entry.state && !(bare && login.acceptsBareCode))
        throw new LoginFailure("Paste the complete callback URL or code#state");
      code = parsed.code;
    }
    if (!code) throw new LoginFailure("Complete browser login or paste the callback URL or code");
    return code;
  }

  private async exchange(
    entry: Pending,
    login: CodeLogin,
    code: string,
    env: LoginEnv,
  ): Promise<LoginOutcome> {
    // Consume before exchange: the same code cannot be submitted twice.
    entry.server?.close();
    try {
      const fields =
        login.tokenFields?.({
          code,
          state: entry.state,
          redirect: login.redirect,
          verifier: entry.verifier,
        }) ??
        Object.fromEntries(
          Object.entries({
            grant_type: "authorization_code",
            code,
            client_id: login.clientId,
            client_secret: login.clientSecret,
            redirect_uri: login.redirect,
            code_verifier: login.pkce ? entry.verifier : undefined,
          }).filter((pair): pair is [string, string] => pair[1] !== undefined),
        );
      const token = login.parseToken(
        await postJsonOrForm(env, login.tokenUrl, login.tokenBody, fields),
        this.now(),
      );
      if (token === undefined) throw new Error("shape");
      return (
        (await login.complete?.(token, env)) ?? {
          secret: {
            type: "oauth",
            accessToken: token.accessToken,
            refreshToken: token.refreshToken,
            expiresAt: this.now() + token.expiresInSeconds * 1000,
          },
        }
      );
    } catch (error) {
      if (entry.abort.signal.aborted)
        throw new Error("Login cancelled or expired", { cause: error });
      if (error instanceof LoginFailure) throw error;
      throw exchangeFailure(error);
    }
  }

  private async poll(entry: Pending, login: PollLogin, env: LoginEnv): Promise<LoginOutcome> {
    let delay: number = POLL.baseMs;
    let failures = 0;
    for (let attempt = 0; attempt < POLL.attempts; attempt++) {
      await this.sleep(delay, env.signal).catch(() => {
        throw new Error("Login cancelled or expired");
      });
      let response: Response;
      try {
        response = await this.fetcher(
          login.pollUrl({ uuid: entry.uuid, verifier: entry.verifier }),
          {
            redirect: "manual",
            signal: AbortSignal.any([env.signal, AbortSignal.timeout(REQUEST_MS)]),
          },
        );
      } catch {
        if (env.signal.aborted) throw new Error("Login cancelled or expired");
        if (++failures >= 3) throw exchangeFailure(new TypeError("network"));
        continue;
      }
      if (response.status === 404) {
        failures = 0;
        delay = Math.min(delay * POLL.factor, POLL.maxMs);
        await response.body?.cancel();
        continue;
      }
      if (!response.ok) throw exchangeFailure(new HttpStatusError(response.status));
      const text = await response.text();
      const token =
        text.length > MAX_BODY ? undefined : login.parseGrant(JSON.parse(text), this.now());
      if (token === undefined) throw exchangeFailure(new Error("shape"));
      return {
        secret: {
          type: "oauth",
          accessToken: token.accessToken,
          refreshToken: token.refreshToken,
          expiresAt: this.now() + token.expiresInSeconds * 1000,
        },
      };
    }
    throw new Error("Login cancelled or expired");
  }

  /** Renews an oauth credential of a provider this class signs in; others are returned as stored. */
  async refresh(id: string, record: CredentialRecord): Promise<CredentialRecord> {
    const login = this.logins[record.binding.provider];
    if (record.secret.type !== "oauth" || login === undefined) return record;
    if (login.mode === "code" && !login.refreshes) return record;
    const previous = record.secret.refreshToken;
    const env = { fetcher: this.fetcher, signal: AbortSignal.timeout(REQUEST_MS) };
    try {
      const token =
        login.mode === "code"
          ? parseRefresh(
              await postJsonOrForm(env, login.tokenUrl, "form", {
                grant_type: "refresh_token",
                refresh_token: previous,
                ...(login.refreshRedirect === true ? { redirect_uri: login.redirect } : {}),
                ...(login.clientId === undefined ? {} : { client_id: login.clientId }),
                ...(login.clientSecret === undefined ? {} : { client_secret: login.clientSecret }),
              }),
              previous,
            )
          : login.parseRefresh(
              await postJsonOrForm(env, login.refreshUrl, "json", {
                grant_type: "refresh_token",
                client_id: login.clientId,
                refresh_token: previous,
              }),
              previous,
              this.now(),
            );
      if (token === undefined) throw new Error("shape");
      return this.store.rotate(id, record.revision, {
        type: "oauth",
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        expiresAt: this.now() + token.expiresInSeconds * 1000,
      });
    } catch (error) {
      throw exchangeFailure(error);
    }
  }

  cancel(owner: string, loginId: string): void {
    const entry = this.pending.get(loginId);
    if (!entry || entry.owner !== owner) return;
    entry.expiresAt = 0;
    entry.abort.abort();
    clearTimeout(entry.timer);
    entry.server?.close();
    this.pending.delete(loginId);
  }

  cancelOwner(owner: string): void {
    for (const [id, entry] of this.pending) if (entry.owner === owner) this.cancel(owner, id);
  }

  /** Fences logins pending for a provider whose account is being removed. */
  cancelProvider(provider: string): void {
    for (const [id, entry] of this.pending)
      if (entry.provider === provider) this.cancel(entry.owner, id);
  }

  close(): void {
    for (const [id, entry] of this.pending) this.cancel(entry.owner, id);
  }
}

/** A refresh answer may omit the refresh token (the old one stands) and the new lifetime. */
function parseRefresh(json: unknown, previous: string): TokenExchange | undefined {
  const raw = object(json);
  const accessToken = raw?.["access_token"];
  const refreshToken = raw?.["refresh_token"];
  const expiresIn = raw?.["expires_in"];
  if (
    raw === undefined ||
    typeof accessToken !== "string" ||
    accessToken === "" ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0
  )
    return undefined;
  return {
    accessToken,
    refreshToken: typeof refreshToken === "string" && refreshToken !== "" ? refreshToken : previous,
    expiresInSeconds: expiresIn,
    raw,
  };
}
