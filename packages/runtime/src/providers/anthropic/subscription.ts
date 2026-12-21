// L04 owner exception: protocol identity literals stay in this subscription transport only.
import { parseJsonObject } from "../../../../protocol/src/value-guards.ts";

export const anthropicSubscription = {
  oauth: {
    authorize: "https://claude.ai/oauth/authorize",
    token: "https://console.anthropic.com/v1/oauth/token",
    clientId: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
    redirect: "https://console.anthropic.com/oauth/code/callback",
    scopes: "org:create_api_key user:profile user:inference",
  },
  authorizeParams: { code: "true" },
  /** The one-year grant: only this narrow scope set may ask for `expires_in`, and it returns no refresh token. */
  longLived: {
    authorize: "https://claude.ai/oauth/authorize",
    token: "https://api.anthropic.com/v1/oauth/token",
    clientId: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
    redirect: "http://localhost:54545/callback",
    scopes: "user:inference user:profile",
    expiresInSeconds: 31_536_000,
  },
  adapterEndpoint: "https://api.anthropic.com/v1/messages",
  inference: "https://api.anthropic.com/v1/messages",
  usageHeaders: [
    {
      name: "five-hour",
      utilization: "anthropic-ratelimit-unified-5h-utilization",
      reset: "anthropic-ratelimit-unified-5h-reset",
      minutes: 300,
    },
    {
      name: "seven-day",
      utilization: "anthropic-ratelimit-unified-7d-utilization",
      reset: "anthropic-ratelimit-unified-7d-reset",
      minutes: 10080,
    },
  ],
  headers: {
    "user-agent": "claude-cli/2.0.0",
    "x-app": "cli",
    "anthropic-beta": "oauth-2025-04-20,interleaved-thinking-2025-05-14",
  },
  preamble: "You are Claude Code, Anthropic's official CLI for Claude.",
} as const;

export function anthropicSubscriptionBody(
  body: NonNullable<Parameters<typeof fetch>[1]>["body"],
): string {
  if (typeof body !== "string") throw new Error("Subscription request requires a JSON body");
  const parsed = parseJsonObject(body, "Subscription request body");
  const system = parsed["system"];
  const existing = typeof system === "string" ? [{ type: "text", text: system }] : (system ?? []);
  if (!Array.isArray(existing)) throw new Error("Invalid subscription system blocks");
  parsed["system"] = [{ type: "text", text: anthropicSubscription.preamble }, ...existing];
  return JSON.stringify(parsed);
}
