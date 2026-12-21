import { isRecord, parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import { openaiDeviceLogin, openaiSubscription } from "../openai/subscription.ts";
import {
  BROWSER_LOGINS,
  SUBSCRIPTIONS,
  deviceFlowOf,
  isDeviceLogin,
  type DeviceLoginProvider,
} from "../registry.ts";
import { BrowserLogins } from "./browser-login.ts";
import { exchangeFailure, HttpStatusError, LoginFailure } from "./login-failure.ts";
import { splitRouteOptions } from "./native-provider.ts";
import {
  DeviceFlowError,
  pollDeviceToken,
  refreshDeviceToken,
  startDeviceFlow,
  type DeviceChallenge,
} from "./device-flow.ts";
import {
  KiroAuthError,
  beginKiroLogin,
  decodeKiroLogin,
  encodeKiroLogin,
  pollKiroLogin,
  refreshKiroCredential,
  withKiroProfile,
  type KiroLoginMethod,
  type KiroLoginState,
} from "../kiro/login.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  type CredentialStore,
  type CredentialBinding,
  type CredentialRecord,
  type CredentialSecret,
  type OAuthProvider,
} from "./credentials.ts";

interface Strategy {
  authorize: string;
  token: string;
  clientId: string;
  redirect: string;
  scopes: string;
}
const STRATEGIES: Partial<Record<OAuthProvider, Strategy>> = {
  anthropic: SUBSCRIPTIONS.anthropic.oauth,
  "openai-codex": SUBSCRIPTIONS["openai-codex"].oauth,
};
interface Login {
  owner: string;
  provider: string;
  binding: CredentialBinding;
  verifier: string;
  state: string;
  expiresAt: number;
  abort: AbortController;
  completing?: boolean;
  code?: string;
  device?: DeviceChallenge;
  /** A Kiro sign-in in progress: what the next poll needs. */
  kiro?: KiroLoginState;
  /** A one-year token login: its own scopes, redirect and token request, and no refresh token. */
  longLived?: boolean;
  server?: Server;
  timer: NodeJS.Timeout;
}
export interface LoginChallenge {
  loginId: string;
  url: string;
  callbackListening: boolean;
  /** Set for a device login: the code the person enters at `url`. */
  userCode?: string;
}
interface AuthAccount {
  id: string;
  provider: string;
  accountId: string;
  model: string;
  billing: "subscription" | "API billing";
  /** The remote origin the person confirmed for this account, when it has one. */
  confirmed?: string;
}
/** What the person can act on after a device-flow failure: the step and why, never a body or token. */
function deviceFailure(step: string, error: unknown): LoginFailure {
  const why =
    error instanceof DeviceFlowError
      ? {
          request: "the provider could not be reached or refused the request",
          denied: "the sign-in was denied",
          expired: "the code expired",
          malformed: "unexpected response",
          cancelled: "cancelled",
          entitlement: "an active subscription is required",
        }[error.kind]
      : "unexpected response";
  return new LoginFailure(`${step} (${why}); login again`, { cause: error });
}

const loginCancelled = () => new Error("Login cancelled or expired");
const KIRO_METHODS: readonly string[] = ["builder", "google", "github", "idc"];

/** What the person can act on after a Kiro failure: the step and why, never a body or token. */
function kiroFailure(step: string, error: unknown): LoginFailure {
  if (error instanceof KiroAuthError && error.kind === "cancelled")
    return new LoginFailure("Login cancelled or expired", { cause: error });
  const why = error instanceof KiroAuthError ? error.message : "unexpected response";
  return new LoginFailure(`${step} (${why}); login again`, { cause: error });
}

export class ProviderAuth {
  private readonly logins = new Map<string, Login>();
  private readonly refreshes = new Map<string, Promise<CredentialRecord>>();
  private readonly browser: BrowserLogins;
  readonly store: CredentialStore;
  private readonly fetcher: typeof fetch;
  private readonly clock: () => number;
  private readonly strategies: Partial<Record<OAuthProvider, Strategy>>;
  private readonly sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  constructor(
    store: CredentialStore,
    fetcher: typeof fetch = fetch,
    clock: () => number = Date.now,
    strategies: Partial<Record<OAuthProvider, Strategy>> = STRATEGIES,
    sleep: (milliseconds: number, signal: AbortSignal) => Promise<void> = pause,
  ) {
    this.store = store;
    this.fetcher = fetcher;
    this.clock = clock;
    this.strategies = strategies;
    this.sleep = sleep;
    this.browser = new BrowserLogins(store, BROWSER_LOGINS, fetcher, clock, sleep);
  }
  private strategyOf(provider: string): Strategy {
    const strategy = this.strategies[provider as OAuthProvider];
    if (!strategy) throw new Error("Unsupported subscription login");
    return strategy;
  }
  private loginStrategy(login: Login): Strategy {
    return login.longLived ? SUBSCRIPTIONS.anthropic.longLived : this.strategyOf(login.provider);
  }
  accounts(): AuthAccount[] {
    return this.store.records().map(({ id, binding, secret }) => {
      const route = splitRouteOptions(binding.optionsJson).route;
      const confirmed = isRecord(route) ? route["confirm"] : undefined;
      return {
        id,
        provider: binding.provider,
        accountId: binding.accountId,
        model: binding.model,
        // An agent account holds no secret of SyPi's: its subscription is the agent's own sign-in.
        billing: secret.type === "oauth" || binding.kind === "acp" ? "subscription" : "API billing",
        ...(typeof confirmed === "string" && confirmed !== "" ? { confirmed } : {}),
      };
    });
  }
  async begin(
    owner: string,
    provider: string,
    binding: CredentialBinding,
    method?: "device" | "long-lived" | "builder" | "google" | "github" | "idc",
  ): Promise<LoginChallenge> {
    if (this.browser.handles(provider)) return this.browser.begin(owner, provider, binding);
    if (provider === "kiro") return this.beginKiro(owner, binding, method);
    if (method === "device" && provider === "openai-codex")
      return this.beginCodexDevice(owner, binding);
    if (isDeviceLogin(provider)) return this.beginDevice(owner, provider, binding);
    if (provider !== "anthropic" && provider !== "openai-codex")
      throw new Error("Unsupported subscription login");
    const longLived = method === "long-lived";
    if (longLived && provider !== "anthropic") throw new Error("Unsupported subscription login");
    this.cancelOwner(owner);
    const strategy = longLived ? SUBSCRIPTIONS.anthropic.longLived : this.strategyOf(provider);
    const loginId = randomUUID();
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(32).toString("base64url");
    const timer = setTimeout(() => this.cancel(owner, loginId), 5 * 60_000);
    timer.unref();
    const login: Login = {
      owner,
      provider,
      binding,
      verifier,
      state,
      expiresAt: this.clock() + 5 * 60_000,
      abort: new AbortController(),
      ...(longLived ? { longLived } : {}),
      timer,
    };
    this.logins.set(loginId, login);
    let callbackListening = false;
    if (provider === "openai-codex") {
      const redirect = new URL(strategy.redirect);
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
          callback.searchParams.get("state") !== state ||
          !callback.searchParams.get("code")
        ) {
          response.writeHead(400, { "Content-Type": "text/plain" }).end("Invalid login callback");
          return;
        }
        login.code = callback.searchParams.get("code") ?? "";
        response
          .writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" })
          .end("Return to SyPi and choose Finish login.");
        server.close();
      });
      server.requestTimeout = 5_000;
      server.headersTimeout = 5_000;
      callbackListening = await new Promise<boolean>((resolve) => {
        server.once("error", () => resolve(false));
        server.listen(Number(redirect.port), "127.0.0.1", () => resolve(true));
      });
      if (callbackListening) {
        login.server = server;
        if (login.expiresAt <= this.clock()) {
          server.close();
          throw new Error("Login cancelled or expired");
        }
      }
    }
    const url = new URL(strategy.authorize);
    url.searchParams.set("client_id", strategy.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", strategy.redirect);
    url.searchParams.set("scope", strategy.scopes);
    url.searchParams.set(
      "code_challenge",
      createHash("sha256").update(verifier).digest("base64url"),
    );
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    const definition = SUBSCRIPTIONS[provider];
    for (const [key, value] of Object.entries(definition.authorizeParams))
      url.searchParams.set(key, value);
    return { loginId, url: url.href, callbackListening };
  }
  async finish(owner: string, loginId: string, pasted: string): Promise<CredentialRecord> {
    if (this.browser.has(loginId)) return this.browser.finish(owner, loginId, pasted);
    const login = this.logins.get(loginId);
    if (!login || login.owner !== owner || login.completing || login.expiresAt <= this.clock())
      throw new LoginFailure("Login expired or unavailable; start sign-in again");
    if (login.kiro) return this.finishKiro(owner, loginId, login, login.kiro);
    if (login.device && login.provider === "openai-codex")
      return this.finishCodexDevice(owner, loginId, login, login.device);
    if (login.device && isDeviceLogin(login.provider))
      return this.finishDevice(owner, loginId, login, login.provider, login.device);
    let code = login.code;
    if (pasted) {
      if (pasted.length > 16_384) throw new LoginFailure("Invalid authorization response");
      if (pasted.includes("://")) {
        const callback = new URL(pasted);
        const redirect = new URL(this.loginStrategy(login).redirect);
        if (
          callback.origin !== redirect.origin ||
          callback.pathname !== redirect.pathname ||
          callback.searchParams.get("state") !== login.state
        )
          throw new LoginFailure("Invalid authorization state");
        code = callback.searchParams.get("code") ?? undefined;
      } else {
        const [value, state] = pasted.split("#");
        if (state !== login.state)
          throw new LoginFailure("Paste the complete code#state or callback URL");
        code = value;
      }
    }
    if (!code)
      throw new LoginFailure("Complete browser login or paste the callback URL/code#state");
    // Consume before exchange: the same code cannot be submitted twice.
    login.completing = true;
    login.server?.close();
    try {
      const strategy = this.loginStrategy(login);
      const token = await this.token(
        login.provider,
        {
          grant_type: "authorization_code",
          code,
          client_id: strategy.clientId,
          redirect_uri: strategy.redirect,
          code_verifier: login.verifier,
          ...(login.provider === "anthropic" ? { state: login.state } : {}),
          ...(login.longLived
            ? { expires_in: String(SUBSCRIPTIONS.anthropic.longLived.expiresInSeconds) }
            : {}),
        },
        undefined,
        login.abort.signal,
        strategy.token,
      );
      if (login.expiresAt <= this.clock()) throw new Error("Login cancelled or expired");
      const binding =
        login.provider === "openai-codex"
          ? { ...login.binding, accountId: codexAccountId(token.idToken) }
          : login.binding;
      return this.store.save(binding, token.secret);
    } finally {
      this.cancel(owner, loginId);
    }
  }
  /** ChatGPT's own device flow: it is not RFC 8628, a code is exchanged once the person approves. */
  private async beginCodexDevice(
    owner: string,
    binding: CredentialBinding,
  ): Promise<LoginChallenge> {
    this.cancelOwner(owner);
    const abort = new AbortController();
    let device: DeviceChallenge;
    try {
      const json = await this.codexJson(
        openaiDeviceLogin.userCode,
        { client_id: openaiSubscription.oauth.clientId },
        abort.signal,
      );
      const authId = json["device_auth_id"];
      const userCode = json["user_code"];
      const interval = Number(json["interval"]);
      if (
        typeof authId !== "string" ||
        typeof userCode !== "string" ||
        authId === "" ||
        userCode === ""
      )
        throw new DeviceFlowError("malformed");
      device = {
        deviceCode: authId,
        userCode,
        verificationUrl: openaiDeviceLogin.verify,
        intervalSeconds: Number.isFinite(interval) && interval > 0 ? interval : 5,
        expiresInSeconds: 15 * 60,
      };
    } catch (error) {
      throw deviceFailure("Provider login could not start", error);
    }
    const loginId = randomUUID();
    const timer = setTimeout(() => this.cancel(owner, loginId), device.expiresInSeconds * 1000);
    timer.unref();
    this.logins.set(loginId, {
      owner,
      provider: "openai-codex",
      binding,
      verifier: "",
      state: "",
      expiresAt: this.clock() + device.expiresInSeconds * 1000,
      abort,
      device,
      timer,
    });
    return {
      loginId,
      url: device.verificationUrl,
      callbackListening: false,
      userCode: device.userCode,
    };
  }
  /** One JSON POST to ChatGPT's device endpoints; the status is returned so polling can read "pending". */
  private async codexJson(
    url: string,
    body: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      });
    } catch {
      throw new DeviceFlowError(signal.aborted ? "cancelled" : "request");
    }
    // 403 and 404 mean the person has not approved the code yet.
    if (response.status === 403 || response.status === 404) return { pending: true };
    if (!response.ok) throw new DeviceFlowError("request");
    try {
      const text = await response.text();
      if (text.length > 65_536) throw new Error("size");
      return parseJsonObject(text, "device response");
    } catch {
      throw new DeviceFlowError("malformed");
    }
  }
  private async finishCodexDevice(
    owner: string,
    loginId: string,
    login: Login,
    device: DeviceChallenge,
  ): Promise<CredentialRecord> {
    login.completing = true;
    try {
      const deadline = login.expiresAt;
      let interval = device.intervalSeconds;
      let approved: Record<string, unknown> | undefined;
      while (approved === undefined && this.clock() < deadline) {
        await this.sleep(interval * 1000, login.abort.signal);
        if (login.abort.signal.aborted) throw new Error("Login cancelled or expired");
        const json = await this.codexJson(
          openaiDeviceLogin.token,
          { device_auth_id: device.deviceCode, user_code: device.userCode },
          login.abort.signal,
        ).catch((error: unknown) => {
          throw error instanceof DeviceFlowError && error.kind === "cancelled"
            ? new Error("Login cancelled or expired")
            : deviceFailure("Provider login failed", error);
        });
        if (json["pending"] !== true) approved = json;
        interval = Math.max(interval, 1);
      }
      const code = approved?.["authorization_code"];
      const verifier = approved?.["code_verifier"];
      if (
        typeof code !== "string" ||
        typeof verifier !== "string" ||
        code === "" ||
        verifier === ""
      )
        throw new LoginFailure("Provider login failed (the code expired); login again");
      const token = await this.token(
        "openai-codex",
        {
          grant_type: "authorization_code",
          code,
          client_id: openaiSubscription.oauth.clientId,
          redirect_uri: openaiDeviceLogin.redirect,
          code_verifier: verifier,
        },
        undefined,
        login.abort.signal,
      );
      if (login.expiresAt <= this.clock()) throw new Error("Login cancelled or expired");
      return this.store.save(
        { ...login.binding, accountId: codexAccountId(token.idToken) },
        token.secret,
      );
    } finally {
      this.cancel(owner, loginId);
    }
  }
  private async beginDevice(
    owner: string,
    provider: DeviceLoginProvider,
    binding: CredentialBinding,
  ): Promise<LoginChallenge> {
    this.cancelOwner(owner);
    const abort = new AbortController();
    // The flow may depend on the account's own settings; a bad setting is the caller's to hear about.
    const flow = deviceFlowOf(provider, binding);
    let device: DeviceChallenge;
    try {
      device = await startDeviceFlow(flow, this.fetcher, abort.signal);
    } catch (error) {
      throw deviceFailure("Provider login could not start", error);
    }
    const loginId = randomUUID();
    const timer = setTimeout(() => this.cancel(owner, loginId), device.expiresInSeconds * 1000);
    timer.unref();
    this.logins.set(loginId, {
      owner,
      provider,
      binding,
      verifier: "",
      state: "",
      expiresAt: this.clock() + device.expiresInSeconds * 1000,
      abort,
      device,
      timer,
    });
    return {
      loginId,
      url: device.verificationUrl,
      callbackListening: false,
      userCode: device.userCode,
    };
  }
  /** Waits for the person to approve the code, then stores the token like any subscription login. */
  private async finishDevice(
    owner: string,
    loginId: string,
    login: Login,
    provider: DeviceLoginProvider,
    device: DeviceChallenge,
  ): Promise<CredentialRecord> {
    login.completing = true;
    try {
      const flow = deviceFlowOf(provider, login.binding);
      const approved = await pollDeviceToken({
        flow,
        challenge: device,
        fetcher: this.fetcher,
        clock: this.clock,
        sleep: this.sleep,
        signal: login.abort.signal,
      }).catch((error: unknown) => {
        throw error instanceof DeviceFlowError && error.kind === "cancelled"
          ? new Error("Login cancelled or expired")
          : deviceFailure("Provider login failed", error);
      });
      const token =
        flow.mint === undefined
          ? approved
          : await flow
              .mint(approved.accessToken, this.fetcher, login.abort.signal)
              .catch((error: unknown) => {
                throw error instanceof DeviceFlowError && error.kind === "cancelled"
                  ? new Error("Login cancelled or expired")
                  : deviceFailure("Provider login failed", error);
              });
      if (login.expiresAt <= this.clock()) throw new Error("Login cancelled or expired");
      return this.store.save(login.binding, {
        type: "oauth",
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        expiresAt: this.clock() + token.expiresInSeconds * 1000,
      });
    } finally {
      this.cancel(owner, loginId);
    }
  }
  private async beginKiro(
    owner: string,
    binding: CredentialBinding,
    method: string | undefined,
  ): Promise<LoginChallenge> {
    if (method === undefined || !KIRO_METHODS.includes(method))
      throw new LoginFailure(
        "Choose a Kiro sign-in method: Builder ID, Google, GitHub or IAM Identity Center",
      );
    const kind = method as KiroLoginMethod;
    let startUrl: string | undefined;
    let region: string | undefined;
    if (kind === "idc") {
      const options = parseJsonObject(
        splitRouteOptions(binding.optionsJson).rest ?? "{}",
        "Provider options",
      );
      startUrl = typeof options["startUrl"] === "string" ? options["startUrl"] : undefined;
      region = typeof options["idcRegion"] === "string" ? options["idcRegion"] : undefined;
      if (!startUrl || !region)
        throw new LoginFailure(
          "IAM Identity Center sign-in needs startUrl and idcRegion in the account's provider options",
        );
    }
    this.cancelOwner(owner);
    const abort = new AbortController();
    const started = await beginKiroLogin(
      {
        method: kind,
        ...(startUrl === undefined ? {} : { startUrl }),
        ...(region === undefined ? {} : { region }),
      },
      { fetch: this.fetcher, signal: abort.signal, now: this.clock },
    ).catch((error: unknown) => {
      throw kiroFailure("Kiro login could not start", error);
    });
    const loginId = randomUUID();
    const lifetime = started.challenge.expiresInSeconds * 1000;
    const timer = setTimeout(() => this.cancel(owner, loginId), lifetime);
    timer.unref();
    this.logins.set(loginId, {
      owner,
      provider: "kiro",
      binding,
      verifier: "",
      state: "",
      expiresAt: this.clock() + lifetime,
      abort,
      kiro: started.state,
      timer,
    });
    return {
      loginId,
      url: started.challenge.url,
      callbackListening: false,
      userCode: started.challenge.code,
    };
  }
  /** Polls until the person approves the code, picks the first profile, and stores the credential. */
  private async finishKiro(
    owner: string,
    loginId: string,
    login: Login,
    first: KiroLoginState,
  ): Promise<CredentialRecord> {
    login.completing = true;
    const deps = { fetch: this.fetcher, signal: login.abort.signal, now: this.clock };
    try {
      let state = first;
      for (;;) {
        if (login.expiresAt <= this.clock()) throw loginCancelled();
        await this.sleep(state.intervalSeconds * 1000, login.abort.signal);
        if (login.abort.signal.aborted) throw loginCancelled();
        const result = await pollKiroLogin(state, deps).catch((error: unknown) => {
          throw kiroFailure("Kiro login failed", error);
        });
        if (result.status === "pending") {
          state = { ...state, intervalSeconds: result.intervalSeconds };
          continue;
        }
        let credential = result.credential;
        if (!credential.profileArn && result.profiles.length > 1)
          credential = withKiroProfile(
            credential,
            result.profiles[0] as (typeof result.profiles)[number],
          );
        if (login.expiresAt <= this.clock()) throw loginCancelled();
        return this.store.save(login.binding, {
          type: "oauth",
          accessToken: encodeKiroLogin(credential),
          refreshToken: "",
          expiresAt: credential.expiresAt,
        });
      }
    } catch (error) {
      if (login.abort.signal.aborted) throw loginCancelled();
      throw error;
    } finally {
      this.cancel(owner, loginId);
    }
  }
  private refreshKiro(id: string, record: CredentialRecord): Promise<CredentialRecord> {
    if (record.secret.type !== "oauth") return Promise.resolve(record);
    const stored = record.secret.accessToken;
    const promise = Promise.resolve()
      .then(() =>
        refreshKiroCredential(decodeKiroLogin(stored), { fetch: this.fetcher, now: this.clock }),
      )
      .catch((error: unknown) => {
        if (error instanceof KiroAuthError && (error.definitive || error.kind === "malformed"))
          throw new LoginFailure("Kiro session is no longer valid; sign in again", {
            cause: error,
          });
        throw kiroFailure("Kiro token refresh failed", error);
      })
      .then((renewed) => {
        try {
          return this.store.rotate(id, record.revision, {
            type: "oauth",
            accessToken: encodeKiroLogin(renewed),
            refreshToken: "",
            expiresAt: renewed.expiresAt,
          });
        } catch {
          throw new Error(
            "Refreshed Kiro token could not be stored; login again (details withheld)",
          );
        }
      })
      .finally(() => this.refreshes.delete(id));
    this.refreshes.set(id, promise);
    return promise;
  }
  private refreshDevice(
    id: string,
    record: CredentialRecord,
    provider: DeviceLoginProvider,
  ): Promise<CredentialRecord> {
    const flow = deviceFlowOf(provider, record.binding);
    // A host that never rotates tokens has nothing to refresh: the same token stands until revoked.
    if (record.secret.type !== "oauth" || !flow.refreshes) return Promise.resolve(record);
    const stale = record.secret.refreshToken;
    const promise = refreshDeviceToken(flow, stale, this.fetcher)
      .catch((error: unknown) => {
        throw deviceFailure("Provider token exchange failed", error);
      })
      .then((token) => {
        try {
          return this.store.rotate(id, record.revision, {
            type: "oauth",
            accessToken: token.accessToken,
            refreshToken: token.refreshToken,
            expiresAt: this.clock() + token.expiresInSeconds * 1000,
          });
        } catch {
          throw new Error(
            "Refreshed provider token could not be stored; login again (details withheld)",
          );
        }
      })
      .finally(() => this.refreshes.delete(id));
    this.refreshes.set(id, promise);
    return promise;
  }
  cancel(owner: string, loginId: string): void {
    this.browser.cancel(owner, loginId);
    const login = this.logins.get(loginId);
    if (!login || login.owner !== owner) return;
    login.expiresAt = 0;
    login.abort.abort();
    clearTimeout(login.timer);
    login.server?.close();
    this.logins.delete(loginId);
  }
  cancelOwner(owner: string): void {
    this.browser.cancelOwner(owner);
    for (const [id, login] of this.logins) if (login.owner === owner) this.cancel(owner, id);
  }
  close(): void {
    this.browser.close();
    for (const [id, login] of this.logins) this.cancel(login.owner, id);
  }
  logout(id: string): void {
    const record = this.store.records().find((entry) => entry.id === id);
    if (record) {
      this.browser.cancelProvider(record.binding.provider);
      // The account claim is unknown until exchange, so fence pending logins for this provider.
      for (const [loginId, login] of this.logins)
        if (login.provider === record.binding.provider) this.cancel(login.owner, loginId);
    }
    this.store.logout(id);
  }
  async credential(id: string, rejectedToken?: string): Promise<CredentialRecord> {
    const record = this.store.get(id);
    if (record.secret.type !== "oauth") return record;
    if (rejectedToken !== undefined && record.secret.accessToken !== rejectedToken) return record;
    if (rejectedToken === undefined && record.secret.expiresAt > this.clock() + 60_000)
      return record;
    const pending = this.refreshes.get(id);
    if (pending) return pending;
    const provider = record.binding.provider;
    if (this.browser.handles(provider)) {
      const renewed = this.browser.refresh(id, record).finally(() => this.refreshes.delete(id));
      this.refreshes.set(id, renewed);
      return renewed;
    }
    if (provider === "kiro") return this.refreshKiro(id, record);
    if (isDeviceLogin(provider)) return this.refreshDevice(id, record, provider);
    if (provider !== "anthropic" && provider !== "openai-codex")
      throw new Error("Unsupported credential refresh");
    if (record.secret.refreshToken === "")
      throw new Error("This one-year sign-in cannot refresh; sign in again");
    const promise = this.token(
      provider,
      {
        grant_type: "refresh_token",
        refresh_token: record.secret.refreshToken,
        client_id: this.strategyOf(provider).clientId,
      },
      record.secret.refreshToken,
    )
      .then((token) => this.store.rotate(id, record.revision, token.secret))
      .finally(() => this.refreshes.delete(id));
    this.refreshes.set(id, promise);
    return promise;
  }
  private async token(
    provider: string,
    fields: Record<string, string>,
    previousRefresh?: string,
    signal?: AbortSignal,
    endpoint?: string,
  ): Promise<{ secret: CredentialSecret; idToken?: string }> {
    try {
      const anthropic = provider === "anthropic";
      const response = await this.fetcher(endpoint ?? this.strategyOf(provider).token, {
        method: "POST",
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000),
        headers: {
          "Content-Type": anthropic ? "application/json" : "application/x-www-form-urlencoded",
        },
        body: anthropic ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
      });
      if (!response.ok) throw new HttpStatusError(response.status);
      const raw = await response.text();
      if (raw.length > 65_536) throw new Error("size");
      const token = parseJsonObject(raw, "token response");
      const accessToken = token["access_token"];
      // Only the one-year grant (it names `endpoint`) comes back without a refresh token.
      const refreshToken = token["refresh_token"] ?? previousRefresh ?? (endpoint ? "" : undefined);
      const expiresIn = token["expires_in"];
      if (
        typeof accessToken !== "string" ||
        !accessToken ||
        typeof refreshToken !== "string" ||
        (!refreshToken && !endpoint) ||
        typeof expiresIn !== "number" ||
        !Number.isSafeInteger(expiresIn) ||
        expiresIn <= 0 ||
        expiresIn > 31_536_000
      )
        throw new Error("shape");
      return {
        secret: {
          type: "oauth",
          accessToken,
          refreshToken,
          expiresAt: this.clock() + expiresIn * 1000,
        },
        ...(typeof token["id_token"] === "string" ? { idToken: token["id_token"] } : {}),
      };
    } catch (error) {
      throw exchangeFailure(error);
    }
  }
}
function codexAccountId(idToken: string | undefined): string {
  try {
    if (!idToken || idToken.length > 32_768) throw new Error("token");
    const payload = idToken.split(".")[1];
    if (!payload) throw new Error("token");
    const claims = parseJsonObject(
      Buffer.from(payload, "base64url").toString("utf8"),
      "identity token claims",
    );
    const auth = claims[openaiSubscription.accountNamespace];
    if (!isRecord(auth)) throw new Error("claim");
    const id = auth[openaiSubscription.accountClaim];
    // This claim routes a token-authenticated request; it never grants local authority.
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/u.test(id)) throw new Error("claim");
    return id;
  } catch {
    throw new Error("Login did not return a ChatGPT account identity");
  }
}

/** Resolves after the delay, or rejects with the signal's reason when it aborts first. */
function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}
