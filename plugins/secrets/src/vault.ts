import { randomBytes } from "node:crypto";
import type { Configuration } from "./config.ts";

/** Well-known secret shapes, most specific first. Each match is the secret itself (look-arounds keep labels out). */
const PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/gu,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/gu,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/gu,
  /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{40,255})\b/gu,
  /\bglpat-[A-Za-z0-9_-]{20,}/gu,
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/gu,
  /\bAIza[0-9A-Za-z_-]{35}\b/gu,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/gu,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/gu,
  /\bnpm_[A-Za-z0-9]{36}\b/gu,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
  // In an Authorization header anything is a credential; elsewhere the text must look like one, so
  // "a basic understanding" stays.
  /(?<=\b[Aa]uthorization["']?\s*[:=]\s*["']?(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{12,}/gu,
  /(?<=\b[Bb]earer\s+)(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/gu,
  /(?<=\bBasic\s+)(?=[a-z0-9+/]*[A-Z])(?=[A-Z0-9+/]*[a-z])(?=[A-Za-z+/]*\d)[A-Za-z0-9+/]{12,}={0,2}/gu,
  /(?<=:\/\/[^\s:@/]{1,128}:)[^\s@/]{3,256}(?=@)/gu,
];
const PLACEHOLDER = /«secret:[0-9a-f]{12}»/gu;
/** Stands for a secret the store has no room for; nothing turns it back into the value. */
const WITHHELD = "«secret:withheld»";
const MAX_SECRETS = 1024;

/**
 * The secrets of one session and the placeholders standing for them. A value keeps its placeholder
 * for the whole session, so a request repeats the same text and the provider's prompt cache holds.
 * The placeholders are random: text that never saw one cannot name it.
 */
export class Vault {
  private readonly placeholders = new Map<string, string>();
  private readonly values = new Map<string, string>();
  /** Values the settings listed: hidden wherever they appear, unlike matches of a shape. */
  private readonly listed = new Set<string>();
  /** Whether a secret found no room in the store. */
  full = false;

  private placeholder(value: string): string {
    let placeholder = this.placeholders.get(value);
    if (placeholder === undefined) {
      if (this.values.size >= MAX_SECRETS) {
        this.full = true;
        return WITHHELD;
      }
      placeholder = `«secret:${randomBytes(6).toString("hex")}»`;
      this.placeholders.set(value, placeholder);
      this.values.set(placeholder, value);
    }
    return placeholder;
  }

  /** `text` with every secret replaced by its placeholder. */
  conceal(text: string, config: Configuration): string {
    let out = text;
    // Longest first, so a value that contains another is hidden whole.
    for (const value of [...config.values, ...Object.values(config.environment)].toSorted(
      (a, b) => b.length - a.length,
    ))
      if (out.includes(value)) {
        this.listed.add(value);
        out = out.replaceAll(value, () => this.placeholder(value));
      }
    if (config.detectKnown)
      for (const pattern of PATTERNS)
        out = out.replace(pattern, (match) => this.placeholder(match));
    // Listed values stay hidden even when a later setting no longer lists them.
    for (const value of this.listed)
      if (out.includes(value)) out = out.replaceAll(value, () => this.placeholder(value));
    return out;
  }

  /** `text` with each placeholder put back as the real value; unknown ones stay as written. */
  reveal(text: string): string {
    return text.replace(PLACEHOLDER, (placeholder) => this.values.get(placeholder) ?? placeholder);
  }
}
