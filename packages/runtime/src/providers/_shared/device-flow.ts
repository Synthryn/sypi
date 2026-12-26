/**
 * OAuth 2.0 device authorization grant (RFC 8628) for plan providers whose subscription login has
 * no loopback redirect. A flow is data (`DeviceFlow`); these helpers run it against any host.
 * Failures carry a classification only: token and code values never reach a message.
 */
export interface DeviceFlow {
  readonly deviceUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly scope?: string;
  /** Constant headers the host's login endpoints require. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Seconds a token without `expires_in` stays trusted; hosts that never expire tokens omit it. */
  readonly lifetimeSeconds: number;
  /** Whether the host rotates tokens through a `refresh_token` grant. */
  readonly refreshes: boolean;
  /**
   * Turns the approved account token into the credential requests actually use (a key the host
   * mints for it). Throws `DeviceFlowError` only, so no value reaches a message.
   */
  readonly mint?: (
    accessToken: string,
    fetcher: typeof fetch,
    signal: AbortSignal,
  ) => Promise<DeviceToken>;
}

export interface DeviceChallenge {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUrl: string;
  readonly intervalSeconds: number;
  readonly expiresInSeconds: number;
}

export interface DeviceToken {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresInSeconds: number;
}

export class DeviceFlowError extends Error {
  readonly kind: "request" | "denied" | "expired" | "malformed" | "cancelled" | "entitlement";
  constructor(kind: DeviceFlowError["kind"]) {
    super(`Device login failed: ${kind}`);
    this.kind = kind;
  }
}

const MAX_BODY = 65_536;
const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const MIN_INTERVAL_SECONDS = 1;
const SLOW_DOWN_STEP_SECONDS = 5;
const MAX_LIFETIME_SECONDS = 11 * 365 * 86_400;

function formHeaders(flow: DeviceFlow): Record<string, string> {
  return {
    accept: "application/json",
    "content-type": "application/x-www-form-urlencoded",
    ...flow.headers,
  };
}

async function postForm(
  fetcher: typeof fetch,
  url: string,
  flow: DeviceFlow,
  fields: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      redirect: "manual",
      headers: formHeaders(flow),
      body: new URLSearchParams(fields).toString(),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
    });
  } catch {
    throw new DeviceFlowError(signal?.aborted ? "cancelled" : "request");
  }
  try {
    const text = await response.text();
    if (text.length > MAX_BODY) throw new Error("size");
    const json = JSON.parse(text) as unknown;
    if (json === null || typeof json !== "object" || Array.isArray(json)) throw new Error("shape");
    return { ok: response.ok, json: json as Record<string, unknown> };
  } catch {
    throw new DeviceFlowError("malformed");
  }
}

const positive = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;

export async function startDeviceFlow(
  flow: DeviceFlow,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<DeviceChallenge> {
  const { ok, json } = await postForm(
    fetcher,
    flow.deviceUrl,
    flow,
    { client_id: flow.clientId, ...(flow.scope === undefined ? {} : { scope: flow.scope }) },
    signal,
  );
  const deviceCode = json["device_code"];
  const userCode = json["user_code"];
  const complete = json["verification_uri_complete"];
  const verification = typeof complete === "string" ? complete : json["verification_uri"];
  if (
    !ok ||
    typeof deviceCode !== "string" ||
    typeof userCode !== "string" ||
    typeof verification !== "string" ||
    !verification.startsWith("https://") ||
    verification.length > 2048
  )
    throw new DeviceFlowError("malformed");
  return {
    deviceCode,
    userCode,
    verificationUrl: verification,
    intervalSeconds: Math.max(MIN_INTERVAL_SECONDS, positive(json["interval"], 5)),
    expiresInSeconds: positive(json["expires_in"], 900),
  };
}

function tokenFrom(
  flow: DeviceFlow,
  json: Record<string, unknown>,
  previous?: string,
): DeviceToken {
  const access = json["access_token"];
  const refresh = json["refresh_token"] ?? previous ?? access;
  const expires = json["expires_in"];
  if (typeof access !== "string" || access === "" || typeof refresh !== "string" || refresh === "")
    throw new DeviceFlowError("malformed");
  if (expires !== undefined && (typeof expires !== "number" || !(expires > 0)))
    throw new DeviceFlowError("malformed");
  return {
    accessToken: access,
    refreshToken: refresh,
    expiresInSeconds: Math.min(
      typeof expires === "number" ? expires : flow.lifetimeSeconds,
      MAX_LIFETIME_SECONDS,
    ),
  };
}

/** Polls until the person approves, honouring `slow_down`; `sleep` is injectable for tests. */
export async function pollDeviceToken(input: {
  flow: DeviceFlow;
  challenge: DeviceChallenge;
  fetcher: typeof fetch;
  clock: () => number;
  sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  signal: AbortSignal;
}): Promise<DeviceToken> {
  const { flow, challenge, signal } = input;
  const deadline = input.clock() + challenge.expiresInSeconds * 1000;
  let interval = challenge.intervalSeconds;
  while (input.clock() < deadline) {
    await input.sleep(interval * 1000, signal);
    if (signal.aborted) throw new DeviceFlowError("cancelled");
    const { json } = await postForm(
      input.fetcher,
      flow.tokenUrl,
      flow,
      { client_id: flow.clientId, device_code: challenge.deviceCode, grant_type: GRANT },
      signal,
    );
    if (typeof json["access_token"] === "string") return tokenFrom(flow, json);
    const error = json["error"];
    if (error === "authorization_pending") continue;
    if (error === "slow_down") {
      interval = Math.max(positive(json["interval"], 0), interval + SLOW_DOWN_STEP_SECONDS);
      continue;
    }
    throw new DeviceFlowError(error === "expired_token" ? "expired" : "denied");
  }
  throw new DeviceFlowError("expired");
}

export async function refreshDeviceToken(
  flow: DeviceFlow,
  refreshToken: string,
  fetcher: typeof fetch,
): Promise<DeviceToken> {
  const { ok, json } = await postForm(
    fetcher,
    flow.tokenUrl,
    flow,
    { client_id: flow.clientId, grant_type: "refresh_token", refresh_token: refreshToken },
    undefined,
  );
  if (!ok) throw new DeviceFlowError(json["error"] === "invalid_grant" ? "denied" : "request");
  return tokenFrom(flow, json, refreshToken);
}
