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
  /(?<=\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/giu,
  /(?<=\bBasic\s+)[A-Za-z0-9+/]{12,}={0,2}/giu,
  /(?<=:\/\/[^\s:@/]{1,128}:)[^\s@/]{3,256}(?=@)/gu,
];
const PLACEHOLDER = /«secret:(\d+)»/gu;
const MAX_SECRETS = 1024;

/**
 * The secrets of one session and the placeholders standing for them. A value keeps its number for
 * the whole session, so a request repeats the same placeholder text and the provider's prompt cache holds.
 */
export class Vault {
  private readonly ids = new Map<string, number>();
  private readonly values: string[] = [];

  /** The placeholder for `value`; undefined once the session holds too many (the text is left alone then). */
  private placeholder(value: string): string | undefined {
    let id = this.ids.get(value);
    if (id === undefined) {
      if (this.values.length >= MAX_SECRETS) return undefined;
      id = this.values.push(value);
      this.ids.set(value, id);
    }
    return `«secret:${id}»`;
  }

  /** `text` with every secret replaced by its placeholder. */
  conceal(text: string, config: Configuration): string {
    let out = text;
    // Longest first, so a value that contains another is hidden whole.
    for (const value of [...config.values, ...Object.values(config.environment)].toSorted(
      (a, b) => b.length - a.length,
    ))
      if (out.includes(value)) out = out.replaceAll(value, () => this.placeholder(value) ?? value);
    if (config.detectKnown)
      for (const pattern of PATTERNS)
        out = out.replace(pattern, (match) => this.placeholder(match) ?? match);
    // Values seen earlier stay hidden even when a later setting no longer lists them.
    for (const [value, id] of this.ids)
      if (out.includes(value)) out = out.replaceAll(value, `«secret:${id}»`);
    return out;
  }

  /** `text` with each placeholder put back as the real value; unknown numbers stay as written. */
  reveal(text: string): string {
    return text.replace(PLACEHOLDER, (whole, id: string) => this.values[Number(id) - 1] ?? whole);
  }
}
