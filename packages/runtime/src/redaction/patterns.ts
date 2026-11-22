/**
 * One secret shape. `pattern` must be global. Without named groups the whole match is the secret;
 * with `(?<pre>...)(?<secret>...)` that together cover the match, `pre` stays readable (the
 * variable name in `KEY=value`) and only `secret` is hidden.
 */
export interface SecretPattern {
  readonly id: string;
  readonly description: string;
  readonly pattern: RegExp;
}

const key = (id: string, description: string, source: string): SecretPattern => ({
  id,
  description,
  pattern: new RegExp(source, "gu"),
});

/**
 * Shapes the structural pass (`structured.ts`: assignments, flags, bearer tokens, URL credentials,
 * `sk-`/`ghp_`/`AIza` keys, JWTs, long hex) does not cover.
 */
export const BUILTIN_PATTERNS: readonly SecretPattern[] = [
  key("aws-access-key", "AWS access key id", String.raw`\b(?:AKIA|ASIA)[A-Z0-9]{16}\b`),
  key("slack-token", "Slack token", String.raw`\bxox[abeprs]-[A-Za-z0-9-]{10,}`),
  key(
    "stripe-key",
    "Stripe secret or restricted key",
    String.raw`\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}`,
  ),
  key("npm-token", "npm access token", String.raw`\bnpm_[A-Za-z0-9]{36}\b`),
  key("huggingface-token", "Hugging Face token", String.raw`\bhf_[A-Za-z0-9]{30,}\b`),
  key("groq-key", "Groq API key", String.raw`\bgsk_[A-Za-z0-9]{20,}\b`),
  key("xai-key", "xAI API key", String.raw`\bxai-[A-Za-z0-9]{20,}\b`),
  key("perplexity-key", "Perplexity API key", String.raw`\bpplx-[A-Za-z0-9]{20,}\b`),
  key("gitlab-token", "GitLab personal access token", String.raw`\bglpat-[A-Za-z0-9_-]{20,}`),
  key("google-oauth", "Google OAuth access token", String.raw`\bya29\.[A-Za-z0-9_-]{20,}`),
  key("sendgrid-key", "SendGrid API key", String.raw`\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}`),
  {
    id: "env-assignment",
    description: ".env style line whose variable name mentions a key, token, secret or password",
    pattern: new RegExp(
      String.raw`^(?<pre>[ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE)[A-Za-z0-9_]*[ \t]*=[ \t]*)(?<secret>"[^"\n]*"|'[^'\n]*'|[^\s#]+)`,
      "gimu",
    ),
  },
];

const MAX_USER_PATTERN = 500;

/**
 * Compiles user-added patterns written as a regular expression source, or `/source/flags`.
 * Invalid ones, and ones that match the empty string (they would mask everything), come back in
 * `invalid` untouched instead of throwing.
 */
export function compilePatterns(sources: readonly string[]): {
  readonly patterns: readonly SecretPattern[];
  readonly invalid: readonly string[];
} {
  const patterns: SecretPattern[] = [];
  const invalid: string[] = [];
  for (const [index, source] of sources.entries()) {
    const slashed = /^\/(.+)\/([a-z]*)$/su.exec(source);
    const body = slashed?.[1] ?? source;
    const flags = [...new Set(`${slashed?.[2] ?? ""}gu`)].join("");
    try {
      if (body.length === 0 || body.length > MAX_USER_PATTERN) throw new RangeError(source);
      const pattern = new RegExp(body, flags);
      if (pattern.test("")) throw new RangeError(source);
      patterns.push({ id: `user-${index + 1}`, description: "User-added pattern", pattern });
    } catch {
      invalid.push(source);
    }
  }
  return { patterns, invalid };
}
