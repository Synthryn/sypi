/**
 * Host-owned authentication and bounded-query capabilities handed to
 * extensions.
 *
 * Every shape here is credential-free by construction: the host performs the
 * flow and returns only what an extension may hold or display.
 */

import type { TSchema } from "typebox";
import type { ProviderCacheStateReceipt } from "../side-request.ts";

export type ProviderAuthMethod = "oauth" | "api-key" | "enterprise";

/** Credential-free declaration from the host's canonical provider catalog. */
export interface ProviderAuthCatalogEntry {
  readonly provider: string;
  readonly name: string;
  readonly preferredMethod: ProviderAuthMethod;
  readonly fallbackMethods: readonly ProviderAuthMethod[];
  readonly risk: string;
}

/** Credential state safe to expose outside the host. */
export interface ProviderAuthStatus {
  readonly provider: string;
  readonly configured: boolean;
  readonly method?: ProviderAuthMethod;
}

export type ProviderAuthRequest =
  | { readonly op: "catalog" }
  | { readonly op: "status"; readonly provider: string }
  | { readonly op: "authenticate"; readonly provider: string; readonly method?: ProviderAuthMethod }
  | { readonly op: "remove"; readonly provider: string };

export type ProviderAuthResult =
  | { readonly op: "catalog"; readonly providers: readonly ProviderAuthCatalogEntry[] }
  | { readonly op: "status"; readonly status: ProviderAuthStatus }
  | { readonly op: "authenticate"; readonly status: ProviderAuthStatus }
  | { readonly op: "remove"; readonly status: ProviderAuthStatus };

/** Host-executed provider authentication; credentials never cross this boundary. */
export type ProviderAuthHost = (request: ProviderAuthRequest) => Promise<ProviderAuthResult>;

/** Capability-safe OAuth token material returned to an extension. */
export interface ExtensionOAuthTokens {
  readonly access: string;
  readonly refresh?: string;
  readonly expires?: number;
}

/** Public device-code fields an extension may display during authorization. */
export interface ExtensionOAuthDeviceCode {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string;
  readonly intervalSeconds?: number;
  readonly expiresInSeconds?: number;
}

/** OS credential operations available to an extension-owned integration. */
export interface ExtensionCredentialHost {
  get(service: string, account: string): Promise<string | undefined>;
  set(service: string, account: string, secret: string): Promise<void>;
  delete(service: string, account: string): Promise<boolean>;
}

/** Host-owned OAuth transport and credential capability for extensions. */
export interface ExtensionOAuthHost {
  readonly credentials: ExtensionCredentialHost;
  authorizeDevice(request: {
    readonly deviceAuthUrl: string;
    readonly tokenUrl: string;
    readonly clientId: string;
    readonly scopes?: readonly string[];
    readonly deviceParams?: Readonly<Record<string, string>>;
    readonly tokenParams?: Readonly<Record<string, string>>;
    readonly headers?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    onDeviceCode(info: ExtensionOAuthDeviceCode): void;
  }): Promise<ExtensionOAuthTokens>;
  authorizeCode(request: {
    readonly authUrl: string;
    readonly tokenUrl: string;
    readonly clientId: string;
    readonly clientSecret?: string;
    readonly redirectUri: string;
    readonly scopes?: readonly string[];
    readonly authParams?: Readonly<Record<string, string>>;
    readonly tokenParams?: Readonly<Record<string, string>>;
    readonly tokenHeaders?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
    onAuthUrl(url: string): void;
  }): Promise<ExtensionOAuthTokens>;
  refreshCode(request: {
    readonly tokenUrl: string;
    readonly clientId: string;
    readonly clientSecret?: string;
    readonly refreshToken: string;
    readonly tokenParams?: Readonly<Record<string, string>>;
    readonly tokenHeaders?: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
  }): Promise<ExtensionOAuthTokens>;
}

export interface CheapQueryRequest {
  /** User content for one bounded, tool-free background query. */
  readonly prompt: string;
  /** Optional system instruction. Provider, model, credentials, transport, and token limits remain host-owned. */
  readonly system?: string;
  /** Optional schema the returned JSON must satisfy. */
  readonly schema?: TSchema;
}

export type CheapQueryUnavailableReason =
  | "disabled"
  | "provider"
  | "budget"
  | "cancelled"
  | "failed";

export type CheapQueryResult =
  | { readonly status: "ok"; readonly text: string; readonly receipt: ProviderCacheStateReceipt }
  | { readonly status: "unavailable"; readonly reason: CheapQueryUnavailableReason };

/** Host-executed bounded query. No credential, model, token-limit, or transport inputs cross this boundary. */
export type CheapQueryHost = (request: CheapQueryRequest) => Promise<CheapQueryResult>;
