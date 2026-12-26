import type { CredentialBinding } from "./credentials.ts";
import type { RouteSettings } from "./native-provider.ts";
import type { ProviderModelInfo } from "./model-info.ts";

/** The request a dialect hands the account transport, after the credential is in its headers. */
export interface HostRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: RequestInit["body"];
  readonly signal: AbortSignal | null | undefined;
}

export interface HostContext {
  readonly fetcher: typeof fetch;
  /** The bearer or API key the account holds. */
  readonly token: string;
  readonly binding: CredentialBinding;
  readonly settings: RouteSettings;
  readonly now: () => number;
  /** Registers a credential derived at send time, so it is stripped from anything projected. */
  readonly protect: (value: string) => void;
}

/** What a host's own model listing needs: the account's secret and a fetcher. */
export interface HostListing {
  readonly token: string;
  readonly fetcher: typeof fetch;
  readonly signal: AbortSignal | undefined;
}

/**
 * A host whose wire differs from the dialect's own: it receives exactly the request the dialect
 * built (and refuses any other destination) and answers with a response the dialect can parse.
 * Everything host-specific (token exchange, envelopes, framing) stays in the provider folder.
 */
export interface HostTransport {
  readonly label: string;
  /** Whether the dialect's URL is the one this host rewrites. */
  readonly accepts: (url: string) => boolean;
  /** Account settings the transport interpolates, with the pattern each must match. */
  readonly routeSettings: Readonly<Record<string, RegExp>>;
  /** The listing address for an account, when it depends on the account's settings. */
  readonly modelsUrl?: (settings: RouteSettings) => string;
  /** A listing the host reads itself (its wire is not the dialect's); a refused key throws. */
  readonly listModels?: (input: HostListing) => Promise<ProviderModelInfo[]>;
  readonly send: (request: HostRequest, context: HostContext) => Promise<Response>;
}

/**
 * Fetch options every host-side call uses: a redirect is returned, never followed, so a credential never follows one.
 * Not `"error"`: on Node 22 an abort no longer reaches such a request once its Request object is garbage collected.
 */
export const NO_REDIRECT = { redirect: "manual" } as const;

export function bodyText(body: RequestInit["body"]): string {
  if (typeof body !== "string") throw new Error("Provider request body must be JSON text");
  return body;
}

export function refuseDestination(label: string): never {
  throw new Error(`${label} request does not match its provider route`);
}
