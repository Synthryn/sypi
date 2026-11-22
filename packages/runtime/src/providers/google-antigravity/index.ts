import { builtInModel } from "../_shared/chat-provider.ts";
import {
  codeAssistTransport,
  googleCodeLogin,
  type CodeAssistProfile,
} from "../_shared/code-assist.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";

/** Public installed-app client of the Antigravity editor; an installed app's "secret" is not confidential. */
const CLIENT_ID = Buffer.from(
  "MTA3MTAwNjA2MDU5MS10bWhzc2luMmgyMWxjcmUyMzV2dG9sb2poNGc0MDNlcC5hcHBzLmdvb2dsZXVzZXJjb250ZW50LmNvbQ==",
  "base64",
).toString();
const CLIENT_SECRET = Buffer.from(
  "R09DU1BYLUs1OEZXUjQ4NkxkTEoxbUxCOHNYQzR6NnFEQWY=",
  "base64",
).toString();

export const antigravityProfile: CodeAssistProfile = {
  label: "Antigravity",
  endpoints: [
    "https://daily-cloudcode-pa.googleapis.com",
    "https://daily-cloudcode-pa.sandbox.googleapis.com",
  ],
  headers: {
    "user-agent":
      "antigravity/hub/2.26.0 (aidev_client; os_type=darwin; arch=arm64; cl=1005016104)",
    "accept-encoding": "gzip",
  },
  metadata: { ideType: "ANTIGRAVITY" },
  envelope: (id) => ({
    requestId: `agent/${id}/1/${id}/1`,
    userAgent: "antigravity",
  }),
  session: true,
  tier: "free-tier",
};

export const antigravityLogin = googleCodeLogin({
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  redirect: "http://127.0.0.1:51121/oauth-callback",
  scopes: [
    "https://www.googleapis.com/auth/cloud-platform",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
    "https://www.googleapis.com/auth/cclog",
    "https://www.googleapis.com/auth/experimentsandconfigs",
    "https://www.googleapis.com/auth/aicode",
  ],
  profile: antigravityProfile,
});

export const antigravityTransport = codeAssistTransport(antigravityProfile);

/** Gemini and Claude models served through Google's Antigravity agent service. */
export const googleAntigravityProvider = defineNativeProvider({
  id: "google-antigravity",
  label: "Google Antigravity",
  wire: "generate-content",
  endpoint: "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent",
  auth: { envKeys: [], key: "login" },
  login: "browser-code",
  restricted:
    "Google's terms do not allow third-party sign-in to Antigravity and accounts have been suspended for it; use a Gemini API key or Vertex AI instead",
  models: [
    builtInModel("gemini-3.1-pro-low", { name: "Gemini 3.1 Pro (low)" }),
    builtInModel("gemini-3-flash-agent", { name: "Gemini 3 Flash (agent)" }),
    builtInModel("claude-sonnet-4-6", { name: "Claude Sonnet 4.6" }),
    builtInModel("claude-opus-4-6-thinking", { name: "Claude Opus 4.6 (thinking)" }),
  ],
  quirks: [
    "sign in with a Google account in the browser (loopback port 51121); the account id is the Cloud project the free tier provisions",
    "requests go to the daily host and fall back to its sandbox host on a transient failure",
    "Claude models behind this service cap output at 64,000 tokens",
  ],
});
