import type { Severity } from "./config.ts";

export interface Rule {
  readonly id: string;
  readonly name: string;
  readonly severity: Severity;
  /** Global; capture group 1 is the secret, else the whole match is. */
  readonly pattern: RegExp;
  /** Words that must appear in the line (lower case) before the pattern is tried: a cheap prefilter. */
  readonly hint?: string;
}

/** Values that are obviously stand-ins; a match whose secret looks like one is not reported. */
const STAND_IN =
  /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ].*|<.*>|\$\{.*\}|\$[A-Za-z_]\w*|x{3,}|\*{3,}|\.{3,}|todo|tbd|none|null|undefined|example|placeholder|fixme|dummy)$/iu;
const STAND_IN_PART = /(?:^|[-_ ])(?:your|example|placeholder|changeme|dummy|replace)(?:$|[-_ ])/iu;
export const standIn = (value: string) => STAND_IN.test(value) || STAND_IN_PART.test(value);

const KEY_WORD = String.raw`[A-Za-z0-9_.-]*`;

/** Provider-shaped credentials. Each secret is recognised by its own format, not by a key name. */
export const RULES: readonly Rule[] = [
  {
    id: "private-key",
    name: "private key",
    severity: "high",
    pattern: /(-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----)/gu,
    hint: "private key",
  },
  {
    id: "aws-access-key",
    name: "AWS access key id",
    severity: "high",
    pattern: /\b((?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16})\b/gu,
  },
  {
    id: "aws-secret-key",
    name: "AWS secret access key",
    severity: "high",
    pattern: new RegExp(
      String.raw`aws_?secret_?(?:access_?)?key${KEY_WORD}["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})\b`,
      "giu",
    ),
    hint: "aws",
  },
  {
    id: "github-token",
    name: "GitHub token",
    severity: "high",
    pattern: /\b((?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{40,255}))\b/gu,
    hint: "gh",
  },
  {
    id: "gitlab-token",
    name: "GitLab token",
    severity: "high",
    pattern: /\b(glpat-[A-Za-z0-9_-]{20,})/gu,
    hint: "glpat",
  },
  {
    id: "slack-token",
    name: "Slack token",
    severity: "high",
    pattern: /\b(xox[abprs]-[A-Za-z0-9-]{10,})/gu,
    hint: "xox",
  },
  {
    id: "slack-webhook",
    name: "Slack webhook",
    severity: "medium",
    pattern:
      /(https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9_]+\/B[A-Za-z0-9_]+\/[A-Za-z0-9_]+)/gu,
    hint: "hooks.slack.com",
  },
  {
    id: "stripe-live-key",
    name: "Stripe live key",
    severity: "high",
    pattern: /\b((?:sk|rk)_live_[A-Za-z0-9]{16,})/gu,
    hint: "_live_",
  },
  {
    id: "stripe-test-key",
    name: "Stripe test key",
    severity: "low",
    pattern: /\b((?:sk|rk)_test_[A-Za-z0-9]{16,})/gu,
    hint: "_test_",
  },
  {
    id: "google-api-key",
    name: "Google API key",
    severity: "high",
    pattern: /\b(AIza[0-9A-Za-z_-]{35})\b/gu,
    hint: "aiza",
  },
  {
    id: "api-secret-key",
    name: "API secret key",
    severity: "high",
    pattern: /\b(sk-(?:[a-z]+-)?[A-Za-z0-9_-]{32,})/gu,
    hint: "sk-",
  },
  {
    id: "npm-token",
    name: "npm token",
    severity: "high",
    pattern: /\b(npm_[A-Za-z0-9]{36})\b/gu,
    hint: "npm_",
  },
  {
    id: "pypi-token",
    name: "PyPI token",
    severity: "high",
    pattern: /\b(pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,})/gu,
    hint: "pypi-",
  },
  {
    id: "sendgrid-key",
    name: "SendGrid key",
    severity: "high",
    pattern: /\b(SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})\b/gu,
    hint: "sg.",
  },
  {
    id: "twilio-key",
    name: "Twilio key",
    severity: "medium",
    pattern: /\b(SK[0-9a-f]{32})\b/gu,
    hint: "sk",
  },
  {
    id: "azure-storage-key",
    name: "Azure storage account key",
    severity: "high",
    pattern: /AccountKey=([A-Za-z0-9+/]{60,}={0,2})/gu,
    hint: "accountkey",
  },
  {
    id: "connection-string",
    name: "password in a connection string",
    severity: "high",
    pattern:
      /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|mssql|sqlserver):\/\/[^\s:/@'"]+:([^\s/@'"]{3,})@/giu,
    hint: "://",
  },
  {
    id: "json-web-token",
    name: "JSON web token",
    severity: "medium",
    pattern: /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/gu,
    hint: "eyj",
  },
];

/** `name = "value"` / `NAME=value` assignments; the entropy heuristic judges the value. */
export const ASSIGNMENT =
  /(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9_.-]{1,60})["']?\s*(?::|=|:=|=>)\s*["'`]?([A-Za-z0-9+/_~!@#%^*=.-]{8,200})["'`]?/gu;

/** Bits per character of the value's own character mix. Stays inside the plugin: hosts take integers only. */
export function entropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / total) * Math.log2(count / total);
  return bits;
}

/** How many of lower case, upper case, digit and symbol the value mixes. */
export const classes = (value: string) =>
  [/[a-z]/u, /[A-Z]/u, /\d/u, /[^A-Za-z0-9]/u].filter((re) => re.test(value)).length;
