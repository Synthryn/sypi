/**
 * sypi-core/provider-auth — one declarative spec per provider describing how
 * its subscription login runs and what honest identity it presents. Absorbed
 * into @synthryn/sypi-coding-agent; this root module is a re-export shim so
 * legacy `../../core/*` imports keep resolving.
 */
export {
  buildProviderOAuth,
  installProviderAuth,
  installProviderAuthCatalog,
  installResolvedProviderAuth,
  providerAuthDiscovery,
  providerAuthModes,
  providerAuthSpec,
  providerAuthSpecs,
  registerProviderAuth,
  resetProviderAuthRegistry,
  toProviderCredentials,
  validateProviderAuthSpec,
  type AuthCodeGrant,
  type CustomGrant,
  type DeviceCodeGrant,
  type GrantContext,
  type ProviderAuthAlternative,
  type ProviderAuthConfigurationContext,
  type ProviderAuthConfigurationResolver,
  type ProviderAuthDiscovery,
  type ProviderAuthRegistration,
  type ProviderAuthSpec,
  type ProviderAuthTransport,
  type ProviderCredentials,
  type ProviderGrant,
  type ProviderInstall,
  type ProviderLoginCallbacks,
  type ProviderOAuth,
  type ProvisionContext,
  type RefreshContext,
} from "@synthryn/sypi-coding-agent";
