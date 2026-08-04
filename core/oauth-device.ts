/**
 * sypi-core/oauth-device — RFC-8628 device-authorization flow. Absorbed into
 * @synthryn/sypi-coding-agent; this root module is a re-export shim so legacy
 * `../../core/*` imports keep resolving.
 */
export {
  OAuthError,
  deviceLogin,
  refreshTokens,
  type DeviceCodeInfo,
  type DeviceLoginConfig,
  type OAuthTokens,
  type RefreshConfig,
} from "@synthryn/sypi-coding-agent";
