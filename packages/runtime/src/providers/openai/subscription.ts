// UNVERIFIED-OFFLINE: registrations and endpoints require optional vendor verification.
export const openaiSubscription = {
  oauth: {
    authorize: "https://auth.openai.com/oauth/authorize",
    token: "https://auth.openai.com/oauth/token",
    clientId: "app_EMoamEEZ73f0CkXaXp7hrann",
    redirect: "http://localhost:1455/auth/callback",
    scopes: "openid profile email offline_access",
  },
  authorizeParams: { id_token_add_organizations: "true", originator: "sypi" },
  adapterEndpoint: "https://api.openai.com/v1/responses",
  inference: "https://chatgpt.com/backend-api/codex/responses",
  usageHeaders: [
    {
      name: "primary",
      utilization: "x-codex-primary-used-percent",
      reset: "x-codex-primary-reset-at",
      resetAfter: "x-codex-primary-reset-after-seconds",
      minutesHeader: "x-codex-primary-window-minutes",
    },
    {
      name: "secondary",
      utilization: "x-codex-secondary-used-percent",
      reset: "x-codex-secondary-reset-at",
      resetAfter: "x-codex-secondary-reset-after-seconds",
      minutesHeader: "x-codex-secondary-window-minutes",
    },
  ],
  headers: { "OpenAI-Beta": "responses=experimental", originator: "sypi" },
  accountHeader: "ChatGPT-Account-Id",
  accountNamespace: "https://api.openai.com/auth",
  accountClaim: "chatgpt_account_id",
} as const;

// The device-code sign-in for a ChatGPT subscription, for hosts without a browser.
export const openaiDeviceLogin = {
  userCode: "https://auth.openai.com/api/accounts/deviceauth/usercode",
  token: "https://auth.openai.com/api/accounts/deviceauth/token",
  redirect: "https://auth.openai.com/deviceauth/callback",
  verify: "https://auth.openai.com/codex/device",
} as const;
