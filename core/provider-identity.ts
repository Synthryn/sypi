/**
 * sypi-core/provider-identity — declared wire-identity validation. Absorbed
 * into @synthryn/sypi-coding-agent; this root module is a re-export shim so
 * legacy `../../core/*` imports keep resolving.
 */
export {
  FIRST_PARTY_IDENTITY_PROVIDER,
  resolveIdentity,
  validateIdentityHeaders,
  withIdentityHeaders,
  type ProviderIdentity,
} from "@synthryn/sypi-coding-agent";
