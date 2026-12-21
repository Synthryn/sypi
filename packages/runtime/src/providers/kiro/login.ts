/**
 * Kiro sign-in and token refresh as pure functions over an injected `fetch`.
 *
 * Four device sign-ins share one shape: `beginKiroLogin` -> challenge `{ url, code }` ->
 * `pollKiroLogin` until `complete` -> credential. AWS Builder ID and IAM Identity Center use
 * the SSO-OIDC device grant (a public client is registered first); Google and GitHub use Kiro's
 * own social auth service. `refreshKiroCredential` renews either kind. A `ksk_` API key needs
 * no flow. Failures carry a classification only: no token, code or secret reaches a message.
 */
import { isRecord } from "../../../../protocol/src/value-guards.ts";

export type KiroLoginMethod = "builder" | "idc" | "google" | "github";

export interface KiroLoginOptions {
  readonly method: KiroLoginMethod;
  /** IAM Identity Center only: the https access-portal URL. */
  readonly startUrl?: string;
  /** IAM Identity Center only: the region of the Identity Center instance. */
  readonly region?: string;
}

export interface KiroLoginDeps {
  readonly fetch: typeof fetch;
  readonly signal?: AbortSignal;
  /** Milliseconds since the epoch; injectable for tests. */
  readonly now?: () => number;
}

export interface KiroChallenge {
  readonly url: string;
  readonly code: string;
  readonly intervalSeconds: number;
  readonly expiresInSeconds: number;
}

export interface KiroProfile {
  readonly arn: string;
  readonly name?: string;
}

/** What a signed-in Kiro account keeps; `encodeKiroLogin` turns it into the stored string. */
export interface KiroLoginCredential {
  readonly method: KiroLoginMethod;
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
  /** Minted at login (no Kiro sign-in returns an account claim); survives refresh. */
  readonly accountId: string;
  readonly region: string;
  readonly profileArn?: string;
  readonly profileName?: string;
  /** SSO-OIDC sign-ins only. */
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly oidcRegion?: string;
}

/** Everything `pollKiroLogin` needs between polls; hold it while the person approves. */
export type KiroLoginState =
  | {
      readonly kind: "oidc";
      readonly method: "builder" | "idc";
      readonly oidcRegion: string;
      readonly clientId: string;
      readonly clientSecret: string;
      readonly deviceCode: string;
      readonly intervalSeconds: number;
    }
  | {
      readonly kind: "social";
      readonly method: "google" | "github";
      readonly deviceCode: string;
      readonly intervalSeconds: number;
    };

export type KiroPollResult =
  | { readonly status: "pending"; readonly intervalSeconds: number }
  /**
   * `profiles` is every profile the account can use. One (or a social account that lists none)
   * is already applied; with several, choose one and call `withKiroProfile`.
   */
  | {
      readonly status: "complete";
      readonly credential: KiroLoginCredential;
      readonly profiles: readonly KiroProfile[];
    };

export type KiroAuthErrorKind =
  | "request"
  | "timeout"
  | "cancelled"
  | "malformed"
  | "denied"
  | "expired"
  | "invalid-input"
  | "discovery"
  | "refresh";

export class KiroAuthError extends Error {
  readonly kind: KiroAuthErrorKind;
  readonly status?: number;
  /** True when no retry can fix it: the account must sign in again. */
  readonly definitive: boolean;
  constructor(
    kind: KiroAuthErrorKind,
    message: string,
    options: { status?: number; definitive?: boolean } = {},
  ) {
    super(message);
    this.name = "KiroAuthError";
    this.kind = kind;
    if (options.status !== undefined) this.status = options.status;
    this.definitive = options.definitive ?? false;
  }
}

export const KIRO_BUILDER_ID_START_URL = "https://view.awsapps.com/start";
export const KIRO_BUILDER_ID_REGION = "us-east-1";
/** Kiro's auth service behind Google/GitHub sign-in; it needs no client registration. */
export const KIRO_SOCIAL_AUTH_URL = "https://prod.us-east-1.auth.desktop.kiro.dev";
const SOCIAL_CLIENT_ID = "Kiro-CLI";
/** The profile the Kiro CLI assigns a social account that lists none. */
export const KIRO_SOCIAL_DEFAULT_PROFILE_ARN =
  "arn:aws:codewhisperer:us-east-1:699475941385:profile/EHGA3GRVQMUK";

const SCOPES = [
  "codewhisperer:completions",
  "codewhisperer:analysis",
  "codewhisperer:conversations",
];
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const TIMEOUT_MS = 30_000;
const MAX_BODY = 128 * 1024;
const DEFAULT_LIFETIME_MS = 3_600_000;
const SLOW_DOWN_STEP_SECONDS = 5;
const BOOTSTRAP_REGIONS = ["us-east-1", "eu-central-1"] as const;
const GOVCLOUD_REGIONS = ["us-gov-west-1", "us-gov-east-1"] as const;
const REGION = /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/;
const PROFILE_ARN =
  /^arn:aws(?:-us-gov)?:codewhisperer:([a-z]{2}(?:-[a-z0-9]+)+-\d+):\d+:profile\/[A-Za-z0-9_-]+$/;
/** SSO-OIDC refresh errors (`error`, or the `__type` exception name) no retry can fix. */
const DEFINITIVE_OIDC_ERRORS: Readonly<Record<string, true>> = {
  invalid_grant: true,
  InvalidGrantException: true,
  expired_token: true,
  ExpiredTokenException: true,
  invalid_client: true,
  InvalidClientException: true,
  access_denied: true,
  AccessDeniedException: true,
};

const AWS_SDK_UA = "aws-sdk-rust/1.6.0 ua/2.1";
const OS_FAMILY =
  ({ linux: "linux", darwin: "macos", win32: "windows" } as Record<string, string>)[
    process.platform
  ] ?? "other";

function sdkUserAgents(api: string, features: string, appVersion: boolean) {
  const base = `${AWS_SDK_UA} ${api} os/${OS_FAMILY} lang/rust/1.94.1`;
  return {
    "user-agent": appVersion
      ? `${base} md/appVersion-3.2.0 app/AmazonQ-For-CLI`
      : `${base} m/${features} app/AmazonQ-For-CLI`,
    "x-amz-user-agent": `${base} m/${features} app/AmazonQ-For-CLI`,
  };
}

function sdkRequest(): Record<string, string> {
  return {
    "amz-sdk-request": "attempt=1; max=1",
    "amz-sdk-invocation-id": crypto.randomUUID(),
    accept: "*/*",
    "accept-encoding": "gzip",
  };
}

const oidcHeaders = (): Record<string, string> => ({
  "content-type": "application/json",
  ...sdkUserAgents("api/ssooidc/1.100.0", "E,N", false),
  ...sdkRequest(),
});

const socialHeaders = (): Record<string, string> => ({
  "content-type": "application/json",
  "user-agent": "Kiro-CLI",
  accept: "*/*",
  "accept-encoding": "gzip",
});

const profileHeaders = (token: string): Record<string, string> => ({
  "content-type": "application/x-amz-json-1.0",
  "x-amz-target": "AmazonCodeWhispererService.ListAvailableProfiles",
  ...sdkUserAgents("api/codewhispererruntime/0.1.19636", "F", true),
  "x-amzn-codewhisperer-optout": "true",
  authorization: `Bearer ${token}`,
  ...sdkRequest(),
});

/** The region a Kiro profile ARN routes to, or undefined when the value is not a profile ARN. */
export function kiroProfileRegion(arn: unknown): string | undefined {
  return typeof arn === "string" ? PROFILE_ARN.exec(arn)?.[1] : undefined;
}

interface Reply {
  readonly ok: boolean;
  readonly status: number;
  /** Undefined when the body is not a JSON object. */
  readonly data: Record<string, unknown> | undefined;
}

async function postJson(
  deps: KiroLoginDeps,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<Reply> {
  if (deps.signal?.aborted) throw new KiroAuthError("cancelled", "Kiro login was cancelled");
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await deps.fetch(url, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify(body),
      signal: deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout,
    });
    const raw = await response.text();
    let data: Record<string, unknown> | undefined;
    if (raw.length <= MAX_BODY) {
      try {
        const parsed: unknown = JSON.parse(raw);
        data = isRecord(parsed) ? parsed : undefined;
      } catch {
        data = undefined;
      }
    }
    return { ok: response.ok, status: response.status, data };
  } catch {
    if (deps.signal?.aborted) throw new KiroAuthError("cancelled", "Kiro login was cancelled");
    throw timeout.aborted
      ? new KiroAuthError("timeout", "Kiro request timed out")
      : new KiroAuthError("request", "Kiro request failed");
  }
}

function okData(reply: Reply, what: string): Record<string, unknown> {
  if (!reply.ok) {
    throw new KiroAuthError("request", `${what} failed: HTTP ${reply.status}`, {
      status: reply.status,
    });
  }
  if (!reply.data) throw new KiroAuthError("malformed", `${what} returned an invalid response`);
  return reply.data;
}

function text(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new KiroAuthError("malformed", `Kiro response is missing ${key}`);
  }
  return value;
}

function positive(data: Record<string, unknown>, key: string): number {
  const value = data[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new KiroAuthError("malformed", `Kiro response has an invalid ${key}`);
  }
  return value;
}

function httpsUrl(value: string): string {
  if (!URL.canParse(value) || new URL(value).protocol !== "https:" || value.length > 2048) {
    throw new KiroAuthError("malformed", "Kiro returned an invalid verification URL");
  }
  return value;
}

/** Tokens from an OIDC or social token reply; a refresh reply may omit the refresh token. */
function parseTokens(
  data: Record<string, unknown>,
  now: number,
  currentRefresh?: string,
): { accessToken: string; refreshToken: string; expiresAt: number } {
  const accessToken = text(data, "accessToken");
  const refreshToken =
    typeof data["refreshToken"] === "string" && data["refreshToken"] !== ""
      ? data["refreshToken"]
      : currentRefresh;
  if (!refreshToken) throw new KiroAuthError("malformed", "Kiro response is missing refreshToken");
  const expiresIn = data["expiresIn"];
  const expiresAt = typeof data["expiresAt"] === "string" ? Date.parse(data["expiresAt"]) : NaN;
  return {
    accessToken,
    refreshToken,
    expiresAt:
      typeof expiresIn === "number" && expiresIn > 0
        ? now + expiresIn * 1000
        : expiresAt > now
          ? expiresAt
          : now + DEFAULT_LIFETIME_MS,
  };
}

const oidcUrl = (region: string): string => `https://oidc.${region}.amazonaws.com`;

/** Starts a sign-in and returns the challenge to show plus the state to poll with. */
export async function beginKiroLogin(
  options: KiroLoginOptions,
  deps: KiroLoginDeps,
): Promise<{ challenge: KiroChallenge; state: KiroLoginState }> {
  if (options.method === "google" || options.method === "github") {
    const loginProvider = options.method === "google" ? "Google" : "Github";
    const data = okData(
      await postJson(deps, `${KIRO_SOCIAL_AUTH_URL}/oauth/device/authorization`, socialHeaders(), {
        clientId: SOCIAL_CLIENT_ID,
        loginProvider,
      }),
      "Kiro device authorization",
    );
    const intervalSeconds = positive(data, "intervalInMilliseconds") / 1000;
    return {
      challenge: {
        url: httpsUrl(text(data, "verificationUriComplete")),
        code: text(data, "userCode"),
        intervalSeconds,
        expiresInSeconds: positive(data, "expiresInMilliseconds") / 1000,
      },
      state: {
        kind: "social",
        method: options.method,
        deviceCode: text(data, "deviceCode"),
        intervalSeconds,
      },
    };
  }

  let startUrl = KIRO_BUILDER_ID_START_URL;
  let oidcRegion = KIRO_BUILDER_ID_REGION;
  if (options.method === "idc") {
    if (
      !options.startUrl ||
      !URL.canParse(options.startUrl) ||
      new URL(options.startUrl).protocol !== "https:"
    ) {
      throw new KiroAuthError("invalid-input", "Invalid AWS access portal URL");
    }
    if (!options.region || !REGION.test(options.region)) {
      throw new KiroAuthError("invalid-input", "Invalid AWS Identity Center region");
    }
    startUrl = options.startUrl;
    oidcRegion = options.region;
  }
  const base = oidcUrl(oidcRegion);
  const client = okData(
    await postJson(deps, `${base}/client/register`, oidcHeaders(), {
      clientName: "Kiro CLI",
      clientType: "public",
      scopes: SCOPES,
    }),
    "Kiro client registration",
  );
  const clientId = text(client, "clientId");
  const clientSecret = text(client, "clientSecret");
  const device = okData(
    await postJson(deps, `${base}/device_authorization`, oidcHeaders(), {
      clientId,
      clientSecret,
      startUrl,
    }),
    "Kiro device authorization",
  );
  const intervalSeconds = positive(device, "interval");
  return {
    challenge: {
      url: httpsUrl(text(device, "verificationUriComplete")),
      code: text(device, "userCode"),
      intervalSeconds,
      expiresInSeconds: positive(device, "expiresIn"),
    },
    state: {
      kind: "oidc",
      method: options.method,
      oidcRegion,
      clientId,
      clientSecret,
      deviceCode: text(device, "deviceCode"),
      intervalSeconds,
    },
  };
}

/** Profiles the bearer sees across `regions`, de-duplicated by ARN. */
export async function listKiroProfiles(
  token: string,
  regions: readonly string[],
  deps: KiroLoginDeps,
): Promise<KiroProfile[]> {
  const results = await Promise.allSettled(
    regions.map(async (region) => {
      const found: KiroProfile[] = [];
      const seen = new Set<string>();
      let nextToken: string | undefined;
      for (;;) {
        const data = okData(
          await postJson(
            deps,
            `https://management.${region}.kiro.dev/`,
            profileHeaders(token),
            nextToken ? { nextToken } : {},
          ),
          "Kiro profile listing",
        );
        for (const entry of Array.isArray(data["profiles"]) ? data["profiles"] : []) {
          if (!isRecord(entry) || kiroProfileRegion(entry["arn"]) === undefined) continue;
          const name = entry["profileName"];
          found.push({
            arn: entry["arn"] as string,
            ...(typeof name === "string" && name ? { name } : {}),
          });
        }
        const next = data["nextToken"];
        if (typeof next !== "string" || next === "" || seen.has(next)) return found;
        seen.add(next);
        nextToken = next;
      }
    }),
  );
  if (deps.signal?.aborted) throw new KiroAuthError("cancelled", "Kiro login was cancelled");
  const profiles = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  // An empty answer is trusted only when every region answered.
  if (profiles.length === 0 && results.some((r) => r.status === "rejected")) {
    throw new KiroAuthError("discovery", "Unable to discover Kiro profiles");
  }
  return [...new Map(profiles.map((p) => [p.arn, p])).values()];
}

/** Applies a chosen profile: its ARN and the region the ARN routes to. */
export function withKiroProfile(
  credential: KiroLoginCredential,
  profile: KiroProfile,
): KiroLoginCredential {
  const region = kiroProfileRegion(profile.arn);
  if (!region) throw new KiroAuthError("invalid-input", "Invalid Kiro profile");
  return {
    ...credential,
    region,
    profileArn: profile.arn,
    ...(profile.name ? { profileName: profile.name } : {}),
  };
}

/** One poll: `pending` (carry the returned interval into the next wait) or `complete`. */
export async function pollKiroLogin(
  state: KiroLoginState,
  deps: KiroLoginDeps,
): Promise<KiroPollResult> {
  const now = (deps.now ?? Date.now)();
  const pending = (extra = 0): KiroPollResult => ({
    status: "pending",
    intervalSeconds: state.intervalSeconds + extra,
  });

  if (state.kind === "social") {
    const reply = await postJson(
      deps,
      `${KIRO_SOCIAL_AUTH_URL}/oauth/device/poll`,
      socialHeaders(),
      {
        deviceCode: state.deviceCode,
        clientId: SOCIAL_CLIENT_ID,
      },
    );
    const data = okData(reply, "Kiro device poll");
    if (data["status"] === "authorization_pending") return pending();
    if (data["status"] === "slow_down") return pending(SLOW_DOWN_STEP_SECONDS);
    if (typeof data["accessToken"] !== "string" || data["accessToken"] === "") {
      throw new KiroAuthError("denied", "Kiro sign-in was not completed", { definitive: true });
    }
    const tokens = parseTokens(data, now);
    const base: KiroLoginCredential = {
      method: state.method,
      ...tokens,
      accountId: crypto.randomUUID(),
      region: "us-east-1",
    };
    if (kiroProfileRegion(data["profileArn"])) {
      return {
        status: "complete",
        credential: withKiroProfile(base, { arn: data["profileArn"] as string }),
        profiles: [],
      };
    }
    const profiles = await listKiroProfiles(tokens.accessToken, BOOTSTRAP_REGIONS, deps);
    const only = profiles[0] ?? { arn: KIRO_SOCIAL_DEFAULT_PROFILE_ARN };
    return {
      status: "complete",
      credential: profiles.length > 1 ? base : withKiroProfile(base, only),
      profiles,
    };
  }

  const reply = await postJson(deps, `${oidcUrl(state.oidcRegion)}/token`, oidcHeaders(), {
    clientId: state.clientId,
    clientSecret: state.clientSecret,
    deviceCode: state.deviceCode,
    grantType: DEVICE_GRANT,
  });
  const code = oidcErrorCode(reply.data);
  if (code === "authorization_pending" || code === "AuthorizationPendingException")
    return pending();
  if (code === "slow_down" || code === "SlowDownException") return pending(SLOW_DOWN_STEP_SECONDS);
  if (code === "expired_token" || code === "ExpiredTokenException") {
    throw new KiroAuthError("expired", "Kiro device code expired", { definitive: true });
  }
  if (!reply.ok && code) {
    throw new KiroAuthError("denied", "Kiro device authorization was rejected", {
      status: reply.status,
      definitive: true,
    });
  }
  const tokens = parseTokens(okData(reply, "Kiro device authorization"), now);
  const base: KiroLoginCredential = {
    method: state.method,
    ...tokens,
    accountId: crypto.randomUUID(),
    region: KIRO_BUILDER_ID_REGION,
    clientId: state.clientId,
    clientSecret: state.clientSecret,
    oidcRegion: state.oidcRegion,
  };
  // Builder ID has no organization and so no profile.
  if (state.method === "builder") return { status: "complete", credential: base, profiles: [] };
  const profiles = await listKiroProfiles(
    tokens.accessToken,
    state.oidcRegion.startsWith("us-gov-") ? GOVCLOUD_REGIONS : BOOTSTRAP_REGIONS,
    deps,
  );
  if (profiles.length === 0) {
    throw new KiroAuthError("discovery", "No Kiro profiles are available", { definitive: true });
  }
  return {
    status: "complete",
    credential: profiles.length === 1 && profiles[0] ? withKiroProfile(base, profiles[0]) : base,
    profiles,
  };
}

function oidcErrorCode(data: Record<string, unknown> | undefined): string | undefined {
  const raw = data?.["error"] ?? data?.["__type"];
  return typeof raw === "string" && raw ? raw.split("#").at(-1) : undefined;
}

/**
 * Renews a credential: SSO-OIDC refresh when it carries a registered client, else Kiro's
 * social refresh (which may move the account to another profile). Errors no retry can fix
 * (invalid_grant and friends, HTTP 400/401 from the social service) are `definitive`.
 */
export async function refreshKiroCredential(
  current: KiroLoginCredential,
  deps: KiroLoginDeps,
): Promise<KiroLoginCredential> {
  const now = (deps.now ?? Date.now)();
  const incomplete = new KiroAuthError(
    "refresh",
    "Kiro refresh state is incomplete; sign in again",
    {
      definitive: true,
    },
  );
  if (!current.refreshToken) throw incomplete;

  if (!current.clientId) {
    const reply = await postJson(deps, `${KIRO_SOCIAL_AUTH_URL}/refreshToken`, socialHeaders(), {
      refreshToken: current.refreshToken,
    });
    if (!reply.ok) {
      const definitive = reply.status === 400 || reply.status === 401;
      throw new KiroAuthError(
        "refresh",
        definitive
          ? `Kiro sign-in expired (HTTP ${reply.status}); sign in again`
          : `Kiro refresh failed: HTTP ${reply.status}`,
        { status: reply.status, definitive },
      );
    }
    if (!reply.data)
      throw new KiroAuthError("malformed", "Kiro refresh returned an invalid response");
    const moved = reply.data["profileArn"];
    const profileArn = kiroProfileRegion(moved) ? (moved as string) : current.profileArn;
    const region = kiroProfileRegion(profileArn);
    if (!profileArn || !region) throw incomplete;
    return {
      ...current,
      ...parseTokens(reply.data, now, current.refreshToken),
      profileArn,
      region,
    };
  }

  if (!current.clientSecret || !current.oidcRegion) throw incomplete;
  const reply = await postJson(deps, `${oidcUrl(current.oidcRegion)}/token`, oidcHeaders(), {
    grantType: "refresh_token",
    refreshToken: current.refreshToken,
    clientId: current.clientId,
    clientSecret: current.clientSecret,
  });
  if (!reply.ok) {
    const code = oidcErrorCode(reply.data) ?? "";
    const definitive = DEFINITIVE_OIDC_ERRORS[code] === true;
    throw new KiroAuthError(
      "refresh",
      definitive
        ? `Kiro refresh was rejected (${code}); sign in again`
        : `Kiro refresh failed: HTTP ${reply.status}`,
      { status: reply.status, definitive },
    );
  }
  if (!reply.data)
    throw new KiroAuthError("malformed", "Kiro refresh returned an invalid response");
  return { ...current, ...parseTokens(reply.data, now, current.refreshToken) };
}

export function encodeKiroLogin(credential: KiroLoginCredential): string {
  return JSON.stringify(credential);
}

const METHODS: Readonly<Record<string, true>> = {
  builder: true,
  idc: true,
  google: true,
  github: true,
};

/** Inverse of `encodeKiroLogin`; throws `KiroAuthError("malformed")` for anything else. */
export function decodeKiroLogin(value: string): KiroLoginCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new KiroAuthError("malformed", "Stored Kiro credential is invalid");
  }
  if (
    !isRecord(parsed) ||
    typeof parsed["method"] !== "string" ||
    METHODS[parsed["method"]] !== true ||
    typeof parsed["accessToken"] !== "string" ||
    typeof parsed["refreshToken"] !== "string" ||
    typeof parsed["expiresAt"] !== "number" ||
    typeof parsed["accountId"] !== "string" ||
    typeof parsed["region"] !== "string" ||
    !REGION.test(parsed["region"])
  ) {
    throw new KiroAuthError("malformed", "Stored Kiro credential is invalid");
  }
  for (const key of ["profileArn", "profileName", "clientId", "clientSecret", "oidcRegion"]) {
    if (parsed[key] !== undefined && typeof parsed[key] !== "string") {
      throw new KiroAuthError("malformed", "Stored Kiro credential is invalid");
    }
  }
  return parsed as unknown as KiroLoginCredential;
}

/**
 * Drives begin -> poll to completion. `sleep` and `onChallenge` are supplied by the host;
 * `selectProfile` is called only when the account lists several profiles.
 */
export async function runKiroLogin(
  options: KiroLoginOptions,
  deps: KiroLoginDeps & {
    readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    readonly onChallenge: (challenge: KiroChallenge) => void;
    readonly selectProfile: (profiles: readonly KiroProfile[]) => Promise<KiroProfile>;
  },
): Promise<KiroLoginCredential> {
  const { challenge, state: first } = await beginKiroLogin(options, deps);
  deps.onChallenge(challenge);
  const now = deps.now ?? Date.now;
  const deadline = now() + challenge.expiresInSeconds * 1000;
  let state = first;
  while (now() < deadline) {
    await deps.sleep(state.intervalSeconds * 1000, deps.signal);
    const result = await pollKiroLogin(state, deps);
    if (result.status === "pending") {
      state = { ...state, intervalSeconds: result.intervalSeconds };
      continue;
    }
    if (result.credential.profileArn || result.profiles.length < 2) return result.credential;
    return withKiroProfile(result.credential, await deps.selectProfile(result.profiles));
  }
  throw new KiroAuthError("expired", "Kiro device code expired", { definitive: true });
}
