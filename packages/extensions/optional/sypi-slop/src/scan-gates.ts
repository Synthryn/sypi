import type { Rule } from "./rules.ts";

export interface GateResult {
  accepted: boolean;
  evidence: string;
}

export type CandidateGate = (text: string, matches: readonly RegExpMatchArray[]) => GateResult;

const LOW_SIGNAL_RULE_IDS = new Set([
  "ai-buzzwords",
  "badge-and-shield-spam",
  "emoji-decoration",
  "em-dash-overuse",
  "exclamation-and-oops-hype",
  "fake-metrics-and-stat-rows",
  "generic-cta",
  "kicker-eyebrow-labels",
  "marketing-cliche-phrases",
  "middle-dot-separator-overuse",
  "not-just-x-its-y",
  "placeholder-contact-data",
  "placeholder-names-and-brands",
  "section-number-markers",
  "stock-and-placeholder-images",
  "tricolon-triads",
  "x-theater-framing",
]);

function minimumOccurrences(minimum: number): CandidateGate {
  return (_text, matches): GateResult => ({
    accepted: matches.length >= minimum,
    evidence: `${matches.length} matching signals in the file (minimum ${minimum})`,
  });
}

function wordCount(text: string): number {
  return text.match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

function emDashGate(text: string, matches: readonly RegExpMatchArray[]): GateResult {
  const words = Math.max(wordCount(text), 1);
  const rate = matches.length / Math.max(words / 1_000, 1);
  return {
    accepted: matches.length >= 4 && rate >= 2,
    evidence: `${matches.length} em dashes at ${rate.toFixed(1)} per 1,000 words`,
  };
}

function semanticRainbowGate(_text: string, matches: readonly RegExpMatchArray[]): GateResult {
  const families = new Set<string>();
  for (const match of matches) {
    const color = /(?:blue|indigo|amber|green|emerald|red)/iu.exec(match[0])?.[0]?.toLowerCase();
    if (color === "blue" || color === "indigo") families.add("blue");
    else if (color === "green" || color === "emerald") families.add("green");
    else if (color !== undefined) families.add(color);
  }
  return {
    accepted: families.size >= 3,
    evidence: `${families.size} stock semantic color families used together`,
  };
}

function nearbyRepeatedRadius(_text: string, matches: readonly RegExpMatchArray[]): GateResult {
  let nestedPair = false;
  for (let index = 1; index < matches.length; index++) {
    const previous = matches[index - 1];
    const current = matches[index];
    const previousOffset = previous?.index;
    const currentOffset = current?.index;
    if (
      previous !== undefined &&
      current !== undefined &&
      previousOffset !== undefined &&
      currentOffset !== undefined &&
      previous[0].toLowerCase() === current[0].toLowerCase() &&
      currentOffset - previousOffset <= 500
    ) {
      nestedPair = true;
      break;
    }
  }
  return {
    accepted: nestedPair,
    evidence: nestedPair
      ? "the same large radius repeats within 500 characters"
      : "no nearby repeated radius was found",
  };
}

function fullSentenceHeadlineGate(text: string, matches: readonly RegExpMatchArray[]): GateResult {
  let longest = 0;
  for (const match of matches) {
    const offset = match.index ?? 0;
    const tagEnd = text.indexOf(">", offset);
    if (tagEnd === -1 || tagEnd - offset > 240) continue;
    const nextTag = text.indexOf("<", tagEnd + 1);
    const contentEnd = nextTag === -1 ? Math.min(text.length, tagEnd + 320) : nextTag;
    longest = Math.max(longest, wordCount(text.slice(tagEnd + 1, contentEnd)));
  }
  return {
    accepted: longest >= 9,
    evidence: `display-size headline candidate contains ${longest} words`,
  };
}

function inlineSvgGate(text: string, matches: readonly RegExpMatchArray[]): GateResult {
  if (matches.some((match) => /(?:mascot|blob)\.svg/iu.test(match[0]))) {
    return { accepted: true, evidence: "a mascot/blob SVG asset name matched" };
  }
  let clustered = 0;
  for (const match of matches) {
    const offset = match.index ?? 0;
    const windowStart = Math.max(0, offset - 500);
    const windowEnd = Math.min(text.length, offset + 500);
    const count = text.slice(windowStart, windowEnd).match(/<circle\b/giu)?.length ?? 0;
    clustered = Math.max(clustered, count);
  }
  return {
    accepted: clustered >= 3,
    evidence: `${clustered} circle primitives cluster in one inline SVG region`,
  };
}

function defaultFontGate(text: string, matches: readonly RegExpMatchArray[]): GateResult {
  const fonts = new Set(
    [...text.matchAll(/\b(?:Geist|Inter|Manrope|Plus Jakarta Sans|Space Grotesk)\b/giu)].map(
      (match) => match[0].toLowerCase(),
    ),
  );
  return {
    accepted: matches.length > 0 && fonts.size > 0,
    evidence: `${fonts.size} named default-font family candidate(s)`,
  };
}

function terminalAestheticGate(text: string, matches: readonly RegExpMatchArray[]): GateResult {
  const mono = matches.some((match) => /(?:font-mono|mono|jetbrains|fira code)/iu.test(match[0]));
  const supporting =
    /[╔╗╚╝║═▓▒░]|(?:bg|text)-(?:amber|black|neutral-9|orange|stone-9|zinc-9)|#(?:(?:0a){3}|1{6})\b/iu.test(
      text,
    );
  return {
    accepted: mono && supporting,
    evidence:
      mono && supporting
        ? "monospace UI is paired with terminal-style visual treatment"
        : "monospace appears without terminal-style treatment",
  };
}

function blackAndWhiteGate(text: string, matches: readonly RegExpMatchArray[]): GateResult {
  const white = /#f{3}(?:f{3})?\b|\b(?:bg|text)-white\b|:\s*white\b/iu.test(text);
  return {
    accepted: matches.length > 0 && white,
    evidence: white
      ? "pure black and pure white tokens appear together"
      : "no pure-white counterpart was found",
  };
}

export const CANDIDATE_GATES: Readonly<Record<string, CandidateGate>> = {
  "ai-drawn-svg-icons": inlineSvgGate,
  "atmospheric-gradients": minimumOccurrences(2),
  "badge-and-shield-spam": minimumOccurrences(3),
  "corners-that-dont-nest": nearbyRepeatedRadius,
  "decorative-strikes-highlights": minimumOccurrences(2),
  "default-semantic-rainbow": semanticRainbowGate,
  "em-dash-overuse": emDashGate,
  "exclamation-and-oops-hype": minimumOccurrences(2),
  "fake-metrics-and-stat-rows": minimumOccurrences(2),
  "full-sentence-display-headline": fullSentenceHeadlineGate,
  "inter-default-fonts": defaultFontGate,
  "left-border-callout-spam": minimumOccurrences(2),
  "max-radius-pill": minimumOccurrences(3),
  "pastel-icon-tiles-and-tints": minimumOccurrences(2),
  "pure-black-on-white": blackAndWhiteGate,
  "section-number-markers": minimumOccurrences(3),
  "stock-shadcn-theme": minimumOccurrences(3),
  "tasteful-terminal": terminalAestheticGate,
  "three-equal-feature-cards": minimumOccurrences(2),
  "warm-cozy-and-beige-brass-palette": minimumOccurrences(3),
};

export function candidateConfidence(rule: Rule): "high" | "medium" | "low" {
  if (rule.scope === "frontend" || LOW_SIGNAL_RULE_IDS.has(rule.id)) return "low";
  return rule.engine === "heuristic" ? "medium" : "high";
}
