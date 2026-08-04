/**
 * sypi-core/identity-witness — lets a provider publish its real outgoing
 * header map so an observer can verify first-party identity without importing
 * it directly. Absorbed into @synthryn/sypi-coding-agent; this root module is
 * a re-export shim so legacy `../../core/*` imports keep resolving.
 */
export {
  REDACTED_HEADER_VALUE,
  onIdentityObservation,
  publishIdentityObservation,
  redactCredentialHeaders,
  resetIdentityWitness,
  type IdentityObservation,
  type IdentityObservationListener,
} from "@synthryn/sypi-coding-agent";
