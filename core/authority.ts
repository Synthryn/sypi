/**
 * sypi-core/authority — the repository's view of the tool-call authority.
 *
 * The mechanism lives beside the agent loop that calls it, in the vendored tree, because that
 * package builds with `rootDir: src` and cannot import this directory. This module re-exports it so
 * extensions have one canonical import for registering a policy source, reading the ceiling they
 * were granted, and recording a posture change.
 *
 * Scope, because every caller inherits it: this authorizes tool calls the model asks for. Extension
 * code is outside its view wherever it lives - see [[core/audit]] for what is recorded instead.
 */
export {
  AUTHORITY_CEILING_ENV,
  authorityBypassed,
  authorityCeiling,
  authorizeToolCall,
  childCeiling,
  clampPosture,
  clearAuthorityLedger,
  currentSessionPosture,
  GATE_CLASS_CONTRACT,
  hasCorePermissionAuthorityService,
  POSTURE_ORDER,
  recordPostureChange,
  registerAuthorityDecider,
  resetAuthoritySession,
  resetToolAuthority,
  setAuthorityBypass,
  setSessionPosture,
  type AuthorityCeiling,
  type AuthorityDecider,
  type AuthorityRequest,
  type AuthorityVerdict,
  type GateClass,
} from "@synthryn/sypi-coding-agent";
