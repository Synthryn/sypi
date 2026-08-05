/**
 * Shared token accounting for every SyPi package.
 *
 * Three tiers, best first. A provider-reported count is exact but arrives with
 * the response, so it can reconcile and report and never gate an injection. A
 * per-model tokenizer is the enforcement tier: calibrated per family, with a
 * measured error bound admission inflates by. A model matching no family falls
 * through to the third tier, which is the same walk under the most conservative
 * family and a deliberately wide bound — and which says so, because a count
 * nobody can tell apart from a calibrated one is worse than no count.
 *
 * A budget has to be enforced BEFORE a request is sent, and provider-reported
 * usage only arrives afterwards, so counting has to be local. No provider
 * publishes a tokenizer for its current models, so an exact local count is not
 * available at any price — what is available is a calibrated estimate with a
 * measured error bound, which is enough to enforce a budget as long as
 * admission spends the WORST case rather than the point estimate.
 *
 * The estimator walks the text once, classifying maximal runs (identifier,
 * digits, punctuation, indentation, CJK, other non-ASCII) and charging each run
 * a per-family rate. It models what byte-pair encoding actually does: common
 * subwords merge hard, random-looking runs barely merge, indentation collapses
 * into a couple of whitespace tokens, and non-Latin scripts cost by UTF-8 byte.
 *
 * Bounds live in `TOKEN_ERROR_BOUND` and are measured on the holdout half of
 * `fixtures.ts`, never on the half the rates were fitted to.
 */

/** Tokenizer families this estimator is calibrated against. */
export type TokenizerFamily = "claude" | "o200k" | "cl100k";

export const TOKENIZER_FAMILIES: readonly TokenizerFamily[] = ["claude", "o200k", "cl100k"];

/** Per-family run rates. Every field is chars-per-token unless noted. */
export interface FamilyRates {
  /** Latin subword after splitting at `_` and camelCase boundaries. */
  readonly word: number;
  readonly digit: number;
  readonly punct: number;
  /** Interior run of spaces, beyond the first (which merges into the next word). */
  readonly space: number;
  /** Run of spaces at the start of a line — BPE has dedicated indent tokens. */
  readonly indent: number;
  readonly newline: number;
  /** Tokens charged per `_` inside an identifier. */
  readonly sep: number;
  /** Tokens per CJK character (not chars-per-token). */
  readonly cjk: number;
  /** Tokens per UTF-8 byte for other non-ASCII (accented Latin, symbols, emoji). */
  readonly otherByte: number;
  /** Opaque-run rate is `opaqueA - opaqueB * opacity`, clamped to [lo, hi]. */
  readonly opaqueA: number;
  readonly opaqueB: number;
  readonly opaqueLo: number;
  readonly opaqueHi: number;
  /** Shortest run and lowest class-switch ratio that count as opaque. */
  readonly opaqueMin: number;
  readonly opaqueRatio: number;
}

const SHARED = {
  word: 7,
  space: 8,
  indent: 24,
  newline: 2,
  opaqueLo: 1.1,
  opaqueHi: 3,
  opaqueMin: 10,
  opaqueRatio: 0.36,
} as const;

export const FAMILY_RATES: Readonly<Record<TokenizerFamily, FamilyRates>> = {
  claude: {
    ...SHARED,
    digit: 2.8,
    punct: 3,
    sep: 0.75,
    cjk: 1,
    otherByte: 0.55,
    opaqueA: 2.31,
    opaqueB: 1.39,
  },
  o200k: {
    ...SHARED,
    digit: 3.2,
    punct: 3.4,
    sep: 0.25,
    cjk: 0.85,
    otherByte: 0.48,
    opaqueA: 2.31,
    opaqueB: 1,
  },
  cl100k: {
    ...SHARED,
    digit: 3.2,
    punct: 3.4,
    sep: 0.25,
    cjk: 0.85,
    otherByte: 0.5,
    opaqueA: 2.6,
    opaqueB: 1,
  },
};

/**
 * Worst per-sample relative error measured on the holdout corpus, rounded up.
 * This is the number admission control inflates by; widening it is safe and
 * narrowing it is a claim that has to be re-measured against `fixtures.ts`.
 */
export const TOKEN_ERROR_BOUND: Readonly<Record<TokenizerFamily, number>> = {
  claude: 0.35,
  o200k: 0.3,
  cl100k: 0.35,
};

/**
 * Bound on the estimate of a whole assembled prefix rather than one source.
 * Per-run errors are not correlated, so they cancel heavily once tens of
 * thousands of tokens are summed; the aggregate error across both corpora and
 * all three families stays under 5%.
 */
export const PREFIX_AGGREGATE_BOUND = 0.05;

export const DEFAULT_FAMILY: TokenizerFamily = "claude";

/**
 * Bound for a model that matches no calibrated family. Wider than any measured
 * family bound on purpose: nothing was measured, so the number states ignorance
 * rather than accuracy, and admission spends accordingly.
 */
export const UNKNOWN_MODEL_BOUND = 0.5;

/**
 * Family fallback for a model nothing matched. Open-weight and third-party
 * vocabularies are overwhelmingly cl100k-shaped, and it is the most
 * conservative of the three; it is a proxy, never a claim of calibration.
 */
const UNCALIBRATED_PROXY: TokenizerFamily = "cl100k";

/** Model-id substrings that pin a family, in precedence order. */
const FAMILY_RULES: readonly {
  readonly family: TokenizerFamily;
  readonly match: readonly string[];
}[] = [
  { family: "claude", match: ["claude", "opus", "sonnet", "haiku", "fable"] },
  { family: "cl100k", match: ["gpt-3.5", "gpt-4-", "text-embedding"] },
  { family: "o200k", match: ["gpt", "o1", "o3", "o4"] },
];

/** Which family a model is counted with, and whether that family was measured for it. */
export interface TokenizerChoice {
  readonly family: TokenizerFamily;
  /** False when nothing matched and `family` is only the conservative proxy. */
  readonly calibrated: boolean;
}

/**
 * Resolve a model to a tokenizer family. `overrides` maps a lowercase model-id
 * substring to a family, so a user can pin a model this table has never seen
 * without waiting for a release; an override counts as calibrated because the
 * user asserted it.
 */
export function resolveTokenizer(
  modelId: string | undefined,
  overrides: Readonly<Record<string, TokenizerFamily>> = {},
): TokenizerChoice {
  if (modelId === undefined) return { family: DEFAULT_FAMILY, calibrated: true };
  const id = modelId.toLowerCase();
  for (const [needle, family] of Object.entries(overrides)) {
    if (needle !== "" && id.includes(needle.toLowerCase())) return { family, calibrated: true };
  }
  for (const rule of FAMILY_RULES) {
    if (rule.match.some((needle) => id.includes(needle))) {
      return { family: rule.family, calibrated: true };
    }
  }
  return { family: UNCALIBRATED_PROXY, calibrated: false };
}

/** Map a model id to the tokenizer family whose rates it is counted with. */
export function tokenizerFamily(
  modelId: string | undefined,
  overrides?: Readonly<Record<string, TokenizerFamily>>,
): TokenizerFamily {
  return resolveTokenizer(modelId, overrides).family;
}

const ZERO = 48;
const NINE = 57;
const UPPER_A = 65;
const UPPER_Z = 90;
const LOWER_A = 97;
const LOWER_Z = 122;
const UNDERSCORE = 95;
const SPACE = 32;
const TAB = 9;
const LF = 10;
const CR = 13;
const ASCII_MAX = 127;

function isDigit(code: number): boolean {
  return code >= ZERO && code <= NINE;
}

function isUpper(code: number): boolean {
  return code >= UPPER_A && code <= UPPER_Z;
}

function isLower(code: number): boolean {
  return code >= LOWER_A && code <= LOWER_Z;
}

function isWordChar(code: number): boolean {
  return isDigit(code) || isUpper(code) || isLower(code) || code === UNDERSCORE;
}

function isCjk(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xff9f)
  );
}

function utf8Bytes(code: number): number {
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}

/**
 * Fraction of adjacent characters that switch class (case, or letter/digit).
 * Prose and identifiers sit low, hex/base64/uuid sit high — the cheapest
 * signal that separates "merges into words" from "barely merges at all".
 */
function opacity(text: string, start: number, end: number): number {
  if (end - start < 2) return 0;
  let switches = 0;
  for (let i = start + 1; i < end; i += 1) {
    const a = text.charCodeAt(i - 1);
    const b = text.charCodeAt(i);
    if (isDigit(a) !== isDigit(b) || isUpper(a) !== isUpper(b)) switches += 1;
  }
  return switches / (end - start - 1);
}

function segmentTokens(length: number, digits: boolean, rates: FamilyRates): number {
  return digits
    ? Math.max(1, Math.ceil(length / rates.digit))
    : Math.max(1, Math.round(length / rates.word));
}

function wordRunTokens(text: string, start: number, end: number, rates: FamilyRates): number {
  const length = end - start;
  if (length >= rates.opaqueMin) {
    const ratio = opacity(text, start, end);
    if (ratio >= rates.opaqueRatio) {
      const rate = Math.min(
        rates.opaqueHi,
        Math.max(rates.opaqueLo, rates.opaqueA - rates.opaqueB * ratio),
      );
      return Math.max(1, Math.ceil(length / rate));
    }
  }

  let tokens = 0;
  let segStart = start;
  for (let i = start; i < end; i += 1) {
    const code = text.charCodeAt(i);
    if (code === UNDERSCORE) {
      if (i > segStart)
        tokens += segmentTokens(i - segStart, isDigit(text.charCodeAt(segStart)), rates);
      tokens += rates.sep;
      segStart = i + 1;
      continue;
    }
    if (i === segStart) continue;
    const previous = text.charCodeAt(i - 1);
    const camel = isUpper(code) && isLower(previous);
    if (camel || isDigit(code) !== isDigit(previous)) {
      tokens += segmentTokens(i - segStart, isDigit(text.charCodeAt(segStart)), rates);
      segStart = i;
    }
  }
  if (end > segStart)
    tokens += segmentTokens(end - segStart, isDigit(text.charCodeAt(segStart)), rates);
  return Math.max(1, Math.round(tokens));
}

/** Preflight token estimate for one string under a tokenizer family. */
export function estimateTokens(text: string, family: TokenizerFamily = DEFAULT_FAMILY): number {
  const rates = FAMILY_RATES[family];
  const length = text.length;
  let tokens = 0;
  let i = 0;

  while (i < length) {
    const code = text.charCodeAt(i);

    if (isWordChar(code)) {
      let j = i;
      while (j < length && isWordChar(text.charCodeAt(j))) j += 1;
      tokens += wordRunTokens(text, i, j, rates);
      i = j;
      continue;
    }

    if (code === SPACE) {
      let j = i;
      while (j < length && text.charCodeAt(j) === SPACE) j += 1;
      const extra = j - i - 1;
      if (extra > 0) {
        const previous = i === 0 ? LF : text.charCodeAt(i - 1);
        const rate = previous === LF || previous === CR ? rates.indent : rates.space;
        tokens += Math.max(1, Math.ceil(extra / rate));
      }
      i = j;
      continue;
    }

    if (code === LF || code === CR) {
      let j = i;
      while (j < length && (text.charCodeAt(j) === LF || text.charCodeAt(j) === CR)) j += 1;
      tokens += Math.max(1, Math.ceil((j - i) / rates.newline));
      i = j;
      continue;
    }

    if (code === TAB) {
      let j = i;
      while (j < length && text.charCodeAt(j) === TAB) j += 1;
      tokens += Math.max(1, Math.ceil((j - i) / 2));
      i = j;
      continue;
    }

    if (code <= ASCII_MAX) {
      let j = i;
      while (j < length) {
        const next = text.charCodeAt(j);
        if (
          next > ASCII_MAX ||
          isWordChar(next) ||
          next === SPACE ||
          next === TAB ||
          next === LF ||
          next === CR
        ) {
          break;
        }
        j += 1;
      }
      tokens += Math.max(1, Math.ceil((j - i) / rates.punct));
      i = j;
      continue;
    }

    if (isCjk(code)) {
      let j = i;
      let count = 0;
      while (j < length) {
        const next = text.charCodeAt(j);
        if (next <= ASCII_MAX || !isCjk(next)) break;
        count += 1;
        j += 1;
      }
      tokens += Math.max(1, Math.round(count * rates.cjk));
      i = j;
      continue;
    }

    let j = i;
    let bytes = 0;
    while (j < length) {
      const point = text.codePointAt(j);
      if (point === undefined || point <= ASCII_MAX || isCjk(point)) break;
      bytes += utf8Bytes(point);
      j += point > 0xffff ? 2 : 1;
    }
    tokens += Math.max(1, Math.round(bytes * rates.otherByte));
    i = j;
  }

  // A lone separator run charges nothing (it merges into the next pretoken),
  // but no tokenizer encodes non-empty input as zero tokens.
  return length === 0 ? 0 : Math.max(tokens, 1);
}

/**
 * The relative error a count may carry: the family's measured bound, or the
 * wider `UNKNOWN_MODEL_BOUND` when the family is only the uncalibrated proxy.
 * Every entry point spends this one number, so a model cannot be admitted under
 * two different ceilings depending on which one was called. A bare family is an
 * assertion that the model was matched to it; pass the {@link TokenizerChoice}
 * from {@link resolveTokenizer} to carry the uncalibrated case through.
 */
export function tokenErrorBound(family: TokenizerFamily | TokenizerChoice): number {
  if (typeof family === "string") return TOKEN_ERROR_BOUND[family];
  return family.calibrated ? TOKEN_ERROR_BOUND[family.family] : UNKNOWN_MODEL_BOUND;
}

/**
 * The token count admission control must spend for a source: the point estimate
 * inflated by {@link tokenErrorBound}. Budgeting on this rather than on the
 * estimate is what makes overrun impossible while the estimator stays honest.
 */
export function worstCaseTokens(
  estimate: number,
  family: TokenizerFamily | TokenizerChoice = DEFAULT_FAMILY,
): number {
  return Math.ceil(estimate * (1 + tokenErrorBound(family)));
}

/** Estimate and worst case for one string in a single call. */
export function measureText(
  text: string,
  family: TokenizerFamily | TokenizerChoice = DEFAULT_FAMILY,
): { estimate: number; worstCase: number } {
  const estimate = estimateTokens(text, typeof family === "string" ? family : family.family);
  return { estimate, worstCase: worstCaseTokens(estimate, family) };
}

/** Which tier of the chain produced a count. */
export type CountSource = "provider" | "tokenizer" | "estimate";

export interface TokenCount {
  readonly tokens: number;
  readonly source: CountSource;
  /** Family the count was produced under; the proxy family for `estimate`. */
  readonly family: TokenizerFamily;
  /** Relative error the count may carry. Zero only for a provider count. */
  readonly bound: number;
  /** `tokens` inflated by `bound` — what admission control spends. */
  readonly worstCase: number;
}

export interface CountOptions {
  readonly model?: string | undefined;
  /**
   * Provider-reported count for exactly this text. Present only after a
   * response, which is why it can reconcile a budget but never enforce one.
   */
  readonly reported?: number | undefined;
  /** Per-model family overrides — see {@link resolveTokenizer}. */
  readonly families?: Readonly<Record<string, TokenizerFamily>> | undefined;
  /**
   * Systematic-bias correction from reconciliation: the estimate is multiplied
   * by it before the bound is applied. 1 leaves the estimate untouched.
   */
  readonly correction?: number | undefined;
}

/**
 * A reported count is exact only if the provider counted the same text. Zero
 * tokens for text that has characters, a negative count, and a non-finite count
 * are all provider bugs, and spending them would admit an unbounded prefix, so
 * they are rejected and the estimator answers instead.
 */
function isCredibleReportedCount(reported: number | undefined, text: string): reported is number {
  if (typeof reported !== "number" || !Number.isFinite(reported) || reported < 0) return false;
  return reported > 0 || text.length === 0;
}

/**
 * Count `text` through the chain: a provider count when one was credibly
 * reported, the model's calibrated tokenizer when the model maps to one, and the
 * conservative walk when it does not. The tier is always reported, never
 * inferred.
 */
export function countTokens(text: string, options: CountOptions = {}): TokenCount {
  const choice = resolveTokenizer(options.model, options.families ?? {});
  const reported = options.reported;
  if (isCredibleReportedCount(reported, text)) {
    const tokens = Math.ceil(reported);
    return { tokens, source: "provider", family: choice.family, bound: 0, worstCase: tokens };
  }
  const correction =
    typeof options.correction === "number" && options.correction > 0 ? options.correction : 1;
  const tokens = Math.round(estimateTokens(text, choice.family) * correction);
  const bound = tokenErrorBound(choice);
  return {
    tokens,
    source: choice.calibrated ? "tokenizer" : "estimate",
    family: choice.family,
    bound,
    worstCase: Math.ceil(tokens * (1 + bound)),
  };
}

/** One lowercase clause naming the tier and its bound, for a receipt or a board row. */
export function describeCount(count: TokenCount): string {
  const pct = `${(count.bound * 100).toFixed(0)}%`;
  if (count.source === "provider") return "provider-reported, exact";
  if (count.source === "tokenizer") return `${count.family} tokenizer, within ${pct}`;
  return `model not calibrated, ${count.family} proxy within ${pct}`;
}
