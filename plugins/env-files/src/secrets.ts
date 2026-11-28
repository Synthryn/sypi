import type { Configuration, Reveal } from "./config.ts";

/** What a value must not be for a secret-named key to count: an obvious stand-in. */
const PLACEHOLDER =
  /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ].*|<.*>|\$\{.*\}|\$[A-Za-z_]\w*|x{3,}|\*{3,}|\.{3,}|todo|tbd|none|null|undefined|secret|password|token|test|dummy|example|placeholder|fixme)$/iu;
const STAND_IN = /(?:^|[-_ ])(?:your|example|placeholder|changeme|dummy|replace)(?:$|[-_ ])/iu;

/** Values whose shape names the service they belong to. */
const KNOWN: readonly (readonly [RegExp, string])[] = [
  [/^AKIA[0-9A-Z]{16}$/u, "AWS access key id"],
  [/^(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}$/u, "GitHub token"],
  [/^github_pat_[A-Za-z0-9_]{40,}$/u, "GitHub token"],
  [/^glpat-[A-Za-z0-9_-]{16,}$/u, "GitLab token"],
  [/^sk-[A-Za-z0-9_-]{20,}$/u, "API secret key"],
  [/^sk_(?:live|test)_[A-Za-z0-9]{16,}$/u, "Stripe key"],
  [/^xox[abprs]-[A-Za-z0-9-]{10,}$/u, "Slack token"],
  [/^AIza[0-9A-Za-z_-]{35}$/u, "Google API key"],
  [/^npm_[A-Za-z0-9]{36}$/u, "npm token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/u, "private key"],
  [/^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*$/u, "JSON web token"],
];
const URL_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:([^\s/@]+)@/iu;

/** Bits per character of the value's own character mix. Stays inside the plugin: hosts take integers only. */
function entropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / total) * Math.log2(count / total);
  return bits;
}

const standIn = (value: string) => PLACEHOLDER.test(value) || STAND_IN.test(value);

/** Compiles the setting's `*` patterns, as written for key names. */
export function matcher(patterns: readonly string[]): (key: string) => boolean {
  const res = patterns.map(
    (pattern) =>
      new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/gu, "\\$&").replace(/\*/gu, ".*")}$`, "u"),
  );
  return (key) => res.some((re) => re.test(key));
}

/** Why a value looks like a committed secret, in words that do not repeat it; undefined when it does not. */
export function looksSecret(key: string, value: string, config: Configuration): string | undefined {
  if (value === "" || standIn(value)) return undefined;
  for (const [shape, name] of KNOWN) if (shape.test(value)) return name;
  const url = URL_PASSWORD.exec(value)?.[1];
  if (url !== undefined && !standIn(url) && !url.startsWith("$")) return "password in a URL";
  const words = key.toLowerCase().split(/[_.-]+/u);
  const named = words.some((word) => config.secretWords.includes(word));
  if (
    named &&
    value.length >= config.minSecretLength &&
    entropy(value) * 10 >= config.minEntropyTenths
  )
    return "secret-named key with a random-looking value";
  return undefined;
}

/** A value as it may be shown: never the value itself. */
export function mask(value: string, reveal: Reveal, edgeMinLength: number): string {
  if (value === "") return "(empty)";
  const chars = Array.from(value);
  if (reveal === "none") return "****";
  const size = `${chars.length} char${chars.length === 1 ? "" : "s"}`;
  if (reveal === "length" || chars.length < edgeMinLength) return size;
  return `${chars[0]}…${chars[chars.length - 1]} (${size})`;
}
