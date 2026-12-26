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
  key(
    "github-token",
    "GitHub OAuth, user, server or fine-grained token",
    String.raw`\b(?:gh[ousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})`,
  ),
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
  key("google-refresh", "Google OAuth refresh token", String.raw`\b1//0[A-Za-z0-9_-]{30,}`),
  key(
    "google-client-secret",
    "Google OAuth client secret",
    String.raw`\bGOCSPX-[A-Za-z0-9_-]{20,}`,
  ),
  key(
    "gitlab-oauth",
    "GitLab OAuth, deploy or gateway token",
    String.raw`\bgl(?:oas|dt|rt|cbt)-[A-Za-z0-9_-]{20,}`,
  ),
  key("cursor-key", "Cursor API key", String.raw`\bcrsr_[A-Za-z0-9]{20,}`),
  key(
    "devin-session",
    "Devin session token",
    String.raw`\bdevin-session-token\$[A-Za-z0-9._-]{20,}`,
  ),
  key("zai-key", "Z.AI API key (id.secret)", String.raw`\b[0-9a-f]{32}\.[A-Za-z0-9]{12,}\b`),
  key("sendgrid-key", "SendGrid API key", String.raw`\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}`),
  key("age-key", "age secret key", String.raw`\bAGE-SECRET-KEY-1[0-9A-Z]{50,}`),
  key(
    "slack-webhook",
    "Slack webhook address",
    String.raw`\bhooks\.slack\.com/services/[A-Z0-9]+/[A-Z0-9]+/[A-Za-z0-9]{16,}`,
  ),
  key("stripe-webhook", "Stripe webhook secret", String.raw`\bwhsec_[A-Za-z0-9]{24,}`),
  key("pypi-token", "PyPI token", String.raw`\bpypi-[A-Za-z0-9_-]{32,}`),
  key("telegram-bot", "Telegram bot token", String.raw`\b\d{8,10}:AA[A-Za-z0-9_-]{32,}`),
  key("digitalocean-token", "DigitalOcean token", String.raw`\bdo[opr]_v1_[a-f0-9]{64}`),
  key("vault-token", "Vault token", String.raw`\bhv[sb]\.[A-Za-z0-9_-]{24,}`),
  key("databricks-token", "Databricks token", String.raw`\bdapi[a-f0-9]{32}`),
  key("linear-key", "Linear API key", String.raw`\blin_api_[A-Za-z0-9]{32,}`),
  key("atlassian-token", "Atlassian API token", String.raw`\bATATT3[A-Za-z0-9_=-]{24,}`),
  key("shopify-token", "Shopify token", String.raw`\bshp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}`),
  key("twilio-key", "Twilio API key", String.raw`\bSK[0-9a-fA-F]{32}\b`),
  key("replicate-token", "Replicate token", String.raw`\br8_[A-Za-z0-9]{30,}`),
  {
    // The name may be joined (`clientSecret`, `DB_PASS`); the value needs a letter and a digit and
    // must not read as a property path, so type annotations and code stay.
    id: "named-value",
    description: "A value under a name ending in secret, password, token, key or the like",
    pattern: new RegExp(
      String.raw`(?<pre>(?:secret|password|passwd|passphrase|pwd|token|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|account[_-]?key|client[_-]?key[_-]data|_pass|_pw|"auth)["']?[ \t]*[:=][ \t]*["']?)(?![A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+(?![\w+/=-]))(?=[A-Za-z_+/.!@#%^&*~=-]*\d)(?=[\d+/_.!@#%^&*~=-]*[A-Za-z])(?<secret>[A-Za-z0-9+/_.!@#%^&*~=-]{8,})(?=["']?(?:[\s,;}\]]|\\[nr]|$))`,
      "gimu",
    ),
  },
  {
    id: "url-password",
    description: "A password in a URL that names no user",
    pattern: /(?<pre>\b[A-Za-z][A-Za-z0-9+.-]*:\/\/:)(?<secret>[^@\s/?#"'${]+)(?=@)/gu,
  },
  {
    id: "curl-user",
    description: "A password given to curl with -u",
    pattern:
      /(?<pre>\bcurl\b[^\n]{0,200}?[ \t](?:-u|--user)[ \t]+["']?[^\s:"'$]+:)(?<secret>[^\s"'$]+)/gu,
  },
  {
    id: "cookie-header",
    description: "A Cookie header line",
    pattern: /(?<pre>^[ \t]*(?:[<>][ \t]*)?(?:set-)?cookie:[ \t]*)(?<secret>[^\s=;]+=[^\r\n]+)/gimu,
  },
  {
    id: "netrc-password",
    description: "A netrc password",
    pattern: /(?<pre>\bmachine[ \t]+\S+\s+login[ \t]+\S+\s+password[ \t]+)(?<secret>\S+)/gu,
  },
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
 * Whether a pattern can backtrack exponentially: a quantified group that itself holds a quantifier
 * (`(a+)+`, `(\w*\s?)*`) or a backreference. Redaction runs on every streamed chunk, so one
 * such pattern would freeze the runtime on ordinary text.
 */
function isCatastrophic(body: string): boolean {
  if (/\\[1-9]|\\k</u.test(body)) return true;
  const quantified: boolean[] = [false];
  let inClass = false;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (inClass) {
      inClass = char !== "]";
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "(") {
      quantified.push(false);
      // Skip a group prefix (`?:`, `?=`, `?<name>`...): its `?` is not a quantifier.
      const prefix = /^\?(?:<[A-Za-z_]\w*>|<=|<!|[:=!])/u.exec(body.slice(index + 1));
      index += prefix?.[0].length ?? 0;
    } else if (char === ")") {
      const inner = quantified.pop() ?? false;
      const next = body[index + 1];
      const repeats =
        next === "*" || next === "+" || (next === "{" && /^\{\d*,/u.test(body.slice(index + 1)));
      if (inner && repeats) return true;
      if (inner || repeats) quantified[quantified.length - 1] = true;
    } else if (char === "*" || char === "+" || char === "?" || char === "{") {
      quantified[quantified.length - 1] = true;
    }
  }
  return false;
}

/**
 * Compiles user-added patterns written as a regular expression source, or `/source/flags`.
 * Invalid ones, ones that match the empty string (they would mask everything) and ones that can
 * backtrack catastrophically (`isCatastrophic`) come back in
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
      if (body.length === 0 || body.length > MAX_USER_PATTERN || isCatastrophic(body))
        throw new RangeError(source);
      const pattern = new RegExp(body, flags);
      if (pattern.test("")) throw new RangeError(source);
      patterns.push({ id: `user-${index + 1}`, description: "User-added pattern", pattern });
    } catch {
      invalid.push(source);
    }
  }
  return { patterns, invalid };
}
