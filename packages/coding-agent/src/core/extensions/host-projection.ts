/**
 * Host-boundary projections - validate and freeze extension-facing host
 * requests and results to only their declared fields.
 */
import type {
  CheapQueryRequest,
  CheapQueryResult,
  ExtensionOAuthDeviceCode,
  ExtensionOAuthHost,
  ExtensionOAuthTokens,
  ProviderAuthCatalogEntry,
  ProviderAuthMethod,
  ProviderAuthRequest,
  ProviderAuthResult,
  ProviderAuthStatus,
} from "./types.ts";

export function projectCheapQueryRequest(
  request: CheapQueryRequest,
): CheapQueryRequest | undefined {
  if (typeof request !== "object" || request === null || typeof request.prompt !== "string")
    return undefined;
  if (request.system !== undefined && typeof request.system !== "string") return undefined;
  return Object.freeze({
    prompt: request.prompt,
    ...(request.system === undefined ? {} : { system: request.system }),
    ...(request.schema === undefined ? {} : { schema: request.schema }),
  });
}

export function projectCheapQueryResult(result: CheapQueryResult): CheapQueryResult {
  const receipt = result.status === "ok" ? result.receipt : undefined;
  if (
    result.status === "ok" &&
    typeof result.text === "string" &&
    receipt !== undefined &&
    receipt.prefix.algorithm === "sha256" &&
    /^[a-f0-9]{64}$/u.test(receipt.prefix.digest) &&
    /^[a-f0-9]{32}$/u.test(receipt.sideRequestId) &&
    ["hit", "partial", "miss", "uncached"].includes(receipt.state) &&
    [receipt.cacheRead, receipt.cacheWrite, receipt.uncachedInput].every(
      (value) => Number.isFinite(value) && value >= 0,
    )
  ) {
    const prefix = Object.freeze({
      algorithm: "sha256" as const,
      digest: receipt.prefix.digest,
    });
    const projectedReceipt = Object.freeze({
      prefix,
      sideRequestId: receipt.sideRequestId,
      state: receipt.state,
      cacheRead: receipt.cacheRead,
      cacheWrite: receipt.cacheWrite,
      uncachedInput: receipt.uncachedInput,
    });
    return Object.freeze({ status: "ok", text: result.text, receipt: projectedReceipt });
  }
  const reason = result.status === "unavailable" ? result.reason : "failed";
  if (["disabled", "provider", "budget", "cancelled", "failed"].includes(reason)) {
    return Object.freeze({ status: "unavailable", reason });
  }
  return Object.freeze({ status: "unavailable", reason: "failed" });
}

const PROVIDER_AUTH_METHODS: readonly ProviderAuthMethod[] = ["oauth", "api-key", "enterprise"];

const isProviderAuthMethod = (value: unknown): value is ProviderAuthMethod =>
  typeof value === "string" && (PROVIDER_AUTH_METHODS as readonly string[]).includes(value);

const requireProviderAuthString = (value: unknown, field: string): string => {
  if (typeof value !== "string") throw new Error(`provider-auth: invalid ${field}`);
  return value;
};

const requireOAuthString = (value: unknown, field: string): string => {
  if (typeof value !== "string" || value === "")
    throw new Error(`extension-oauth: invalid ${field}`);
  return value;
};

const requireOAuthTimeout = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error("extension-oauth: invalid timeout");
  }
  return value;
};

function projectOAuthRecord(
  value: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const projected: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    projected[requireOAuthString(key, "parameter name")] = requireOAuthString(
      entry,
      "parameter value",
    );
  }
  return Object.freeze(projected);
}

function projectOAuthTokens(tokens: ExtensionOAuthTokens): ExtensionOAuthTokens {
  const access = requireOAuthString(tokens.access, "access token");
  const refresh = tokens.refresh;
  const expires = tokens.expires;
  if (refresh !== undefined && typeof refresh !== "string") {
    throw new Error("extension-oauth: invalid refresh token");
  }
  if (expires !== undefined && !Number.isFinite(expires)) {
    throw new Error("extension-oauth: invalid expiry");
  }
  return Object.freeze({
    access,
    ...(refresh === undefined ? {} : { refresh }),
    ...(expires === undefined ? {} : { expires }),
  });
}

export function projectOAuthHost(host: ExtensionOAuthHost): ExtensionOAuthHost {
  return Object.freeze({
    credentials: Object.freeze({
      get: async (service: string, account: string) =>
        await host.credentials.get(
          requireOAuthString(service, "credential service"),
          requireOAuthString(account, "credential account"),
        ),
      set: async (service: string, account: string, secret: string) => {
        await host.credentials.set(
          requireOAuthString(service, "credential service"),
          requireOAuthString(account, "credential account"),
          requireOAuthString(secret, "credential secret"),
        );
      },
      delete: async (service: string, account: string) =>
        await host.credentials.delete(
          requireOAuthString(service, "credential service"),
          requireOAuthString(account, "credential account"),
        ),
    }),
    authorizeDevice: async (request: Parameters<ExtensionOAuthHost["authorizeDevice"]>[0]) => {
      if (typeof request.onDeviceCode !== "function") {
        throw new Error("extension-oauth: invalid device-code callback");
      }
      const tokens = await host.authorizeDevice(
        Object.freeze({
          deviceAuthUrl: requireOAuthString(request.deviceAuthUrl, "device authorization endpoint"),
          tokenUrl: requireOAuthString(request.tokenUrl, "token endpoint"),
          clientId: requireOAuthString(request.clientId, "client id"),
          ...(request.scopes === undefined
            ? {}
            : {
                scopes: Object.freeze(
                  request.scopes.map((scope) => requireOAuthString(scope, "scope")),
                ),
              }),
          ...(request.deviceParams === undefined
            ? {}
            : { deviceParams: projectOAuthRecord(request.deviceParams) }),
          ...(request.tokenParams === undefined
            ? {}
            : { tokenParams: projectOAuthRecord(request.tokenParams) }),
          ...(request.headers === undefined
            ? {}
            : { headers: projectOAuthRecord(request.headers) }),
          ...(request.timeoutMs === undefined
            ? {}
            : { timeoutMs: requireOAuthTimeout(request.timeoutMs) }),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
          onDeviceCode: (info: ExtensionOAuthDeviceCode) =>
            request.onDeviceCode(
              Object.freeze({
                userCode: requireOAuthString(info.userCode, "user code"),
                verificationUri: requireOAuthString(info.verificationUri, "verification uri"),
                ...(info.verificationUriComplete === undefined
                  ? {}
                  : {
                      verificationUriComplete: requireOAuthString(
                        info.verificationUriComplete,
                        "complete verification uri",
                      ),
                    }),
                ...(info.intervalSeconds === undefined
                  ? {}
                  : { intervalSeconds: requireOAuthTimeout(info.intervalSeconds) }),
                ...(info.expiresInSeconds === undefined
                  ? {}
                  : { expiresInSeconds: requireOAuthTimeout(info.expiresInSeconds) }),
              }),
            ),
        }),
      );
      return projectOAuthTokens(tokens);
    },
    authorizeCode: async (request: Parameters<ExtensionOAuthHost["authorizeCode"]>[0]) => {
      if (typeof request.onAuthUrl !== "function") {
        throw new Error("extension-oauth: invalid authorization callback");
      }
      const tokens = await host.authorizeCode(
        Object.freeze({
          authUrl: requireOAuthString(request.authUrl, "authorization endpoint"),
          tokenUrl: requireOAuthString(request.tokenUrl, "token endpoint"),
          clientId: requireOAuthString(request.clientId, "client id"),
          ...(request.clientSecret === undefined
            ? {}
            : { clientSecret: requireOAuthString(request.clientSecret, "client secret") }),
          redirectUri: requireOAuthString(request.redirectUri, "redirect uri"),
          ...(request.scopes === undefined
            ? {}
            : {
                scopes: Object.freeze(
                  request.scopes.map((scope: string) => requireOAuthString(scope, "scope")),
                ),
              }),
          ...(request.authParams === undefined
            ? {}
            : { authParams: projectOAuthRecord(request.authParams) }),
          ...(request.tokenParams === undefined
            ? {}
            : { tokenParams: projectOAuthRecord(request.tokenParams) }),
          ...(request.tokenHeaders === undefined
            ? {}
            : { tokenHeaders: projectOAuthRecord(request.tokenHeaders) }),
          ...(request.timeoutMs === undefined
            ? {}
            : { timeoutMs: requireOAuthTimeout(request.timeoutMs) }),
          // oxlint-disable-next-line typescript/unbound-method -- request callbacks are closures; onAuthUrl never uses this
          onAuthUrl: request.onAuthUrl,
        }),
      );
      return projectOAuthTokens(tokens);
    },
    refreshCode: async (request: Parameters<ExtensionOAuthHost["refreshCode"]>[0]) =>
      projectOAuthTokens(
        await host.refreshCode(
          Object.freeze({
            tokenUrl: requireOAuthString(request.tokenUrl, "token endpoint"),
            clientId: requireOAuthString(request.clientId, "client id"),
            ...(request.clientSecret === undefined
              ? {}
              : { clientSecret: requireOAuthString(request.clientSecret, "client secret") }),
            refreshToken: requireOAuthString(request.refreshToken, "refresh token"),
            ...(request.tokenParams === undefined
              ? {}
              : { tokenParams: projectOAuthRecord(request.tokenParams) }),
            ...(request.tokenHeaders === undefined
              ? {}
              : { tokenHeaders: projectOAuthRecord(request.tokenHeaders) }),
            ...(request.timeoutMs === undefined
              ? {}
              : { timeoutMs: requireOAuthTimeout(request.timeoutMs) }),
          }),
        ),
      ),
  });
}

/** Project a request to only declared fields so nothing extra reaches the host. */
export const projectProviderAuthRequest = (request: ProviderAuthRequest): ProviderAuthRequest => {
  const op = request.op;
  switch (op) {
    case "catalog":
      return Object.freeze({ op: "catalog" });
    case "status":
      return Object.freeze({
        op: "status",
        provider: requireProviderAuthString(request.provider, "request provider"),
      });
    case "authenticate": {
      const provider = requireProviderAuthString(request.provider, "request provider");
      const method = request.method;
      if (method === undefined) return Object.freeze({ op: "authenticate", provider });
      if (!isProviderAuthMethod(method)) throw new Error("provider-auth: invalid request method");
      return Object.freeze({ op: "authenticate", provider, method });
    }
    case "remove":
      return Object.freeze({
        op: "remove",
        provider: requireProviderAuthString(request.provider, "request provider"),
      });
    default:
      throw new Error("provider-auth: invalid request op");
  }
};

const projectProviderAuthStatus = (status: ProviderAuthStatus): ProviderAuthStatus => {
  const provider = requireProviderAuthString(status.provider, "result provider");
  const configured = status.configured;
  const method = status.method;
  return Object.freeze(
    isProviderAuthMethod(method) ? { provider, configured, method } : { provider, configured },
  );
};

const projectProviderAuthCatalogEntry = (
  entry: ProviderAuthCatalogEntry,
): ProviderAuthCatalogEntry => {
  const preferredMethod = entry.preferredMethod;
  if (!isProviderAuthMethod(preferredMethod))
    throw new Error("provider-auth: invalid result method");
  const fallbackSource: readonly unknown[] = Array.isArray(entry.fallbackMethods)
    ? entry.fallbackMethods
    : [];
  return Object.freeze({
    provider: requireProviderAuthString(entry.provider, "result provider"),
    name: requireProviderAuthString(entry.name, "result name"),
    preferredMethod,
    fallbackMethods: Object.freeze(fallbackSource.filter(isProviderAuthMethod)),
    risk: requireProviderAuthString(entry.risk, "result risk"),
  });
};

/** Project a host result to only declared fields so nothing extra reaches the extension. */
export const projectProviderAuthResult = (result: ProviderAuthResult): ProviderAuthResult => {
  const op = result.op;
  switch (op) {
    case "catalog":
      return Object.freeze({
        op: "catalog",
        providers: Object.freeze(
          (Array.isArray(result.providers) ? result.providers : []).map(
            projectProviderAuthCatalogEntry,
          ),
        ),
      });
    case "status":
      return Object.freeze({ op: "status", status: projectProviderAuthStatus(result.status) });
    case "authenticate":
      return Object.freeze({
        op: "authenticate",
        status: projectProviderAuthStatus(result.status),
      });
    case "remove":
      return Object.freeze({ op: "remove", status: projectProviderAuthStatus(result.status) });
    default:
      throw new Error("provider-auth: invalid result op");
  }
};
