export type UnicodeProfileId = "sytui-unicode-17-narrow-v1" | "sytui-unicode-17-cjk-wide-v1";

export interface UnicodeProfile {
  readonly id: UnicodeProfileId;
  readonly unicodeVersion: "17.0.0";
  readonly graphemeRevision: "47";
  readonly lineBreakRevision: "55";
  readonly eastAsianWidthRevision: "44";
  readonly ambiguousWidth: 1 | 2;
  readonly tabSize: 4;
  readonly sourceHashes: Readonly<Record<string, string>>;
  readonly hash: string;
}

export type UnicodeTextInput = string | Uint8Array;

export interface UnicodeSegmentRequest {
  readonly text: UnicodeTextInput;
  readonly profile?: UnicodeProfileId;
  readonly initialColumn?: number;
}

export interface UnicodeRenderRequest extends UnicodeSegmentRequest {
  readonly columns: number;
  readonly rows: number;
  readonly wrap?: boolean;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

export type UnicodeDiagnosticCode =
  | "SYTUI_UNICODE_MALFORMED_INPUT"
  | "SYTUI_UNICODE_CLUSTER_TOO_WIDE";

export type UnicodeClusterKind = "text" | "tab" | "hard-break" | "control" | "replacement";

export interface UnicodeDiagnostic {
  readonly code: UnicodeDiagnosticCode;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly count: number;
  readonly message: string;
}

export interface UnicodeCluster {
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly width: number;
  readonly kind: UnicodeClusterKind;
  readonly lineBreakClass: string;
}

export interface UnicodeSegmentation {
  readonly profile: UnicodeProfile;
  readonly clusters: readonly UnicodeCluster[];
  readonly diagnostics: readonly UnicodeDiagnostic[];
  readonly sourceLength: number;
  readonly totalWidth: number;
  readonly maxLineWidth: number;
  readonly semanticHash: string;
}

export interface UnicodeSpan {
  readonly id: string;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

export type UnicodeCell =
  | Readonly<{
      readonly row: number;
      readonly column: number;
      readonly kind: "head";
      readonly spanId: string;
    }>
  | Readonly<{
      readonly row: number;
      readonly column: number;
      readonly kind: "continuation";
      readonly spanId: string;
      readonly headOffset: number;
    }>;

export interface UnicodeRenderResult extends UnicodeSegmentation {
  readonly columns: number;
  readonly rows: number;
  readonly usedRows: number;
  readonly spans: readonly UnicodeSpan[];
  readonly cells: readonly UnicodeCell[];
}

export type GraphemeClass =
  | "CR"
  | "LF"
  | "Control"
  | "Extend"
  | "ZWJ"
  | "Regional_Indicator"
  | "Prepend"
  | "SpacingMark"
  | "L"
  | "V"
  | "T"
  | "LV"
  | "LVT"
  | "Other";

export type IncbClass = "Consonant" | "Extend" | "Linker" | undefined;
export type DataRange = readonly [number, number, string];

export interface GraphemeUnit {
  readonly codePoint: number;
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

export interface DecodedUnit extends GraphemeUnit {
  readonly replacement: boolean;
}

export interface RawCluster {
  readonly units: readonly DecodedUnit[];
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly width: number;
  readonly kind: UnicodeClusterKind;
  readonly lineBreakClass: string;
}

export interface DecodeResult {
  readonly units: readonly DecodedUnit[];
  readonly sourceLength: number;
  readonly malformed: readonly { readonly start: number; readonly end: number }[];
}
