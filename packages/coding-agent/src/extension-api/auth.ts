/**
 * Auth surface: one declarative spec per provider describing how its
 * subscription login runs, compiled into the host's OAuth contract
 * (`buildProviderOAuth`, `installProviderAuth`), plus the standalone RFC-8628
 * device and RFC-6749 authorization-code flows extensions can drive directly.
 */

// ── declarative provider auth ──

/** Credentials this subsystem carries; the host persists the same fields. */
export type { ProviderCredentials } from "../core/provider-auth.ts";
/** The login callbacks a declared flow may use. */
export type { ProviderLoginCallbacks } from "../core/provider-auth.ts";
/** Resolved transport handed to every bespoke hook a spec supplies. */
export type { GrantContext, ProvisionContext, RefreshContext } from "../core/provider-auth.ts";
/** Declared grant shapes: device-code, auth-code, or custom. */
export type {
  DeviceCodeGrant,
  AuthCodeGrant,
  CustomGrant,
  ProviderGrant,
} from "../core/provider-auth.ts";
/** Everything one provider's subscription login is, as data. */
export type { ProviderAuthSpec } from "../core/provider-auth.ts";
/** Reject an incomplete declarative identity before it reaches the host registry. */
export { validateProviderAuthSpec } from "../core/provider-auth.ts";
/** Injectable transport and flow implementations. */
export type { ProviderAuthTransport } from "../core/provider-auth.ts";
/** The provider OAuth contract the host consumes. */
export type { ProviderOAuth } from "../core/provider-auth.ts";
/** Narrow flow tokens to stored credentials. */
export { toProviderCredentials } from "../core/provider-auth.ts";
/** Compile a spec into the login/refresh/getApiKey trio the host calls. */
export { buildProviderOAuth } from "../core/provider-auth.ts";
/** Record a spec in the central inventory, replacing any earlier registration. */
export { registerProviderAuth } from "../core/provider-auth.ts";
/** Every registered spec, ordered by provider id. */
export { providerAuthSpecs } from "../core/provider-auth.ts";
/** One registered provider's spec, or undefined when absent. */
export { providerAuthSpec } from "../core/provider-auth.ts";
/** Credential-free provider facts suitable for a picker or status surface. */
export type { ProviderAuthDiscovery, ProviderAuthAlternative } from "../core/provider-auth.ts";
/** Merge OAuth with declared non-secret alternatives for a provider picker. */
export { providerAuthModes } from "../core/provider-auth.ts";
/** Installed declarative providers without wire identity or credential details. */
export { providerAuthDiscovery } from "../core/provider-auth.ts";
/** Drop every registered spec (test isolation only). */
export { resetProviderAuthRegistry } from "../core/provider-auth.ts";
/** Optional-package-owned install and configuration types. */
export type {
  ProviderInstall,
  ProviderAuthConfigurationContext,
  ProviderAuthConfigurationResolver,
  ProviderAuthRegistration,
} from "../core/provider-auth.ts";
/** Register a declared provider with the host and record it in the inventory. */
export { installProviderAuth } from "../core/provider-auth.ts";
/** Resolve provider-local configuration without letting core own optional-package policy. */
export { installResolvedProviderAuth } from "../core/provider-auth.ts";
/** Install a declarative catalog after validating every entry as one unit. */
export { installProviderAuthCatalog } from "../core/provider-auth.ts";

// ── RFC-8628 device flow ──

/** Typed OAuth flow failure carrying an RFC-6749 error code. */
export { OAuthError } from "../core/oauth-device.ts";
/** Token material returned by a flow. */
export type { OAuthTokens } from "../core/oauth-device.ts";
/** Device-code fields a user must enter on another screen. */
export type { DeviceCodeInfo } from "../core/oauth-device.ts";
/** Config for the RFC-8628 device-authorization flow. */
export type { DeviceLoginConfig } from "../core/oauth-device.ts";
/** Run the RFC-8628 device-authorization flow to a token grant. */
export { deviceLogin } from "../core/oauth-device.ts";
/** Config for a refresh-token exchange. */
export type { RefreshConfig } from "../core/oauth-device.ts";
/** Refresh an access token through the RFC-6749 refresh grant. */
export { refreshTokens } from "../core/oauth-device.ts";

// ── RFC-6749 authorization-code flow ──

/** Loopback redirect on an ephemeral port, for clients binding a fresh port. */
export { loopbackRedirectUri } from "../core/oauth-code.ts";
/** Result of waiting for the browser redirect carrying the authorization code. */
export type {
  AuthCodeCallbackResult,
  AuthCodeCallbackWaiter,
  AuthCodePasteReader,
} from "../core/oauth-code.ts";
/** Config for the PKCE authorization-code flow. */
export type { AuthCodeLoginConfig } from "../core/oauth-code.ts";
/** Collect the authorization code by hand when no browser reaches the loopback. */
export { pastedCallbackWaiter } from "../core/oauth-code.ts";
/** Run the PKCE authorization-code flow to a token grant. */
export { authCodeLogin } from "../core/oauth-code.ts";
/** Config for refreshing an authorization-code grant. */
export type { AuthCodeRefreshConfig } from "../core/oauth-code.ts";
/** Refresh an authorization-code grant's tokens. */
export { refreshAuthCodeTokens } from "../core/oauth-code.ts";

// ── OS keyring ──

/** Storage for one secret in the OS credential store, keyed by (service, account). */
export type { CredentialStore } from "../core/credentials.ts";
/** Raised when the OS credential store itself is unreachable, not when a secret is absent. */
export { CredentialStoreUnavailableError } from "../core/credentials.ts";
/** One code path across macOS Keychain, Windows Credential Manager, and Secret Service. */
export { keyringStore } from "../core/credentials.ts";

// ── host capability contracts ──

/** Provider-auth method: "oauth" | "api-key" | "enterprise". */
export type { ProviderAuthMethod } from "../core/extensions/types.ts";
/** Credential-free declaration from the host's canonical provider catalog. */
export type { ProviderAuthCatalogEntry } from "../core/extensions/types.ts";
/** Credential state safe to expose outside the host. */
export type { ProviderAuthStatus } from "../core/extensions/types.ts";
/** Discriminated provider-auth request the host executes. */
export type { ProviderAuthRequest } from "../core/extensions/types.ts";
/** Discriminated provider-auth result; credentials never cross the boundary. */
export type { ProviderAuthResult } from "../core/extensions/types.ts";
/** Host-executed provider authentication. */
export type { ProviderAuthHost } from "../core/extensions/types.ts";
/** Capability-safe OAuth token material returned to an extension. */
export type { ExtensionOAuthTokens } from "../core/extensions/types.ts";
/** Public device-code fields an extension may display during authorization. */
export type { ExtensionOAuthDeviceCode } from "../core/extensions/types.ts";
/** OS credential operations available to an extension-owned integration. */
export type { ExtensionCredentialHost } from "../core/extensions/types.ts";
/** Host-owned OAuth transport and credential capability for extensions. */
export type { ExtensionOAuthHost } from "../core/extensions/types.ts";
