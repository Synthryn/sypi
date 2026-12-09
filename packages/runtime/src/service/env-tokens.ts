import type { CredentialBinding, CredentialStore } from "../providers/_shared/credentials.ts";

/** Plan providers that take an access token from the environment: provider, variable, starting model. */
const ENV_TOKENS = [
  ["anthropic", "ANTHROPIC_OAUTH_TOKEN", "claude-sonnet-4-6"],
  ["openai-codex", "OPENAI_CODEX_OAUTH_TOKEN", "gpt-5.3-codex"],
] as const;

/**
 * A plan access token in the environment (for a host with no browser) becomes the `env` account of
 * that plan, replaced whenever the variable's value changes and left alone otherwise. The token has
 * no refresh token (the credential format needs one, so the token stands in) and is stored as valid
 * for a year; the provider's own refusal ends it.
 */
export function adoptEnvTokens(
  store: CredentialStore,
  env: NodeJS.ProcessEnv,
  bind: (input: {
    provider: string;
    accountId: string;
    model: string;
    optionsJson: string;
  }) => CredentialBinding,
): void {
  for (const [provider, name, model] of ENV_TOKENS) {
    const token = env[name];
    if (!token) continue;
    const held = store
      .records()
      .find((r) => r.binding.provider === provider && r.binding.accountId === "env");
    if (held?.secret.type === "oauth" && held.secret.accessToken === token) continue;
    store.save(bind({ provider, accountId: "env", model, optionsJson: "" }), {
      type: "oauth",
      accessToken: token,
      refreshToken: token,
      expiresAt: Date.now() + 365 * 24 * 3600 * 1000,
    });
  }
}
