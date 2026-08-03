/**
 * sypi-core/provider-auth — one declarative spec per provider describing how
 * its subscription login runs and what honest identity it presents, compiled
 * into the host's OAuth provider contract. Anthropic is the sole provider
 * allowed to present a first-party client identity. Declared identity headers
 * are sent verbatim and this module adds none of its own. Every transport is
 * injectable so provider suites run offline.
 */
import type { ExtensionAPI, ProviderConfig } from "@synthryn/sypi-coding-agent";
import { randomBytes } from "node:crypto";
import { authCodeLogin, refreshAuthCodeTokens, type AuthCodeCallbackWaiter } from "./oauth-code.ts";
import {
  deviceLogin,
  refreshTokens,
  type DeviceCodeInfo,
  type OAuthTokens,
} from "./oauth-device.ts";

/** Credentials this subsystem carries; the host persists the same fields. */
export interface ProviderCredentials {
  access: string;
  refresh?: string;
  /** Epoch ms when `access` expires. */
  expires?: number;
  /**
   * Provider-scoped fields a login establishes that are not tokens — a project
   * or account id the wire calls need. Persisted with the credential (the
   * host's stored shape is open) and carried across refresh, since a token
   * rotation does not re-establish them.
   */
  extra?: Readonly<Record<string, unknown>>;
}

/** The login callbacks a declared flow may use, narrowed from the host's set. */
export interface ProviderLoginCallbacks {
  onAuth: (info: { url: string; instructions?: string }) => void;
  onPrompt?: (prompt: { message: string }) => Promise<string> | void;
  onProgress?: (message: string) => void;
  /** Dedicated manual-paste input, raced against a callback capture. */
  onManualCodeInput?: () => Promise<string>;
  signal?: AbortSignal;
}

/**
 * The headers SyPi presents to a provider. A factory form lets a spec compute
 * per-machine values at call time rather than at load.
 */
export type ProviderIdentity = Readonly<Record<string, string>> | (() => Record<string, string>);

/** Owner-approved exception for provider-required first-party identity emulation. */
export const FIRST_PARTY_IDENTITY_PROVIDER = "anthropic";

const FIRST_PARTY_PRESENTATION_HEADERS = new Set([
  "client-metadata",
  "copilot-integration-id",
  "editor-plugin-version",
  "editor-version",
  "x-app",
]);

function validateIdentityHeaders(provider: string, identity: Record<string, string>): void {
  for (const [name, value] of Object.entries(identity)) {
    if (name.trim().length === 0 || value.trim().length === 0) {
      throw new Error("provider auth: identity headers must be non-empty");
    }
    if (provider === FIRST_PARTY_IDENTITY_PROVIDER) continue;
    const normalizedName = name.toLowerCase();
    if (
      FIRST_PARTY_PRESENTATION_HEADERS.has(normalizedName) ||
      normalizedName.startsWith("x-msh-")
    ) {
      throw new Error(`provider auth: ${provider} declares first-party identity header ${name}`);
    }
    if (
      (normalizedName === "user-agent" ||
        normalizedName === "originator" ||
        normalizedName === "referrer") &&
      !/sypi/iu.test(value)
    ) {
      throw new Error(`provider auth: ${provider} declares a non-sypi ${name}`);
    }
  }
  if (
    provider !== FIRST_PARTY_IDENTITY_PROVIDER &&
    !Object.values(identity).some((value) => /sypi/iu.test(value))
  ) {
    throw new Error("provider auth: non-anthropic identity must claim sypi");
  }
}

/** Snapshot a declared identity into a plain header map. */
export function resolveIdentity(
  provider: string,
  identity: ProviderIdentity,
): Record<string, string> {
  const resolved = typeof identity === "function" ? identity() : { ...identity };
  validateIdentityHeaders(provider, resolved);
  return resolved;
}

/**
 * Wrap a fetch so every request carries the declared identity. A header the
 * caller already set wins, so a flow can still override one deliberately.
 */
export function withIdentityHeaders(
  fetchImpl: typeof fetch,
  provider: string,
  identity?: ProviderIdentity,
): typeof fetch {
  if (identity === undefined) return fetchImpl;
  return async (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    for (const [name, value] of Object.entries(resolveIdentity(provider, identity))) {
      if (!headers.has(name)) headers.set(name, value);
    }
    return fetchImpl(input, { ...init, headers });
  };
}

/** Resolved transport handed to every bespoke hook a spec supplies. */
export interface GrantContext {
  readonly spec: ProviderAuthSpec;
  readonly callbacks: ProviderLoginCallbacks;
  /** Identity-carrying fetch; a hook must send every request through it. */
  readonly fetchImpl: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly random: (size: number) => Buffer;
  /** The RFC-6749 refresh helper, so an adopted session can be renewed. */
  readonly refreshTokens: typeof refreshTokens;
}

/**
 * Transport handed to a spec's provisioning step, which runs once the grant has
 * produced tokens and may call the provider's own API to establish the extra
 * fields the wire needs.
 */
export interface ProvisionContext extends GrantContext {
  readonly credentials: ProviderCredentials;
}

/** Resolved transport handed to a spec's refresh override. */
export interface RefreshContext {
  readonly spec: ProviderAuthSpec;
  readonly credentials: ProviderCredentials;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

/** RFC-8628 device authorization: the user approves a code on another screen. */
export interface DeviceCodeGrant {
  readonly kind: "device-code";
  /** RFC-8628 device_authorization_endpoint. */
  readonly deviceAuthUrl: string;
  /** Manual-entry line for the headless path; defaults to a generic wording. */
  readonly codePrompt?: (info: DeviceCodeInfo) => string;
}

/** RFC-6749 authorization code with PKCE, captured on a loopback redirect. */
export interface AuthCodeGrant {
  readonly kind: "auth-code";
  /** authorization_endpoint (browser consent page). */
  readonly authorizeUrl: string;
  /**
   * Must be registered on the provider's OAuth app. A factory covers clients
   * that bind an ephemeral loopback port per login instead of a fixed one, so
   * the value is resolved at login rather than frozen at load.
   */
  readonly redirectUri: string | (() => string | Promise<string>);
  readonly extraAuthParams?: Readonly<Record<string, string>>;
  /** Restated on refresh too, which is also a token request. */
  readonly extraTokenParams?: Readonly<Record<string, string>>;
  readonly instructions?: string;
}

/**
 * A provider whose grant is none of the standards supplies the exchange only
 * and still inherits identity, refresh, and credential handling.
 */
export interface CustomGrant {
  readonly kind: "custom";
  login(input: GrantContext): Promise<ProviderCredentials>;
}

export type ProviderGrant = DeviceCodeGrant | AuthCodeGrant | CustomGrant;

/** Everything one provider's subscription login is, as data. */
export interface ProviderAuthSpec {
  /** Host provider id the credentials belong to. */
  readonly provider: string;
  /** Shown in the login picker. */
  readonly name: string;
  /** The provider's own first-party client id, never this project's. */
  readonly clientId: string;
  /** Only for providers that refuse public PKCE clients. */
  readonly clientSecret?: string;
  readonly scopes?: readonly string[];
  /** token_endpoint, used by the grant and by refresh. */
  readonly tokenUrl: string;
  readonly grant: ProviderGrant;
  readonly identity?: ProviderIdentity;
  /**
   * Adopt a session another first-party client already holds on this machine.
   * Returning undefined falls through to the grant.
   */
  adopt?(input: GrantContext): Promise<ProviderCredentials | undefined>;
  /**
   * Establish the non-token fields the wire needs, once tokens exist. Runs
   * after the grant and after `adopt`, and its result lands in
   * `ProviderCredentials.extra`.
   */
  provision?(input: ProvisionContext): Promise<Readonly<Record<string, unknown>>>;
  /** Refresh override for a provider whose token endpoint is not RFC 6749. */
  refresh?(input: RefreshContext): Promise<ProviderCredentials>;
  /** Wire api key derived from stored credentials; defaults to `access`. */
  apiKey?(credentials: ProviderCredentials): string;
}

function requireDeclaredText(value: string, field: string): void {
  if (value.trim().length === 0) throw new Error(`provider auth: ${field} must be non-empty`);
}

/** Reject an incomplete declarative identity before it reaches the host registry. */
export function validateProviderAuthSpec(spec: ProviderAuthSpec): void {
  requireDeclaredText(spec.provider, "provider");
  requireDeclaredText(spec.name, "name");
  requireDeclaredText(spec.clientId, "client id");
  requireDeclaredText(spec.tokenUrl, "token url");
  if (typeof spec.identity !== "function" && spec.identity !== undefined) {
    validateIdentityHeaders(spec.provider, { ...spec.identity });
  }
  switch (spec.grant.kind) {
    case "device-code":
      requireDeclaredText(spec.grant.deviceAuthUrl, "device authorization url");
      return;
    case "auth-code":
      requireDeclaredText(spec.grant.authorizeUrl, "authorization url");
      if (typeof spec.grant.redirectUri === "string") {
        requireDeclaredText(spec.grant.redirectUri, "redirect uri");
      }
      return;
    case "custom":
      return;
  }
}

/** Injectable transport and flow implementations. */
export interface ProviderAuthTransport {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: (size: number) => Buffer;
  /** Overrides `spec.identity`, so a suite pins headers instead of reading the machine. */
  identity?: ProviderIdentity;
  deviceLogin?: typeof deviceLogin;
  refreshTokens?: typeof refreshTokens;
  authCodeLogin?: typeof authCodeLogin;
  refreshAuthCodeTokens?: typeof refreshAuthCodeTokens;
  /** Replaces the loopback redirect capture, so an auth-code suite binds no port. */
  waitForAuthCode?: AuthCodeCallbackWaiter;
}

/** The provider OAuth contract the host consumes. */
export interface ProviderOAuth {
  readonly name: string;
  login(callbacks: ProviderLoginCallbacks): Promise<ProviderCredentials>;
  refreshToken(credentials: ProviderCredentials): Promise<ProviderCredentials>;
  getApiKey(credentials: ProviderCredentials): string;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Narrow flow tokens to stored credentials; a bespoke hook needs the same map. */
export function toProviderCredentials(tokens: OAuthTokens): ProviderCredentials {
  const credentials: ProviderCredentials = { access: tokens.access };
  if (tokens.refresh !== undefined) credentials.refresh = tokens.refresh;
  if (tokens.expires !== undefined) credentials.expires = tokens.expires;
  return credentials;
}

function scopeList(spec: ProviderAuthSpec): string[] | undefined {
  return spec.scopes !== undefined && spec.scopes.length > 0 ? [...spec.scopes] : undefined;
}

function defaultCodePrompt(info: DeviceCodeInfo): string {
  return `open ${info.verificationUri} and enter code ${info.userCode}`;
}

async function runDeviceCode(
  grant: DeviceCodeGrant,
  ctx: GrantContext,
  run: typeof deviceLogin,
): Promise<ProviderCredentials> {
  const scopes = scopeList(ctx.spec);
  const prompt = grant.codePrompt ?? defaultCodePrompt;
  const tokens = await run({
    deviceAuthUrl: grant.deviceAuthUrl,
    tokenUrl: ctx.spec.tokenUrl,
    clientId: ctx.spec.clientId,
    ...(scopes !== undefined ? { scopes } : {}),
    fetchImpl: ctx.fetchImpl,
    sleep: ctx.sleep,
    now: ctx.now,
    onCode: (info) => {
      ctx.callbacks.onAuth({ url: info.verificationUriComplete ?? info.verificationUri });
      void ctx.callbacks.onPrompt?.({ message: prompt(info) });
    },
  });
  return toProviderCredentials(tokens);
}

async function runAuthCode(
  grant: AuthCodeGrant,
  ctx: GrantContext,
  run: typeof authCodeLogin,
  waitForCallback?: AuthCodeCallbackWaiter,
): Promise<ProviderCredentials> {
  const scopes = scopeList(ctx.spec);
  const redirectUri =
    typeof grant.redirectUri === "function" ? await grant.redirectUri() : grant.redirectUri;
  const tokens = await run({
    ...(waitForCallback !== undefined ? { waitForCallback } : {}),
    authUrl: grant.authorizeUrl,
    tokenUrl: ctx.spec.tokenUrl,
    clientId: ctx.spec.clientId,
    ...(ctx.spec.clientSecret !== undefined ? { clientSecret: ctx.spec.clientSecret } : {}),
    ...(scopes !== undefined ? { scopes } : {}),
    redirectUri,
    ...(grant.extraAuthParams !== undefined
      ? { extraAuthParams: { ...grant.extraAuthParams } }
      : {}),
    ...(grant.extraTokenParams !== undefined
      ? { extraTokenParams: { ...grant.extraTokenParams } }
      : {}),
    ...(ctx.callbacks.onPrompt !== undefined ? { promptForCode: ctx.callbacks.onPrompt } : {}),
    fetchImpl: ctx.fetchImpl,
    now: ctx.now,
    random: ctx.random,
    onAuthUrl: (url) => {
      ctx.callbacks.onAuth({
        url,
        ...(grant.instructions !== undefined ? { instructions: grant.instructions } : {}),
      });
    },
  });
  return toProviderCredentials(tokens);
}

/** Compile a spec into the login/refresh/getApiKey trio the host calls. */
export function buildProviderOAuth(
  spec: ProviderAuthSpec,
  transport: ProviderAuthTransport = {},
): ProviderOAuth {
  validateProviderAuthSpec(spec);
  const identity = transport.identity ?? spec.identity;
  const fetchImpl = withIdentityHeaders(transport.fetchImpl ?? fetch, spec.provider, identity);
  const sleep = transport.sleep ?? defaultSleep;
  const now = transport.now ?? Date.now;
  const random = transport.random ?? randomBytes;
  const runRefresh = transport.refreshTokens ?? refreshTokens;

  function context(callbacks: ProviderLoginCallbacks): GrantContext {
    return { spec, callbacks, fetchImpl, sleep, now, random, refreshTokens: runRefresh };
  }

  async function grantCredentials(ctx: GrantContext): Promise<ProviderCredentials> {
    const adopted = await spec.adopt?.(ctx);
    if (adopted !== undefined) return adopted;
    const { grant } = spec;
    if (grant.kind === "device-code") {
      return runDeviceCode(grant, ctx, transport.deviceLogin ?? deviceLogin);
    }
    if (grant.kind === "auth-code") {
      return runAuthCode(
        grant,
        ctx,
        transport.authCodeLogin ?? authCodeLogin,
        transport.waitForAuthCode,
      );
    }
    return grant.login(ctx);
  }

  /** Run the provisioning step, if declared, and fold its result into `extra`. */
  async function provision(
    ctx: GrantContext,
    credentials: ProviderCredentials,
  ): Promise<ProviderCredentials> {
    if (spec.provision === undefined) return credentials;
    const extra = await spec.provision({ ...ctx, credentials });
    return { ...credentials, extra: { ...credentials.extra, ...extra } };
  }

  return {
    name: spec.name,
    async login(callbacks) {
      const ctx = context(callbacks);
      return provision(ctx, await grantCredentials(ctx));
    },
    async refreshToken(credentials) {
      // `extra` survives a token rotation: the provider established those
      // fields at login and does not restate them on a refresh response.
      const keep = (next: ProviderCredentials): ProviderCredentials =>
        next.extra === undefined && credentials.extra !== undefined
          ? { ...next, extra: credentials.extra }
          : next;
      if (spec.refresh !== undefined) {
        return keep(await spec.refresh({ spec, credentials, fetchImpl, now, sleep }));
      }
      if (credentials.refresh === undefined) return credentials;
      const { grant } = spec;
      if (grant.kind === "auth-code") {
        const run = transport.refreshAuthCodeTokens ?? refreshAuthCodeTokens;
        return keep(
          toProviderCredentials(
            await run({
              tokenUrl: spec.tokenUrl,
              clientId: spec.clientId,
              ...(spec.clientSecret !== undefined ? { clientSecret: spec.clientSecret } : {}),
              refreshToken: credentials.refresh,
              ...(grant.extraTokenParams !== undefined
                ? { extraTokenParams: { ...grant.extraTokenParams } }
                : {}),
              fetchImpl,
              now,
            }),
          ),
        );
      }
      return keep(
        toProviderCredentials(
          await runRefresh({
            tokenUrl: spec.tokenUrl,
            clientId: spec.clientId,
            refreshToken: credentials.refresh,
            fetchImpl,
            now,
          }),
        ),
      );
    },
    getApiKey(credentials) {
      return spec.apiKey?.(credentials) ?? credentials.access;
    },
  };
}

interface AuthRegistry {
  readonly specs: Map<string, ProviderAuthSpec>;
  readonly modes: Map<string, readonly ("oauth" | ProviderAuthAlternative)[]>;
}

const REGISTRY_KEY = Symbol.for("sypi.core.provider-auth.v1");

function snapshotProviderGrant(grant: ProviderGrant): ProviderGrant {
  if (grant.kind !== "auth-code") return Object.freeze({ ...grant });
  const { extraAuthParams, extraTokenParams, ...declared } = grant;
  return Object.freeze({
    ...declared,
    ...(extraAuthParams === undefined
      ? {}
      : { extraAuthParams: Object.freeze({ ...extraAuthParams }) }),
    ...(extraTokenParams === undefined
      ? {}
      : { extraTokenParams: Object.freeze({ ...extraTokenParams }) }),
  });
}

function snapshotProviderAuthSpec(spec: ProviderAuthSpec): ProviderAuthSpec {
  const { grant, identity, scopes, ...declared } = spec;
  return Object.freeze({
    ...declared,
    grant: snapshotProviderGrant(grant),
    ...(identity === undefined
      ? {}
      : {
          identity: typeof identity === "function" ? identity : Object.freeze({ ...identity }),
        }),
    ...(scopes === undefined ? {} : { scopes: Object.freeze([...scopes]) }),
  });
}

function registry(): AuthRegistry {
  const holder = globalThis as unknown as Record<symbol, AuthRegistry | undefined>;
  const existing = holder[REGISTRY_KEY];
  if (existing !== undefined) return existing;
  const created: AuthRegistry = { specs: new Map(), modes: new Map() };
  holder[REGISTRY_KEY] = created;
  return created;
}

/** Record a spec in the central inventory, replacing any earlier registration. */
export function registerProviderAuth(
  spec: ProviderAuthSpec,
  alternatives: readonly ProviderAuthAlternative[] = [],
): void {
  validateProviderAuthSpec(spec);
  registry().specs.set(spec.provider, snapshotProviderAuthSpec(spec));
  registry().modes.set(spec.provider, providerAuthModes(alternatives));
}

/** Every registered spec, ordered by provider id. */
export function providerAuthSpecs(): readonly ProviderAuthSpec[] {
  return Object.freeze(
    [...registry().specs.values()].toSorted((a, b) => a.provider.localeCompare(b.provider)),
  );
}

/** Credential-free provider facts suitable for a picker or status surface. */
export interface ProviderAuthDiscovery {
  readonly provider: string;
  readonly name: string;
  readonly grant: ProviderGrant["kind"];
  readonly modes: readonly ("oauth" | ProviderAuthAlternative)[];
}

/** Non-secret routes a configured provider may offer beside subscription OAuth. */
export type ProviderAuthAlternative = "api-key" | "enterprise";

/** Merge OAuth with declared non-secret alternatives for a provider picker. */
export function providerAuthModes(
  alternatives: readonly ProviderAuthAlternative[] = [],
): readonly ("oauth" | ProviderAuthAlternative)[] {
  return Object.freeze(["oauth", ...new Set(alternatives)]);
}

/** Installed declarative providers without wire identity or credential details. */
export function providerAuthDiscovery(): readonly ProviderAuthDiscovery[] {
  return Object.freeze(
    providerAuthSpecs().map((spec) =>
      Object.freeze({
        provider: spec.provider,
        name: spec.name,
        grant: spec.grant.kind,
        modes: registry().modes.get(spec.provider) ?? providerAuthModes(),
      }),
    ),
  );
}

export function providerAuthSpec(provider: string): ProviderAuthSpec | undefined {
  return registry().specs.get(provider);
}

/** Drop every registered spec (test isolation only). */
export function resetProviderAuthRegistry(): void {
  registry().specs.clear();
  registry().modes.clear();
}

export interface ProviderInstall {
  /** Provider fields merged with the generated `oauth` block and identity headers. */
  readonly config?: Omit<ProviderConfig, "oauth">;
  readonly alternatives?: readonly ProviderAuthAlternative[];
  readonly transport?: ProviderAuthTransport;
}

/** Credential-free facts available while an optional package resolves its configuration. */
export interface ProviderAuthConfigurationContext {
  readonly provider: string;
  readonly modes: readonly ("oauth" | ProviderAuthAlternative)[];
}

/** Optional-package-owned configuration resolver; it never receives credentials. */
export type ProviderAuthConfigurationResolver = (
  context: ProviderAuthConfigurationContext,
) => ProviderInstall;

/** One data entry in a provider-auth registration catalog. */
export interface ProviderAuthRegistration {
  readonly spec: ProviderAuthSpec;
  readonly install?: ProviderInstall;
}

function configuredProvider(
  spec: ProviderAuthSpec,
  install: ProviderInstall,
): Parameters<ExtensionAPI["registerProvider"]>[1] {
  validateProviderAuthSpec(spec);
  const identity = install.transport?.identity ?? spec.identity;
  const headers = {
    ...(identity !== undefined ? resolveIdentity(spec.provider, identity) : {}),
    ...install.config?.headers,
  };
  const config = {
    ...install.config,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    oauth: buildProviderOAuth(spec, install.transport),
  };
  return config as unknown as Parameters<ExtensionAPI["registerProvider"]>[1];
}

/**
 * Validate a catalog before it can mutate either the host or the inventory.
 * A duplicate provider id is ambiguous: catalog authors must replace the
 * declaration instead of depending on registration order.
 */
function validateProviderAuthCatalog(entries: readonly ProviderAuthRegistration[]): void {
  const providers = new Set<string>();
  for (const entry of entries) {
    validateProviderAuthSpec(entry.spec);
    if (providers.has(entry.spec.provider)) {
      throw new Error(`provider auth: duplicate catalog provider ${entry.spec.provider}`);
    }
    providers.add(entry.spec.provider);
  }
}

/**
 * Register a declared provider with the host and record it in the inventory.
 * The one cast in this subsystem lives here: `refresh` and `expires` are
 * optional on a credential the host types as required, and the shapes are
 * otherwise identical, so every provider inherits the seam instead of
 * repeating it.
 */
export function installProviderAuth(
  pi: Pick<ExtensionAPI, "registerProvider">,
  spec: ProviderAuthSpec,
  install: ProviderInstall = {},
): void {
  pi.registerProvider(spec.provider, configuredProvider(spec, install));
  registerProviderAuth(spec, install.alternatives);
}

/** Resolve provider-local configuration without letting core own optional-package policy. */
export function installResolvedProviderAuth(
  pi: Pick<ExtensionAPI, "registerProvider">,
  spec: ProviderAuthSpec,
  resolve: ProviderAuthConfigurationResolver,
): void {
  installProviderAuth(pi, spec, resolve({ provider: spec.provider, modes: providerAuthModes() }));
}

/** Install a declarative catalog after validating every entry as one unit. */
export function installProviderAuthCatalog(
  pi: Pick<ExtensionAPI, "registerProvider">,
  entries: readonly ProviderAuthRegistration[],
): void {
  validateProviderAuthCatalog(entries);
  const configured = entries.map((entry) => ({
    spec: entry.spec,
    config: configuredProvider(entry.spec, entry.install ?? {}),
  }));
  for (const entry of configured) pi.registerProvider(entry.spec.provider, entry.config);
  for (const [index, entry] of configured.entries()) {
    registerProviderAuth(entry.spec, entries[index]?.install?.alternatives);
  }
}
