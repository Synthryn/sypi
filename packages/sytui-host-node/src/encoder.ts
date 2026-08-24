import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  redactedCauseMetadata,
  validateContractValue,
  type CapabilitySnapshot,
  type CellFrame,
  type CellLinkRecord,
  type CellStyleRecord,
  type ContractResult,
  type ModeLease,
  type ResourceProfile,
  type RouteEvidence,
  type TerminalOperation,
  type TerminalTransaction,
} from "@sytui/spec";

import {
  encodeStyleBytes,
  isSupportedEncoderColor,
  type EncoderColorDepth,
} from "./encoder-colors.ts";
import { changedRuns, hasAnsiOutput, sameCursor } from "./encoder-diff.ts";
import { hasBoundedFrameLinks, indexFrameLinks } from "./encoder-links.ts";
import {
  validateFrameCollections,
  validateFrameText,
  type FrameValidationIssue,
} from "./encoder-frame-validation.ts";
import { normalizeTerminalResourceProfile } from "./resource-profile.ts";

const ESC = 0x1b;
const BEL = 0x07;
const CSI = 0x5b;
const OSC = 0x5d;
const SYNC_OUTPUT_FEATURE = "sync-output";
const MAX_ID_LENGTH = 20;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const KNOWN_TERMINFO_PROFILES = [
  "ansi",
  "screen",
  "screen-256color",
  "tmux-256color",
  "vt100",
  "xterm",
  "xterm-256color",
  "xterm-direct",
  "xterm-truecolor",
] as const;
const TEXT_ENCODER = new TextEncoder();
const CLOSE_LINK_BYTES = Uint8Array.from([ESC, OSC, ...TEXT_ENCODER.encode("8;;"), BEL]);
const CLOSE_SYNC_OUTPUT_BYTES = Uint8Array.from([ESC, CSI, ...TEXT_ENCODER.encode("?2026l")]);

export type FrameSpan = CellFrame["spans"][number];

export interface FrameIndex {
  readonly frameId: string;
  readonly columns: number;
  readonly noColor: boolean;
  readonly colorDepth: ColorDepth;
  readonly rows: number;
  readonly cursor: CellFrame["cursor"];
  readonly rowSpans: readonly (readonly FrameSpan[])[];
  readonly rowTexts: readonly string[];
  readonly plainRowTexts: readonly string[];
  readonly rowSignatures: readonly string[];
  readonly styles: ReadonlyMap<string, CellStyleRecord>;
  readonly styleBytes: ReadonlyMap<string, Uint8Array>;
  readonly links: ReadonlyMap<string, CellLinkRecord>;
  readonly safeLinkIds: ReadonlySet<string>;
  readonly linkBytes: ReadonlyMap<string, Uint8Array>;
}

type ColorDepth = EncoderColorDepth;

export type EncoderProfile =
  | Readonly<{ readonly kind: "plain" }>
  | Readonly<{
      readonly kind: "ansi";
      readonly colorDepth?: Exclude<ColorDepth, "monochrome">;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
    }>
  | Readonly<{
      readonly kind: "terminfo";
      readonly name: string;
      readonly colorDepth?: Exclude<ColorDepth, "monochrome">;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
    }>;

export interface ResolvedEncoderProfile {
  readonly kind: "plain" | "ansi";
  readonly colorDepth: ColorDepth;
  readonly name: string;
  readonly noColor: boolean;
  readonly osc8: boolean;
  readonly usedFallback: boolean;
}

export interface TerminalEncoderInput {
  readonly transactionId: string;
  readonly targetFrame: CellFrame;
  readonly baselineFrame?: CellFrame | null;
  readonly routeEvidence: RouteEvidence;
  readonly capabilitySnapshot: CapabilitySnapshot;
  readonly resourceProfile: Parameters<typeof normalizeTerminalResourceProfile>[0];
  readonly modeEpoch: string;
  readonly profile: EncoderProfile;
  readonly modeLeases?: readonly ModeLease[];
  readonly forceFullFrame?: boolean;
}

export type EncoderErrorCode =
  | "SYTUI_BOUNDARY_INVALID_UNICODE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE";

export class EncoderInputError extends Error {
  readonly code: EncoderErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: EncoderErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "EncoderInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export function resolveEncoderProfile(profile: EncoderProfile): ResolvedEncoderProfile {
  if (profile.kind === "plain") {
    return Object.freeze({
      kind: "plain",
      colorDepth: "monochrome",
      name: "plain",
      noColor: false,
      osc8: false,
      usedFallback: false,
    });
  }
  if (profile.kind === "ansi") {
    return Object.freeze({
      kind: "ansi",
      colorDepth: profile.noColor === true ? "monochrome" : (profile.colorDepth ?? "ansi16"),
      name: "ansi",
      noColor: profile.noColor === true,
      osc8: profile.osc8 === true,
      usedFallback: false,
    });
  }
  if (KNOWN_TERMINFO_PROFILES.some((name) => name === profile.name)) {
    return Object.freeze({
      kind: "ansi",
      colorDepth:
        profile.noColor === true
          ? "monochrome"
          : (profile.colorDepth ?? terminfoColorDepth(profile.name)),
      name: profile.name,
      noColor: profile.noColor === true,
      osc8: profile.osc8 === true,
      usedFallback: false,
    });
  }
  return Object.freeze({
    kind: "ansi",
    colorDepth: profile.noColor === true ? "monochrome" : (profile.colorDepth ?? "ansi16"),
    name: "ansi",
    noColor: profile.noColor === true,
    osc8: profile.osc8 === true,
    usedFallback: true,
  });
}

function terminfoColorDepth(name: string): Exclude<ColorDepth, "monochrome"> {
  const normalized = name.toLowerCase();
  if (normalized.includes("truecolor") || normalized.includes("24bit")) return "truecolor";
  if (normalized.includes("256color")) return "ansi256";
  return "ansi16";
}

export function encodeTerminalTransaction(
  input: TerminalEncoderInput,
): ContractResult<TerminalTransaction> {
  try {
    const resourceProfile = normalizeTerminalResourceProfile(input.resourceProfile);
    validateInput(input, resourceProfile);
    const profile = resolveEncoderProfile(input.profile);
    const frame = createFrameIndex(input.targetFrame, profile.noColor, profile.colorDepth);
    const baseline =
      input.baselineFrame === undefined || input.baselineFrame === null
        ? null
        : createFrameIndex(input.baselineFrame, profile.noColor, profile.colorDepth);
    const fullFrame =
      profile.kind === "plain" ||
      input.forceFullFrame === true ||
      input.baselineFrame === null ||
      input.baselineFrame === undefined ||
      input.baselineFrame.columns !== input.targetFrame.columns ||
      input.baselineFrame.rows !== input.targetFrame.rows;
    const syncOutput =
      profile.kind === "ansi" && hasCapability(input.capabilitySnapshot, SYNC_OUTPUT_FEATURE);
    const emitsAnsiOutput = profile.kind === "ansi" && hasAnsiOutput(frame, baseline, fullFrame);
    const writer = new TransactionByteWriter(resourceProfile, syncOutput && emitsAnsiOutput);
    const operations: TerminalOperation[] = [];
    if (profile.kind === "plain") {
      encodePlain(frame, writer, operations);
    } else {
      encodeAnsi(frame, baseline, fullFrame, profile, input.capabilitySnapshot, writer, operations);
    }
    const transaction = Object.freeze({
      spec: Object.freeze({ contractId: "TerminalTransaction" as const, revision: "0.2" as const }),
      transactionId: input.transactionId,
      baselineFrameId: fullFrame ? null : (input.baselineFrame?.frameId ?? null),
      targetFrameId: frame.frameId,
      routeEvidence: input.routeEvidence,
      capabilitySnapshot: input.capabilitySnapshot,
      resourceProfile,
      modeEpoch: input.modeEpoch,
      operations: Object.freeze(operations),
      encodedBase64: Buffer.from(writer.bytes).toString("base64"),
      writeBoundaries: Object.freeze(writer.boundaries),
      acceptedByteOffset: 0,
      writerState: "idle" as const,
      recoveryState: "none" as const,
      modeLeases: Object.freeze([...(input.modeLeases ?? [])]),
      outcome: "pending" as const,
    });
    const validated = validateContractValue("TerminalTransaction", transaction);
    if (!validated.ok) return validated;
    return contractSuccess(transaction);
  } catch (cause: unknown) {
    return encoderFailure(cause, input);
  }
}

class TransactionByteWriter {
  readonly #maxBytes: number;
  readonly #maxBoundaries: number;
  readonly #maxOperations: number;
  readonly #bytes: number[] = [];
  readonly #boundaries: number[] = [];
  #reservedBytes: number;
  #reservedBoundaries: number;

  constructor(profile: ResourceProfile, reserveSynchronizedOutput = false) {
    this.#maxBytes = profile.outputBytes;
    this.#maxBoundaries = profile.writeBoundaries;
    this.#maxOperations = profile.terminalOperations;
    this.#reservedBytes = reserveSynchronizedOutput ? CLOSE_SYNC_OUTPUT_BYTES.length : 0;
    this.#reservedBoundaries = reserveSynchronizedOutput ? 1 : 0;
  }

  get bytes(): readonly number[] {
    return this.#bytes;
  }

  get boundaries(): readonly number[] {
    return this.#boundaries;
  }

  get maxOperations(): number {
    return this.#maxOperations;
  }

  closeSynchronizedOutput(): void {
    this.#reservedBytes = 0;
    this.#reservedBoundaries = 0;
    this.append(CLOSE_SYNC_OUTPUT_BYTES);
  }

  append(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    if (this.#bytes.length + bytes.byteLength > this.#maxBytes - this.#reservedBytes) {
      throw new EncoderInputError(
        "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        `at most ${this.#maxBytes} encoded bytes`,
        "encoded output budget",
        "reduce the frame or increase the bounded output profile",
      );
    }
    if (this.#boundaries.length >= this.#maxBoundaries - this.#reservedBoundaries) {
      throw new EncoderInputError(
        "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
        `at most ${this.#maxBoundaries} write boundaries`,
        "write-boundary budget",
        "reduce terminal operations or increase the bounded boundary profile",
      );
    }
    for (const byte of bytes) this.#bytes.push(byte);
    this.#boundaries.push(this.#bytes.length);
  }
}

function encodePlain(
  frame: FrameIndex,
  writer: TransactionByteWriter,
  operations: TerminalOperation[],
): void {
  for (let row = 0; row < frame.rows; row += 1) {
    const text = (frame.plainRowTexts[row] ?? "").trimEnd();
    const suffix = row + 1 < frame.rows ? "\n" : "";
    appendOperation(
      operations,
      { kind: "text", text: `${text}${suffix}` },
      writer,
      `${text}${suffix}`,
    );
  }
}

function encodeAnsi(
  frame: FrameIndex,
  baseline: FrameIndex | null,
  fullFrame: boolean,
  profile: ResolvedEncoderProfile,
  capabilities: CapabilitySnapshot,
  writer: TransactionByteWriter,
  operations: TerminalOperation[],
): void {
  if (!hasAnsiOutput(frame, baseline, fullFrame)) return;
  const osc8 = profile.osc8 && hasCapability(capabilities, "osc-8");
  const syncOutput = hasCapability(capabilities, SYNC_OUTPUT_FEATURE);
  if (syncOutput) {
    appendOperation(
      operations,
      { kind: "feature", feature: SYNC_OUTPUT_FEATURE, enabled: true },
      writer,
    );
    appendBytes(writer, csi("?2026h"));
  }
  try {
    if (fullFrame) {
      appendBytes(writer, csi("2J"));
      appendOperation(operations, { kind: "erase", cells: frame.columns * frame.rows }, writer);
    }
    for (let row = 0; row < frame.rows; row += 1) {
      if (fullFrame) {
        encodeFullAnsiRow(frame, row, osc8, writer, operations);
        continue;
      }
      if (baseline === null) continue;
      for (const run of changedRuns(frame, baseline, row)) {
        encodeAnsiRun(frame, row, run, osc8, writer, operations);
      }
    }
    const cursorChanged = !sameCursor(frame.cursor, baseline?.cursor ?? null);
    if (frame.cursor !== null && (fullFrame || cursorChanged)) {
      appendOperation(
        operations,
        { kind: "cursor", column: frame.cursor.column, row: frame.cursor.row },
        writer,
      );
      appendBytes(writer, cursor(frame.cursor.row, frame.cursor.column));
      appendBytes(writer, csi(frame.cursor.visible ? "?25h" : "?25l"));
    } else if (fullFrame || (cursorChanged && baseline?.cursor !== null)) {
      const previousCursor = baseline?.cursor ?? { column: 0, row: 0 };
      appendOperation(
        operations,
        { kind: "cursor", column: previousCursor.column, row: previousCursor.row },
        writer,
      );
      appendBytes(writer, cursor(previousCursor.row, previousCursor.column));
      appendBytes(writer, csi("?25l"));
    }
  } finally {
    appendSynchronizedOutputClose(syncOutput, operations, writer);
  }
}

function encodeFullAnsiRow(
  frame: FrameIndex,
  row: number,
  osc8: boolean,
  writer: TransactionByteWriter,
  operations: TerminalOperation[],
): void {
  appendOperation(operations, { kind: "cursor", column: 0, row }, writer);
  appendBytes(writer, cursor(row, 0));
  const spans = frame.rowSpans[row] ?? [];
  let activeLink: string | null = null;
  for (const span of spans) {
    if (span.startColumn !== 0) {
      appendOperation(operations, { kind: "cursor", column: span.startColumn, row }, writer);
      appendBytes(writer, cursor(row, span.startColumn));
    }
    const linkId = osc8 ? safeLinkId(frame, span.linkId) : null;
    appendFrameSpan(frame, span, linkId, activeLink, writer, operations);
    activeLink = linkId;
  }
  if (activeLink !== null) {
    appendOperation(operations, { kind: "link", linkId: null }, writer);
    appendBytes(writer, CLOSE_LINK_BYTES);
  }
  appendOperation(operations, { kind: "style", styleId: "0" }, writer);
  appendBytes(writer, csi("0m"));
  appendOperation(operations, { kind: "erase", cells: frame.columns }, writer);
  appendBytes(writer, csi("K"));
}

function encodeAnsiRun(
  frame: FrameIndex,
  row: number,
  run: Readonly<{ readonly start: number; readonly end: number }>,
  osc8: boolean,
  writer: TransactionByteWriter,
  operations: TerminalOperation[],
): void {
  appendOperation(operations, { kind: "cursor", column: run.start, row }, writer);
  appendBytes(writer, cursor(row, run.start));
  let activeLink: string | null = null;
  let column = run.start;
  const spans = frame.rowSpans[row] ?? [];
  for (const span of spans) {
    const spanEnd = span.startColumn + span.width;
    if (spanEnd <= run.start || span.startColumn >= run.end) continue;
    if (span.startColumn > column) {
      appendAnsiBlankRun(span.startColumn - column, activeLink, writer, operations);
      activeLink = null;
    }
    if (span.startColumn !== column) {
      appendOperation(operations, { kind: "cursor", column: span.startColumn, row }, writer);
      appendBytes(writer, cursor(row, span.startColumn));
    }
    const linkId = osc8 ? safeLinkId(frame, span.linkId) : null;
    appendFrameSpan(frame, span, linkId, activeLink, writer, operations);
    activeLink = linkId;
    column = spanEnd;
  }
  if (column < run.end) {
    appendAnsiBlankRun(run.end - column, activeLink, writer, operations);
    activeLink = null;
  }
  if (activeLink !== null) {
    appendOperation(operations, { kind: "link", linkId: null }, writer);
    appendBytes(writer, CLOSE_LINK_BYTES);
  }
  appendOperation(operations, { kind: "style", styleId: "0" }, writer);
  appendBytes(writer, csi("0m"));
}

function appendFrameSpan(
  frame: FrameIndex,
  span: FrameSpan,
  linkId: string | null,
  activeLink: string | null,
  writer: TransactionByteWriter,
  operations: TerminalOperation[],
): void {
  const style = frame.styles.get(span.styleId);
  if (style === undefined) {
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      "a style referenced by every frame span",
      "missing frame style",
      "compose a CellFrame with cross-referenced styles",
    );
  }
  appendOperation(operations, { kind: "style", styleId: style.id }, writer);
  appendBytes(
    writer,
    frame.styleBytes.get(style.id) ?? encodeStyleBytes(style, frame.noColor, frame.colorDepth),
  );
  if (linkId === null && activeLink !== null) {
    appendOperation(operations, { kind: "link", linkId: null }, writer);
    appendBytes(writer, CLOSE_LINK_BYTES);
  } else if (linkId !== null && activeLink !== linkId) {
    if (activeLink !== null) {
      appendOperation(operations, { kind: "link", linkId: null }, writer);
      appendBytes(writer, CLOSE_LINK_BYTES);
    }
    appendOperation(operations, { kind: "link", linkId }, writer);
    appendBytes(writer, encodedLinkBytes(frame, linkId));
  }
  appendOperation(operations, { kind: "text", text: span.text }, writer, span.text);
}

function appendAnsiBlankRun(
  cells: number,
  activeLink: string | null,
  writer: TransactionByteWriter,
  operations: TerminalOperation[],
): void {
  if (cells <= 0) return;
  if (activeLink !== null) {
    appendOperation(operations, { kind: "link", linkId: null }, writer);
    appendBytes(writer, CLOSE_LINK_BYTES);
  }
  appendOperation(operations, { kind: "style", styleId: "0" }, writer);
  appendBytes(writer, csi("0m"));
  appendOperation(operations, { kind: "erase", cells }, writer);
  appendOperation(operations, { kind: "text", text: " ".repeat(cells) }, writer, " ".repeat(cells));
}

function appendSynchronizedOutputClose(
  enabled: boolean,
  operations: TerminalOperation[],
  writer: TransactionByteWriter,
): void {
  if (!enabled) return;
  try {
    appendOperation(
      operations,
      { kind: "feature", feature: SYNC_OUTPUT_FEATURE, enabled: false },
      writer,
    );
  } finally {
    writer.closeSynchronizedOutput();
  }
}

function appendOperation(
  operations: TerminalOperation[],
  operation: TerminalOperation,
  writer: TransactionByteWriter,
  text?: string,
): void {
  if (operations.length >= writer.maxOperations) {
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `at most ${writer.maxOperations} terminal operations`,
      "terminal-operation budget",
      "reduce the frame or increase the bounded operation profile",
    );
  }
  operations.push(operation);
  if (text !== undefined) appendText(writer, text);
}

function appendText(writer: TransactionByteWriter, text: string): void {
  writer.append(TEXT_ENCODER.encode(text));
}

function appendBytes(writer: TransactionByteWriter, bytes: Uint8Array): void {
  writer.append(bytes);
}

function csi(payload: string): Uint8Array {
  return Uint8Array.from([ESC, CSI, ...TEXT_ENCODER.encode(payload)]);
}

function cursor(row: number, column: number): Uint8Array {
  return csi(`${row + 1};${column + 1}H`);
}

function createFrameIndex(frame: CellFrame, noColor: boolean, colorDepth: ColorDepth): FrameIndex {
  if (!hasBoundedFrameLinks(frame)) {
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      "bounded hyperlink metadata",
      "aggregate hyperlink metadata",
      "reduce the link table before encoding the frame",
    );
  }
  const rows: FrameSpan[][] = Array.from({ length: frame.rows }, () => []);
  let previousSpan: FrameSpan | undefined;
  let canonicalOrder = true;
  for (const span of frame.spans) {
    const bucket = rows[span.row];
    if (bucket === undefined) {
      throw new EncoderInputError(
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        "spans inside the frame row range",
        "span outside frame rows",
        "compose a CellFrame with spans inside its viewport",
      );
    }
    if (canonicalOrder && previousSpan !== undefined && compareFrameSpans(previousSpan, span) > 0) {
      canonicalOrder = false;
    }
    previousSpan = span;
    bucket.push(span);
  }
  if (!canonicalOrder) {
    const orderedSpans = frame.spans.toSorted(compareFrameSpans);
    for (const bucket of rows) bucket.length = 0;
    for (const span of orderedSpans) {
      const bucket = rows[span.row];
      if (bucket === undefined) {
        throw new EncoderInputError(
          "SYTUI_BOUNDARY_MALFORMED_VALUE",
          "spans inside the frame row range",
          "span outside frame rows",
          "compose a CellFrame with spans inside its viewport",
        );
      }
      bucket.push(span);
    }
  }
  const rowTexts = rows.map((spans) => rowText(frame.columns, spans));
  const styles = new Map<string, CellStyleRecord>(
    frame.styles.map((style) => [style.id, style] as const),
  );
  const referencedLinkIds = new Set<string>();
  for (let index = 0; index < frame.spans.length; index += 1) {
    const span = frame.spans[index];
    if (span === undefined) continue;
    if (span.linkId !== null) referencedLinkIds.add(span.linkId);
  }
  const links = new Map<string, CellLinkRecord>();
  for (let index = 0; index < frame.links.length; index += 1) {
    const link = frame.links[index];
    if (link === undefined) continue;
    if (referencedLinkIds.has(link.id)) links.set(link.id, link);
  }
  const styleSignatures = new Map<string, string>(
    frame.styles.map((style) => [style.id, JSON.stringify(styleSignature(style))] as const),
  );
  const linkSignatures = new Map<string, string>();
  for (let index = 0; index < frame.links.length; index += 1) {
    const link = frame.links[index];
    if (link === undefined) continue;
    if (referencedLinkIds.has(link.id)) linkSignatures.set(link.id, link.uri);
  }
  const styleBytesById = new Map<string, Uint8Array>(
    frame.styles.map((style) => [style.id, encodeStyleBytes(style, noColor, colorDepth)] as const),
  );
  const frameLinks = indexFrameLinks(frame);
  const rowSignatures = rows.map((spans, row) =>
    rowSignature(rowTexts[row] ?? "", spans, styleSignatures, linkSignatures),
  );
  return {
    frameId: frame.frameId,
    columns: frame.columns,
    noColor,
    colorDepth,
    rows: frame.rows,
    cursor: frame.cursor,
    rowSpans: rows,
    rowTexts,
    plainRowTexts: rowTexts.map((text) => text.trimEnd()),
    rowSignatures,
    styles,
    styleBytes: styleBytesById,
    links,
    safeLinkIds: frameLinks.safeLinkIds,
    linkBytes: frameLinks.linkBytes,
  };
}

function compareFrameSpans(left: FrameSpan, right: FrameSpan): number {
  return (
    left.row - right.row || left.startColumn - right.startColumn || left.id.localeCompare(right.id)
  );
}

function rowText(columns: number, spans: readonly FrameSpan[]): string {
  const parts: string[] = [];
  let column = 0;
  for (const span of spans) {
    if (column < span.startColumn) {
      parts.push(" ".repeat(span.startColumn - column));
    }
    parts.push(span.text);
    column += span.width;
  }
  if (column < columns) parts.push(" ".repeat(columns - column));
  return parts.join("");
}

function rowSignature(
  text: string,
  spans: readonly FrameSpan[],
  styleSignatures: ReadonlyMap<string, string>,
  linkSignatures: ReadonlyMap<string, string>,
): string {
  const signatureParts: unknown[] = [text];
  for (const span of spans) {
    // IDs are frame-local. Include rendered style/link values so a reused ID
    // cannot incorrectly suppress an incremental row.
    signatureParts.push([
      span.startColumn,
      span.width,
      span.styleId,
      styleSignatures.get(span.styleId) ?? null,
      span.linkId,
      span.linkId === null ? null : (linkSignatures.get(span.linkId) ?? null),
    ]);
  }
  return JSON.stringify(signatureParts) ?? "";
}

function styleSignature(style: CellStyleRecord): readonly [string, string, readonly string[]] {
  return [style.foreground, style.background, style.attributes];
}

function encodedLinkBytes(frame: FrameIndex, linkId: string): Uint8Array {
  const bytes = frame.linkBytes.get(linkId);
  if (bytes !== undefined) return bytes;
  throw new EncoderInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    "a link referenced by every encoded span",
    "missing frame link",
    "compose a CellFrame with cross-referenced links",
  );
}

function safeLinkId(frame: FrameIndex, linkId: string | null): string | null {
  return linkId !== null && frame.safeLinkIds.has(linkId) ? linkId : null;
}

function hasCapability(snapshot: CapabilitySnapshot, feature: string): boolean {
  return snapshot.evidence.some(
    (record) => record.feature === feature && record.state === "observed",
  );
}

function validateInput(input: TerminalEncoderInput, resourceProfile: ResourceProfile): void {
  validateIdentity(input.transactionId, "transaction ID");
  validateIdentity(input.modeEpoch, "mode epoch");
  if (input.targetFrame.frameId.length > MAX_ID_LENGTH) {
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      "a bounded frame ID",
      "oversized frame ID",
      "use the canonical bounded frame identity",
    );
  }
  throwFrameIssue(validateFrameCollections(input.targetFrame, "target frame"));
  throwFrameLinkIssue(input.targetFrame, "target frame");
  throwFrameIssue(validateFrameText(input.targetFrame));
  validateFrameColors(input.targetFrame);
  if (input.baselineFrame !== undefined && input.baselineFrame !== null) {
    throwFrameIssue(validateFrameCollections(input.baselineFrame, "baseline frame"));
    throwFrameLinkIssue(input.baselineFrame, "baseline frame");
    throwFrameIssue(validateFrameText(input.baselineFrame));
    validateFrameColors(input.baselineFrame);
  }
  const frame = validateContractValue("CellFrame", input.targetFrame);
  if (!frame.ok)
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      "a valid CellFrame",
      "invalid target frame",
      "compose a valid CellFrame",
    );
  if (input.baselineFrame !== undefined && input.baselineFrame !== null) {
    const baseline = validateContractValue("CellFrame", input.baselineFrame);
    if (!baseline.ok)
      throw new EncoderInputError(
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        "a valid CellFrame",
        "invalid baseline frame",
        "compose a valid CellFrame",
      );
  }
  const route = validateContractValue("RouteEvidence", input.routeEvidence);
  if (!route.ok)
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      "valid route evidence",
      "invalid route evidence",
      "provide current route evidence",
    );
  const capability = validateContractValue("CapabilitySnapshot", input.capabilitySnapshot);
  if (!capability.ok)
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      "a valid capability snapshot",
      "invalid capability snapshot",
      "provide current capability evidence",
    );
  const profile = validateContractValue("ResourceProfile", resourceProfile);
  if (!profile.ok)
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      "a valid resource profile",
      "invalid resource profile",
      "provide a bounded output profile",
    );
}

function validateIdentity(value: string, label: string): void {
  if (!/^(?:0|[1-9][0-9]{0,19})$/u.test(value) || BigInt(value) > UINT64_MAX) {
    throw new EncoderInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      `a canonical uint64 ${label}`,
      "invalid identity",
      `provide a decimal ${label} within uint64 range`,
    );
  }
}

function throwFrameIssue(issue: FrameValidationIssue | null): void {
  if (issue === null) return;
  throw new EncoderInputError(issue.code, issue.expected, issue.received, issue.remedy);
}

function throwFrameLinkIssue(frame: CellFrame, label: string): void {
  if (hasBoundedFrameLinks(frame)) return;
  throw new EncoderInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    "bounded hyperlink metadata",
    `${label} aggregate hyperlink metadata`,
    "reduce the link table before encoding the frame",
  );
}

function validateFrameColors(frame: CellFrame): void {
  for (const style of frame.styles) {
    validateFrameColor(style.foreground, "foreground");
    validateFrameColor(style.background, "background");
  }
}

function validateFrameColor(value: string, label: string): void {
  if (isSupportedEncoderColor(value)) return;
  throw new EncoderInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    "default, an ANSI16 color, ansi256:<0-255>, or truecolor:<rrggbb>",
    `${label}=${value}`,
    "lower semantic colors to a supported terminal literal before encoding the CellFrame",
  );
}

function encoderFailure(cause: unknown, input: TerminalEncoderInput): ContractResult<never> {
  const context = contractErrorContext({
    contractId: "TerminalTransaction",
    contractRevision: "0.2",
    correlationId: input.transactionId,
    cause: redactedCauseMetadata(cause),
  });
  if (cause instanceof EncoderInputError) {
    return contractFailure({
      code: cause.code,
      class: cause.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
      operation: "schema.validate",
      expected: [cause.expected],
      received: [cause.received],
      remedy: cause.remedy,
      context,
    });
  }
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a deterministic terminal transaction"],
    received: ["encoder failure"],
    remedy: "inspect the typed failure and correct the frame or profile",
    context,
  });
}
