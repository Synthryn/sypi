/**
 * jardopi-kimi-oauth — Kimi (kimi-coding) subscription OAuth (T-184).
 *
 * Pi's `kimi-coding` provider is API-key only and speaks the Anthropic
 * `/coding/v1/messages` protocol. This re-registers the provider with the
 * OpenAI-compatible `/coding/v1/chat/completions` endpoint (cleaner
 * `role:"tool"` results) and attaches an RFC-8628 device-code login built on
 * `core/oauth-device`, so `/login kimi-coding` puts Kimi on the subscription.
 * `KIMI_API_KEY` stays as the pay-per-token fallback. An existing official-CLI
 * session at `~/.kimi-code/credentials/kimi-code.json` is reused read-only.
 * Endpoints are host-pinned to `auth.kimi.com` / `api.kimi.com`; outbound
 * identity is the official Kimi Code CLI (client id, `kimi-code-cli/*` UA and
 * `X-Msh-*` headers) — never `jardopi` (L6). Ported from
 * Leechael/pi-provider-kimi-code, trimmed to the jardopi surface.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
  ThinkingLevel,
  ThinkingLevelMap,
} from "@earendil-works/pi-ai/compat";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, machine, release } from "node:os";
import { join } from "node:path";
import {
  activeProfile,
  deviceLogin,
  readExtConfig,
  readProfile,
  refreshTokens,
  stateDir,
  type OAuthTokens,
} from "../../core/index.ts";

/** Host-pinned to the official Kimi domains. Not overridable. */
export const KIMI_DEVICE_AUTH_URL = "https://auth.kimi.com/api/oauth/device_authorization";
export const KIMI_TOKEN_URL = "https://auth.kimi.com/api/oauth/token";
export const KIMI_BASE_URL = "https://api.kimi.com/coding/v1";
/** Official Kimi Code CLI OAuth client id (L6 — fixed, never `jardopi`). */
export const KIMI_CLIENT_ID = "17e5f671-d194-4dfb-9706-5516cb48c098";
/** Upstream kimi-code CLI version mirrored into the identity headers. */
export const KIMI_UPSTREAM_VERSION = "0.26.0";
export const KIMI_USER_AGENT = `kimi-code-cli/${KIMI_UPSTREAM_VERSION}`;
export const KIMI_PLATFORM = "kimi_code_cli";
/**
 * Custom api id so our streamSimple wrapper never overrides Pi's built-in
 * `openai-completions` handler for other providers.
 */
export const KIMI_API = "kimi-openai-completions";
export const PROVIDER_ID = "kimi-coding";

// ---------------------------------------------------------------------------
// First-party identity (L6): device model / id + X-Msh-* headers
// ---------------------------------------------------------------------------

/** Canonical OS names used by Kimi Code identity headers. */
const SYSTEM_NAME: Record<string, string> = {
  aix: "AIX",
  freebsd: "FreeBSD",
  linux: "Linux",
  openbsd: "OpenBSD",
  sunos: "SunOS",
};

export interface DeviceModelInput {
  platform: NodeJS.Platform;
  release: string;
  arch: string;
  /** macOS productVersion (e.g. "15.2"). Only used on darwin. */
  macVersion?: string;
}

/** Mirror of the official CLI's device-model formatting (pure, for tests). */
export function computeDeviceModel(input: DeviceModelInput): string {
  const { platform, arch, macVersion } = input;
  if (platform === "darwin") {
    const version = macVersion !== undefined && macVersion !== "" ? macVersion : input.release;
    if (version !== "" && arch !== "") return `macOS ${version} ${arch}`;
    if (version !== "") return `macOS ${version}`;
    return `macOS ${arch}`.trim();
  }
  if (platform === "win32") {
    // Windows 11 still reports kernel "10.0.xxxxx"; build >= 22000 means 11.
    const parts = input.release.split(".");
    let label = parts[0] ?? "";
    if (label === "10" && parts.length >= 3) {
      const build = Number.parseInt(parts[2] ?? "", 10);
      if (!Number.isNaN(build) && build >= 22000) label = "11";
    }
    if (label !== "" && arch !== "") return `Windows ${label} ${arch}`;
    if (label !== "") return `Windows ${label}`;
    return `Windows ${arch}`.trim();
  }
  const system = SYSTEM_NAME[platform] ?? platform;
  if (input.release !== "" && arch !== "") return `${system} ${input.release} ${arch}`;
  if (input.release !== "") return `${system} ${input.release}`;
  return `${system} ${arch}`.trim();
}

/** Header values must be printable ASCII; strip anything else. */
export function asciiHeaderValue(value: string, fallback = "unknown"): string {
  const cleaned = [...value.trim()]
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code >= 0x20 && code <= 0x7e;
    })
    .join("")
    .trim();
  return cleaned === "" ? fallback : cleaned;
}

/** Non-secret kimi provider config, folded into `profile.providers.kimi` (T-272). */
export interface KimiProviderConfig {
  /** Official Kimi Code CLI home for read-only session reuse; env `KIMI_CODE_HOME` overrides. */
  home: string;
}

/** Default official-CLI home when neither profile nor env sets one. */
function defaultKimiCodeHome(): string {
  return join(homedir(), ".kimi-code");
}

/**
 * Resolve the official CLI's home: `profile.providers.kimi.home` is the base
 * (default `~/.kimi-code`) and `KIMI_CODE_HOME` overrides it. A present-but-bad
 * profile value falls back to the default AND fires `onBadKey` once, so a
 * mistyped setting is surfaced rather than silently ignored. Read-only — the
 * official CLI's files are never written.
 */
export function resolveKimiHome(
  cwd?: string,
  onBadKey?: (message: string, key: string) => void,
): string {
  const profile = readProfile(activeProfile(cwd)) as unknown as
    | { providers?: Record<string, unknown> }
    | undefined;
  const block = profile?.providers?.["kimi"];
  const base = readExtConfig<KimiProviderConfig>(
    block,
    { home: (raw) => (typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined) },
    { home: defaultKimiCodeHome() },
    { scope: "providers.kimi", ...(onBadKey !== undefined ? { onBadKey } : {}) },
  ).home;
  const override = process.env["KIMI_CODE_HOME"]?.trim();
  return override !== undefined && override !== "" ? override : base;
}

/** The official CLI's home (profile `providers.kimi.home` / `$KIMI_CODE_HOME` / `~/.kimi-code`), read-only. */
export function kimiCodeHome(): string {
  return resolveKimiHome();
}

function readTrimmedFile(path: string): string | undefined {
  try {
    const text = readFileSync(path, "utf8").trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * Stable device id: reuse the official CLI's `device_id` when present (keeps
 * our identity consistent with it), otherwise persist one under jardopi's own
 * global state (L3 — never the official CLI's dir, never a repo).
 */
export function resolveDeviceId(home: string = kimiCodeHome()): string {
  const official = readTrimmedFile(join(home, "device_id"));
  if (official !== undefined) return official;
  const ownPath = join(stateDir("kimi"), "device_id");
  const own = readTrimmedFile(ownPath);
  if (own !== undefined) return own;
  const fresh = randomBytes(16).toString("hex");
  try {
    writeFileSync(ownPath, fresh, "utf8");
    chmodSync(ownPath, 0o600);
  } catch {
    // Best-effort persistence; an in-memory id still works for this session.
  }
  return fresh;
}

export interface KimiIdentity {
  deviceName: string;
  deviceModel: string;
  osVersion: string;
  deviceId: string;
}

function macOsProductVersion(): string | undefined {
  try {
    const version = execFileSync("/usr/bin/sw_vers", ["-productVersion"], {
      encoding: "utf-8",
      timeout: 1000,
    }).trim();
    return version === "" ? undefined : version;
  } catch {
    return undefined;
  }
}

let cachedIdentity: KimiIdentity | undefined;

function defaultIdentity(): KimiIdentity {
  if (cachedIdentity === undefined) {
    const macVersion = process.platform === "darwin" ? macOsProductVersion() : undefined;
    cachedIdentity = {
      deviceName: hostname(),
      deviceModel: computeDeviceModel({
        platform: process.platform,
        release: release(),
        arch: machine(),
        ...(macVersion !== undefined ? { macVersion } : {}),
      }),
      osVersion: release(),
      deviceId: resolveDeviceId(),
    };
  }
  return cachedIdentity;
}

/** The official Kimi Code CLI request identity — never mentions jardopi. */
export function kimiIdentityHeaders(
  identity: KimiIdentity = defaultIdentity(),
): Record<string, string> {
  return {
    "User-Agent": KIMI_USER_AGENT,
    "X-Msh-Platform": KIMI_PLATFORM,
    "X-Msh-Version": KIMI_UPSTREAM_VERSION,
    "X-Msh-Device-Name": asciiHeaderValue(identity.deviceName),
    "X-Msh-Device-Model": asciiHeaderValue(identity.deviceModel),
    "X-Msh-Os-Version": asciiHeaderValue(identity.osVersion),
    "X-Msh-Device-Id": asciiHeaderValue(identity.deviceId),
  };
}

/** Wrap a fetch so every request carries the first-party identity headers. */
export function withKimiIdentity(fetchImpl: typeof fetch, identity?: KimiIdentity): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(kimiIdentityHeaders(identity))) {
      if (!headers.has(name)) headers.set(name, value);
    }
    return fetchImpl(input, { ...init, headers });
  };
}

// ---------------------------------------------------------------------------
// OAuth: device flow + read-only reuse of the official CLI session
// ---------------------------------------------------------------------------

export interface OAuthCredentialsLike {
  access: string;
  refresh?: string;
  expires?: number;
}

interface LoginCallbacks {
  onAuth: (info: { url: string }) => void;
  onPrompt?: (info: { message: string }) => Promise<string> | void;
  onProgress?: (message: string) => void;
}

export interface KimiOAuthDeps {
  deviceLogin: typeof deviceLogin;
  refreshTokens: typeof refreshTokens;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Official CLI home for session reuse; defaults to `$KIMI_CODE_HOME`/`~/.kimi-code`. */
  kimiCodeHome?: string;
}

function toCredentials(tokens: OAuthTokens): OAuthCredentialsLike {
  const creds: OAuthCredentialsLike = { access: tokens.access };
  if (tokens.refresh !== undefined) creds.refresh = tokens.refresh;
  if (tokens.expires !== undefined) creds.expires = tokens.expires;
  return creds;
}

interface KimiCliSession {
  access: string;
  refresh: string;
  /** Epoch ms. */
  expires: number;
}

/** Read `<home>/credentials/kimi-code.json` (official CLI session), read-only. */
export function readKimiCliSession(home: string = kimiCodeHome()): KimiCliSession | undefined {
  const raw = readTrimmedFile(join(home, "credentials", "kimi-code.json"));
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  const access = record["access_token"];
  const refresh = record["refresh_token"];
  if (typeof access !== "string" || access === "") return undefined;
  if (typeof refresh !== "string" || refresh === "") return undefined;
  const expiresAt = record["expires_at"];
  const expires = typeof expiresAt === "number" ? expiresAt * 1000 : 0;
  return { access, refresh, expires };
}

/** Build the provider OAuth config (login/refresh/getApiKey). Deps injectable. */
export function buildKimiOAuth(deps: KimiOAuthDeps): {
  name: string;
  login: (callbacks: LoginCallbacks) => Promise<OAuthCredentialsLike>;
  refreshToken: (credentials: OAuthCredentialsLike) => Promise<OAuthCredentialsLike>;
  getApiKey: (credentials: OAuthCredentialsLike) => string;
} {
  const fetchImpl = deps.fetchImpl ?? withKimiIdentity(fetch);
  const now = deps.now ?? Date.now;

  async function reuseCliSession(
    callbacks: LoginCallbacks,
  ): Promise<OAuthCredentialsLike | undefined> {
    const session = readKimiCliSession(deps.kimiCodeHome);
    if (session === undefined) return undefined;
    callbacks.onProgress?.("Found an existing Kimi Code CLI session, reusing it.");
    // 60s buffer so we never hand Pi a token that expires before first use.
    if (session.expires > now() + 60_000) {
      return { access: session.access, refresh: session.refresh, expires: session.expires };
    }
    // Stale access token: mint fresh tokens from its refresh token. The CLI's
    // credentials file is never written back (read-only reuse) — the new
    // tokens live only in Pi's auth.json.
    try {
      const tokens = await deps.refreshTokens({
        tokenUrl: KIMI_TOKEN_URL,
        clientId: KIMI_CLIENT_ID,
        refreshToken: session.refresh,
        fetchImpl,
        now,
      });
      return toCredentials(tokens);
    } catch {
      callbacks.onProgress?.("Kimi Code CLI session could not be refreshed; starting sign-in.");
      return undefined;
    }
  }

  return {
    name: "Kimi Code (subscription)",
    async login(callbacks) {
      const reused = await reuseCliSession(callbacks);
      if (reused !== undefined) return reused;
      const tokens = await deps.deviceLogin({
        deviceAuthUrl: KIMI_DEVICE_AUTH_URL,
        tokenUrl: KIMI_TOKEN_URL,
        clientId: KIMI_CLIENT_ID,
        fetchImpl,
        ...(deps.sleep !== undefined ? { sleep: deps.sleep } : {}),
        now,
        onCode: (info) => {
          const url = info.verificationUriComplete ?? info.verificationUri;
          callbacks.onAuth({ url });
          // Surface the user code for the manual-entry path (headless/SSH).
          void callbacks.onPrompt?.({
            message: `Kimi: open ${info.verificationUri} and enter code ${info.userCode}`,
          });
        },
      });
      return toCredentials(tokens);
    },
    async refreshToken(credentials) {
      if (credentials.refresh === undefined) return credentials;
      const tokens = await deps.refreshTokens({
        tokenUrl: KIMI_TOKEN_URL,
        clientId: KIMI_CLIENT_ID,
        refreshToken: credentials.refresh,
        fetchImpl,
        now,
      });
      return toCredentials(tokens);
    },
    getApiKey(credentials) {
      return credentials.access;
    },
  };
}

// ---------------------------------------------------------------------------
// Thinking mapping + OpenAI-protocol stream wrapper
// ---------------------------------------------------------------------------

/**
 * Pi level -> Kimi `thinking.effort` for the coding models. Kimi accepts
 * effort only inside the `thinking` object (efforts: low / high / max).
 */
export const KIMI_THINKING_LEVEL_MAP = {
  minimal: "low",
  low: "low",
  medium: "high",
  high: "high",
  xhigh: "max",
  max: "max",
} as const satisfies ThinkingLevelMap;

/** K3 advertises only `max`; null keeps thinking enabled without an effort. */
export const K3_THINKING_LEVEL_MAP = {
  minimal: null,
  low: null,
  medium: null,
  high: null,
  xhigh: "max",
  max: "max",
} as const satisfies ThinkingLevelMap;

export type KimiThinkingParam = { type: "enabled"; effort?: string } | { type: "disabled" };

/** Map a Pi thinking level to Kimi's wire `thinking` parameter. */
export function kimiThinking(
  level: ThinkingLevel | undefined,
  map?: ThinkingLevelMap,
): KimiThinkingParam {
  if (level === undefined) return { type: "disabled" };
  const effort = map?.[level];
  return typeof effort === "string" ? { type: "enabled", effort } : { type: "enabled" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type StreamSimpleFn = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

export interface KimiStreamDeps {
  /** The real OpenAI Chat Completions streamer (pi-ai's), injectable for tests. */
  delegate: StreamSimpleFn;
  identity?: KimiIdentity;
}

/**
 * Thin wrapper around pi-ai's `openai-completions` streamer: routes our
 * custom `kimi-openai-completions` api id to the OpenAI protocol, injects
 * the first-party identity headers, and rewrites Pi's `reasoning_effort`
 * into Kimi's `thinking: { type, effort }` request parameter.
 */
export function buildStreamSimpleKimi(deps: KimiStreamDeps): StreamSimpleFn {
  return (model, context, options) => {
    const wireModel = { ...model, api: "openai-completions" } as Model<Api>;
    const innerOnPayload = options?.onPayload;
    return deps.delegate(wireModel, context, {
      ...options,
      headers: {
        ...kimiIdentityHeaders(deps.identity),
        ...options?.headers,
      } as NonNullable<SimpleStreamOptions["headers"]>,
      onPayload: async (payload, payloadModel) => {
        let next: unknown = payload;
        if (isRecord(next)) {
          // Kimi accepts effort only inside `thinking`, never top-level.
          delete next["reasoning_effort"];
          next["thinking"] = kimiThinking(options?.reasoning, model.thinkingLevelMap);
        }
        if (innerOnPayload !== undefined) {
          const replaced = await innerOnPayload(next, payloadModel);
          if (replaced !== undefined) next = replaced;
        }
        return next;
      },
    });
  };
}

// ---------------------------------------------------------------------------
// Provider registration
// ---------------------------------------------------------------------------

// Pricing per million tokens in USD (platform.kimi.com/docs/pricing).
const COST_STANDARD = { input: 0.897, output: 3.724, cacheRead: 0.179, cacheWrite: 0.897 };
const COST_HIGH_SPEED = { input: 1.793, output: 7.448, cacheRead: 0.359, cacheWrite: 1.793 };

/** The subscription model catalog served by /coding/v1 (per the reference impl). */
export const KIMI_MODELS = [
  {
    id: "kimi-for-coding",
    name: "Kimi For Coding",
    reasoning: true,
    thinkingLevelMap: KIMI_THINKING_LEVEL_MAP,
    input: ["text", "image"],
    cost: COST_STANDARD,
    contextWindow: 262144,
    maxTokens: 32768,
  },
  {
    id: "kimi-for-coding-highspeed",
    name: "Kimi For Coding High Speed",
    reasoning: true,
    thinkingLevelMap: KIMI_THINKING_LEVEL_MAP,
    input: ["text", "image"],
    cost: COST_HIGH_SPEED,
    contextWindow: 262144,
    maxTokens: 32768,
  },
  {
    id: "k3",
    name: "Kimi K3",
    reasoning: true,
    thinkingLevelMap: K3_THINKING_LEVEL_MAP,
    input: ["text", "image"],
    cost: COST_STANDARD,
    contextWindow: 262144,
    maxTokens: 32768,
  },
];

export default function (pi: ExtensionAPI): void {
  // Config is resolved at load (registerProvider is synchronous). A mistyped
  // profile value is captured here and surfaced once at session start, where a
  // `ctx.ui` exists to notify the user.
  const warnings: string[] = [];
  const home = resolveKimiHome(undefined, (message) => {
    warnings.push(message);
  });
  const oauth = buildKimiOAuth({ deviceLogin, refreshTokens, kimiCodeHome: home });
  const streamSimple = buildStreamSimpleKimi({ delegate: openAICompletionsApi().streamSimple });
  // Re-register Pi's kimi-coding provider on the OpenAI-compatible endpoint
  // with OAuth attached; `$KIMI_API_KEY` remains the non-subscription fallback.
  // Double-cast (as in jardopi-xai-oauth): our OAuth credential shape is
  // structurally compatible with the provider's generic OAuthConfig but not
  // nominally assignable through it.
  const config = {
    name: "Kimi For Coding",
    baseUrl: KIMI_BASE_URL,
    apiKey: "$KIMI_API_KEY",
    api: KIMI_API,
    streamSimple,
    headers: kimiIdentityHeaders(),
    models: KIMI_MODELS,
    oauth,
  } as unknown as Parameters<ExtensionAPI["registerProvider"]>[1];
  pi.registerProvider(PROVIDER_ID, config);
  if (warnings.length > 0) {
    pi.on("session_start", (_event, ctx) => {
      for (const message of warnings) ctx.ui.notify(message, "warning");
    });
  }
}
