import type { ExtensionAPI, ExtensionOAuthHost } from "@synthryn/sypi-coding-agent/extension-api";
import type { OAuthCredentials } from "@synthryn/sypi-ai/compat";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { kimiIdentityHeaders, resolveKimiHome, type KimiIdentity } from "./identity.ts";

export const KIMI_DEVICE_AUTH_URL = "https://auth.kimi.com/api/oauth/device_authorization";
export const KIMI_TOKEN_URL = "https://auth.kimi.com/api/oauth/token";
export const KIMI_CLIENT_ID = "17e5f671-d194-4dfb-9706-5516cb48c098";

export interface KimiAuthSpec {
  readonly provider: "kimi-coding";
  readonly name: "Kimi Code (subscription)";
  readonly clientId: string;
  readonly deviceAuthUrl: string;
  readonly tokenUrl: string;
  readonly identity: () => Record<string, string>;
}

export function kimiAuthSpec(identity?: KimiIdentity): KimiAuthSpec {
  return {
    provider: "kimi-coding",
    name: "Kimi Code (subscription)",
    clientId: KIMI_CLIENT_ID,
    deviceAuthUrl: KIMI_DEVICE_AUTH_URL,
    tokenUrl: KIMI_TOKEN_URL,
    identity: () => kimiIdentityHeaders(identity),
  };
}

export interface KimiCliSession {
  readonly access: string;
  readonly refresh: string;
  readonly expires: number;
}

function readTrimmedFile(path: string): string | undefined {
  try {
    const text = readFileSync(path, "utf8").trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

export function readKimiCliSession(home: string = resolveKimiHome()): KimiCliSession | undefined {
  const raw = readTrimmedFile(join(home, "credentials", "kimi-code.json"));
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Readonly<Record<string, unknown>>;
  const access = record["access_token"];
  const refresh = record["refresh_token"];
  const expiresAt = record["expires_at"];
  if (typeof access !== "string" || access === "") return undefined;
  if (typeof refresh !== "string" || refresh === "") return undefined;
  return {
    access,
    refresh,
    expires: typeof expiresAt === "number" && Number.isFinite(expiresAt) ? expiresAt * 1_000 : 0,
  };
}

type ProviderOAuth = NonNullable<Parameters<ExtensionAPI["registerProvider"]>[1]["oauth"]>;

export interface KimiOAuthOptions {
  readonly home?: string;
  readonly identity?: KimiIdentity;
  readonly now?: () => number;
}

function requireLoginTokens(
  tokens: Awaited<ReturnType<ExtensionOAuthHost["authorizeDevice"]>>,
): OAuthCredentials {
  if (tokens.refresh === undefined || tokens.refresh === "") {
    throw new Error("provider:kimi OAuth response carries no refresh token");
  }
  if (tokens.expires === undefined || !Number.isFinite(tokens.expires)) {
    throw new Error("provider:kimi OAuth response carries no expiry");
  }
  return { access: tokens.access, refresh: tokens.refresh, expires: tokens.expires };
}

export function buildKimiOAuth(
  host: ExtensionOAuthHost,
  options: KimiOAuthOptions = {},
): ProviderOAuth {
  const spec = kimiAuthSpec(options.identity);
  const home = options.home ?? resolveKimiHome();
  const now = options.now ?? Date.now;
  return {
    name: spec.name,
    async login(callbacks) {
      const session = readKimiCliSession(home);
      if (session !== undefined) {
        callbacks.onProgress?.("Found an existing Kimi Code CLI session, reusing it.");
        if (session.expires > now() + 60_000) {
          return { access: session.access, refresh: session.refresh, expires: session.expires };
        }
        try {
          const refreshed = await host.refreshCode({
            tokenUrl: spec.tokenUrl,
            clientId: spec.clientId,
            refreshToken: session.refresh,
            tokenHeaders: spec.identity(),
          });
          return {
            access: refreshed.access,
            refresh: refreshed.refresh ?? session.refresh,
            expires: refreshed.expires ?? session.expires,
          };
        } catch {
          callbacks.onProgress?.("Kimi Code CLI session could not be refreshed; starting sign-in.");
        }
      }
      return requireLoginTokens(
        await host.authorizeDevice({
          deviceAuthUrl: spec.deviceAuthUrl,
          tokenUrl: spec.tokenUrl,
          clientId: spec.clientId,
          headers: spec.identity(),
          signal: callbacks.signal,
          onDeviceCode: (info) => {
            callbacks.onDeviceCode({
              userCode: info.userCode,
              verificationUri: info.verificationUri,
              ...(info.intervalSeconds === undefined
                ? {}
                : { intervalSeconds: info.intervalSeconds }),
              ...(info.expiresInSeconds === undefined
                ? {}
                : { expiresInSeconds: info.expiresInSeconds }),
            });
            callbacks.onAuth({
              url: info.verificationUriComplete ?? info.verificationUri,
              instructions: `enter code ${info.userCode}`,
            });
          },
        }),
      );
    },
    async refreshToken(credentials) {
      if (credentials.refresh === "") return credentials;
      const refreshed = await host.refreshCode({
        tokenUrl: spec.tokenUrl,
        clientId: spec.clientId,
        refreshToken: credentials.refresh,
        tokenHeaders: spec.identity(),
      });
      return {
        ...credentials,
        access: refreshed.access,
        refresh: refreshed.refresh ?? credentials.refresh,
        expires: refreshed.expires ?? credentials.expires,
      };
    },
    getApiKey(credentials) {
      return credentials.access;
    },
  };
}
