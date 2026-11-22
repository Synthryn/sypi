import { builtInModel } from "../_shared/chat-provider.ts";
import {
  codeAssistTransport,
  googleCodeLogin,
  type CodeAssistProfile,
} from "../_shared/code-assist.ts";
import { reasoningLevels } from "../_shared/model-info.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";

/** Public installed-app client of the Gemini CLI; an installed app's "secret" is not confidential. */
const CLIENT_ID = Buffer.from(
  "NjgxMjU1ODA5Mzk1LW9vOGZ0Mm9wcmRybnA5ZTNhcWY2YXYzaG1kaWIxMzVqLmFwcHMuZ29vZ2xldXNlcmNvbnRlbnQuY29t",
  "base64",
).toString();
const CLIENT_SECRET = Buffer.from(
  "R09DU1BYLTR1SGdNUG0tMW83U2stZ2VWNkN1NWNsWEZzeGw=",
  "base64",
).toString();

export const geminiCliProfile: CodeAssistProfile = {
  label: "Gemini CLI",
  endpoints: ["https://cloudcode-pa.googleapis.com"],
  headers: { "user-agent": "GeminiCLI/sypi" },
  metadata: { ideType: "IDE_UNSPECIFIED", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" },
  tier: "free-tier",
};

export const geminiCliLogin = googleCodeLogin({
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  redirect: "http://localhost:8085/oauth2callback",
  scopes: [
    "https://www.googleapis.com/auth/cloud-platform",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
  ],
  profile: geminiCliProfile,
});

export const geminiCliTransport = codeAssistTransport(geminiCliProfile);

const gemini = (id: string, name: string) =>
  builtInModel(id, {
    name,
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    vision: true,
    reasoning: reasoningLevels("generate-content", id),
  });

/** Gemini through the Cloud Code Assist service the Gemini CLI signs in to. */
export const googleGeminiCliProvider = defineNativeProvider({
  id: "google-gemini-cli",
  label: "Google Gemini CLI (Code Assist)",
  wire: "generate-content",
  endpoint: "https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent",
  auth: { envKeys: [], key: "login" },
  login: "browser-code",
  models: [
    gemini("gemini-2.5-pro", "Gemini 2.5 Pro"),
    gemini("gemini-2.5-flash", "Gemini 2.5 Flash"),
  ],
  quirks: [
    "sign in with a Google account in the browser (loopback port 8085); there is no pasted key",
    "the account id is the Cloud project Code Assist bills; the free tier is provisioned on first sign-in, and GOOGLE_CLOUD_PROJECT selects a paid project",
    "no key-scoped model listing; the built-in ids are the offer",
  ],
});
