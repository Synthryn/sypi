import { describe, expect, it } from "vitest";
import type { AuthContext } from "../src/auth/types.ts";
import { findEnvKeys } from "../src/env-api-keys.ts";
import { builtinProviders } from "../src/providers/all.ts";

/**
 * Environment variables a provider reads for ambient credentials rather than for
 * an API key. `findEnvKeys` deliberately excludes these, so they are not drift.
 */
const AMBIENT_ENV_VARS: Record<string, readonly string[]> = {
  "amazon-bedrock": [
    "AWS_BEARER_TOKEN_BEDROCK",
    "AWS_PROFILE",
    "AWS_ACCESS_KEY_ID",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
  ],
  "cloudflare-ai-gateway": ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID"],
  "cloudflare-workers-ai": ["CLOUDFLARE_ACCOUNT_ID"],
  "google-vertex": [
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_PROJECT",
    "GCLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
  ],
};

/** Record which environment variables a provider's api-key auth asks for. */
async function probeEnvVars(providerId: string): Promise<string[]> {
  const provider = builtinProviders().find((candidate) => candidate.id === providerId);
  if (!provider?.auth?.apiKey) return [];
  const requested: string[] = [];
  const ctx: AuthContext = {
    env: async (name) => {
      requested.push(name);
      return undefined;
    },
    fileExists: async () => false,
  };
  await provider.auth.apiKey.resolve({ ctx });
  return requested;
}

describe("provider api-key environment declarations", () => {
  it("keeps every provider's declared key variables discoverable through findEnvKeys", async () => {
    const drift: string[] = [];

    for (const provider of builtinProviders()) {
      if (!provider.auth?.apiKey) continue;
      const requested = await probeEnvVars(provider.id);
      const ambient = AMBIENT_ENV_VARS[provider.id] ?? [];
      const keyVars = requested.filter((name) => !ambient.includes(name));
      if (keyVars.length === 0) continue;

      const discovered =
        findEnvKeys(provider.id, Object.fromEntries(keyVars.map((name) => [name, "set"]))) ?? [];
      for (const name of keyVars) {
        if (!discovered.includes(name)) {
          drift.push(`${provider.id} resolves ${name}, which findEnvKeys does not report`);
        }
      }
    }

    expect(drift).toEqual([]);
  });

  it("never resolves the global Moonshot key for the China endpoint", async () => {
    // A key issued by one Moonshot endpoint is not valid at the other, so reading
    // the global variable here would send a global key to api.moonshot.cn.
    expect(await probeEnvVars("moonshotai-cn")).toEqual(["MOONSHOT_CN_API_KEY"]);
    expect(await probeEnvVars("moonshotai")).toEqual(["MOONSHOT_API_KEY"]);
  });
});
