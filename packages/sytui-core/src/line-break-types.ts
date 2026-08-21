/** Classes emitted by Unicode LineBreak.txt in Unicode 17. */
export type LineBreakClass =
  | "AI"
  | "AK"
  | "AL"
  | "AP"
  | "AS"
  | "B2"
  | "BA"
  | "BB"
  | "BK"
  | "CB"
  | "CJ"
  | "CL"
  | "CM"
  | "CP"
  | "CR"
  | "EB"
  | "EM"
  | "EX"
  | "GL"
  | "HH"
  | "H2"
  | "H3"
  | "HL"
  | "HY"
  | "ID"
  | "IN"
  | "IS"
  | "JL"
  | "JT"
  | "JV"
  | "LF"
  | "NL"
  | "NS"
  | "NU"
  | "OP"
  | "PO"
  | "PR"
  | "QU"
  | "RI"
  | "SA"
  | "SG"
  | "SP"
  | "SY"
  | "VF"
  | "VI"
  | "WJ"
  | "XX"
  | "ZW"
  | "ZWJ";

export type LineBreakOpportunity = "prohibited" | "allowed" | "mandatory";

export interface LineBreakProfile {
  readonly id: "sytui-line-break-terminal-subset-v1";
  readonly unicodeVersion: "17.0.0";
  readonly ruleRevision: "55";
  readonly conformance: "terminal-subset";
  readonly officialFixture: "bundled-bounded";
  readonly scope: readonly string[];
  readonly tailorings: readonly string[];
}

export interface LineBreakRequest {
  readonly text: string;
  /** Ambiguous East Asian characters occupy one or two terminal cells. */
  readonly ambiguousWidth?: 1 | 2;
}

export interface LineBreakCluster {
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly width: number;
  readonly lineBreakClass: LineBreakClass;
}

/** A boundary always falls between complete grapheme clusters. */
export interface LineBreakBoundary {
  readonly offset: number;
  readonly kind: LineBreakOpportunity;
  readonly leftClusterIndex: number | null;
  readonly rightClusterIndex: number | null;
  readonly leftClass: LineBreakClass | null;
  readonly rightClass: LineBreakClass | null;
}

export interface LineBreakAnalysis {
  readonly profile: LineBreakProfile;
  readonly clusters: readonly LineBreakCluster[];
  readonly boundaries: readonly LineBreakBoundary[];
}

export interface LineWrapRequest extends LineBreakRequest {
  readonly columns: number;
  /** The occupied column at which the first logical line starts. */
  readonly initialColumn?: number;
  /**
   * Optional cell widths for the grapheme clusters in `text`. This lets the
   * renderer reuse the canonical break decisions after applying its profile's
   * control and replacement-cell policy.
   */
  readonly clusterWidths?: readonly number[];
  /** Tab stop used when a cluster is the literal tab character. */
  readonly tabSize?: number;
}

export interface WrappedLine {
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly width: number;
  readonly hardBreak: boolean;
  readonly overflow: boolean;
}

/** Explicitly identifies the supported terminal-focused UAX #14 subset. */
export const LINE_BREAK_PROFILE: LineBreakProfile = Object.freeze({
  id: "sytui-line-break-terminal-subset-v1",
  unicodeVersion: "17.0.0",
  ruleRevision: "55",
  conformance: "terminal-subset",
  officialFixture: "bundled-bounded",
  scope: Object.freeze([
    "grapheme-safe-boundaries",
    "mandatory-breaks",
    "space-and-punctuation-opportunities",
    "cjk-and-emoji-opportunities",
    "uax14-bounded-vectors",
    "deterministic-terminal-wrapping",
  ]),
  tailorings: Object.freeze(["break-after-infix-punctuation-for-narrow-viewports"]),
});
