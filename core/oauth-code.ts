/**
 * sypi-core/oauth-code — RFC-6749 authorization-code flow with PKCE. Absorbed
 * into @synthryn/sypi-coding-agent; this root module is a re-export shim so
 * legacy `../../core/*` imports keep resolving.
 */
export {
  authCodeLogin,
  loopbackRedirectUri,
  pastedCallbackWaiter,
  refreshAuthCodeTokens,
  type AuthCodeCallbackResult,
  type AuthCodeCallbackWaiter,
  type AuthCodeLoginConfig,
  type AuthCodePasteReader,
  type AuthCodeRefreshConfig,
} from "@synthryn/sypi-coding-agent";
