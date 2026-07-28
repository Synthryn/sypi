/**
 * Deterministic bucket sweep — the mechanical half of triage. Classifying a
 * bullet into provider/oauth/protocol/security (or out of scope) is a regex
 * sweep and safe to automate; the actual adopt/decline/defer call is not and
 * lives nowhere in this file (see `state.ts`'s mandatory `rationale`).
 */

export type Bucket = "provider" | "oauth" | "protocol" | "security";
export const BUCKETS: readonly Bucket[] = ["provider", "oauth", "protocol", "security"];

const PROVIDER_RE =
  /\b(anthropic|openai|bedrock|openrouter|azure openai|vercel ai gateway|x ?ai|grok|kimi|qwen|llama\.cpp|model catalog)\b/i;
const OAUTH_RE =
  /\/login\b|oauth|device authorization|\bpkce\b|token (?:refresh|exchange)|credential storage/i;
const PROTOCOL_RE =
  /\brpc\b|sdk surface|tool[- ]calling format|session (?:format|wire)|message wire format/i;
const SECURITY_RE = /ghsa|cve-|security|vulnerab/i;
/** "bump/update/upgrade X to Y" — a version-bump bullet with no other stated reason. */
const DEPENDENCY_BUMP_RE =
  /\b(?:bump|updat(?:e|ed)|upgrad(?:e|ed))\b[^.]{0,40}\bto\b\s+v?\d+(?:\.\d+)+/i;

const BREAKING_HEADING = "Breaking Changes";

/**
 * Buckets a bullet matches, in {@link BUCKETS} order; empty means out of
 * scope for line-by-line triage (rolled up as a skip count instead). A bullet
 * can land in more than one bucket. An unexplained dependency bump — one that
 * matches no other bucket, i.e. nothing else in the text explains it — is
 * treated as security-until-checked rather than silently skipped.
 */
export function classifyBullet(text: string, heading: string): Bucket[] {
  const buckets: Bucket[] = [];
  if (PROVIDER_RE.test(text)) buckets.push("provider");
  if (OAUTH_RE.test(text)) buckets.push("oauth");
  if (heading === BREAKING_HEADING || PROTOCOL_RE.test(text)) buckets.push("protocol");
  if (SECURITY_RE.test(text)) buckets.push("security");
  if (buckets.length === 0 && DEPENDENCY_BUMP_RE.test(text)) buckets.push("security");
  return buckets;
}

/** `high` for security, oauth, or any Breaking Changes bullet; `normal` otherwise. */
export function priorityFor(buckets: readonly Bucket[], heading: string): "high" | "normal" {
  if (heading === BREAKING_HEADING) return "high";
  if (buckets.includes("security") || buckets.includes("oauth")) return "high";
  return "normal";
}
