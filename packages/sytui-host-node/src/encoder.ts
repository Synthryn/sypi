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
  "tmux-256color",
  "vt100",
  "xterm",
  "xterm-256color",
] as const;
const ANSI_COLOR_NAMES = new Set([
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
]);
const TEXT_ENCODER = new TextEncoder();
const CLOSE_LINK_BYTES = Object.freeze([ESC, OSC, ...TEXT_ENCODER.encode("8;;"), BEL]);
const CLOSE_SYNC_OUTPUT_BYTES = Object.freeze([ESC, CSI, ...TEXT_ENCODER.encode("?2026l")]);

type FrameSpan = CellFrame["spans"][number];

interface FrameIndex {
  readonly frameId: string;
  readonly columns: number;
  readonly noColor: boolean;
  readonly rows: number;
  readonly cursor: CellFrame["cursor"];
  readonly rowSpans: readonly (readonly FrameSpan[])[];
  readonly rowTexts: readonly string[];
  readonly plainRowTexts: readonly string[];
  readonly rowSignatures: readonly string[];
  readonly styles: ReadonlyMap<string, CellStyleRecord>;
  readonly styleBytes: ReadonlyMap<string, readonly number[]>;
  readonly links: ReadonlyMap<string, CellLinkRecord>;
  readonly linkBytes: ReadonlyMap<string, readonly number[]>;
}

export type EncoderProfile =
  | Readonly<{ readonly kind: "plain" }>
  | Readonly<{ readonly kind: "ansi"; readonly noColor?: boolean; readonly osc8?: boolean }>
  | Readonly<{
      readonly kind: "terminfo";
      readonly name: string;
      readonly noColor?: boolean;
      readonly osc8?: boolean;
    }>;

export interface ResolvedEncoderProfile {
  readonly kind: "plain" | "ansi";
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
  readonly resourceProfile: ResourceProfile;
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
      name: "plain",
      noColor: false,
      osc8: false,
      usedFallback: false,
    });
  }
  if (profile.kind === "ansi") {
    return Object.freeze({
      kind: "ansi",
      name: "ansi",
      noColor: profile.noColor === true,
      osc8: profile.osc8 === true,
      usedFallback: false,
    });
  }
  if (KNOWN_TERMINFO_PROFILES.some((name) => name === profile.name)) {
    return Object.freeze({
      kind: "ansi",
      name: profile.name,
      noColor: profile.noColor === true,
      osc8: profile.osc8 === true,
      usedFallback: false,
    });
  }
  return Object.freeze({
    kind: "ansi",
    name: "ansi",
    noColor: profile.noColor === true,
    osc8: profile.osc8 === true,
    usedFallback: true,
  });
}

export function encodeTerminalTransaction(
  input: TerminalEncoderInput,
): ContractResult<TerminalTransaction> {
  try {
    validateInput(input);
    const profile = resolveEncoderProfile(input.profile);
    const frame = createFrameIndex(input.targetFrame, profile.noColor);
    const baseline =
      input.baselineFrame === undefined || input.baselineFrame === null
        ? null
        : createFrameIndex(input.baselineFrame, profile.noColor);
    const fullFrame =
      profile.kind === "plain" ||
      input.forceFullFrame === true ||
      input.baselineFrame === null ||
      input.baselineFrame === undefined ||
      input.baselineFrame.columns !== input.targetFrame.columns ||
      input.baselineFrame.rows !== input.targetFrame.rows;
    const syncOutput =
      profile.kind === "ansi" && hasCapability(input.capabilitySnapshot, SYNC_OUTPUT_FEATURE);
    const writer = new TransactionByteWriter(input.resourceProfile, syncOutput);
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
      resourceProfile: input.resourceProfile,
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
    this.append(Uint8Array.from(CLOSE_SYNC_OUTPUT_BYTES));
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
      if (
        !fullFrame &&
        baseline !== null &&
        frame.rowSignatures[row] === baseline.rowSignatures[row]
      ) {
        continue;
      }
      appendOperation(operations, { kind: "cursor", column: 0, row }, writer);
      appendBytes(writer, cursor(row, 0));
      if (!fullFrame) {
        appendOperation(operations, { kind: "erase", cells: frame.columns }, writer);
        appendBytes(writer, csi("2K"));
      }
      const spans = frame.rowSpans[row] ?? [];
      let activeLink: string | null = null;
      for (const span of spans) {
        if (span.startColumn !== 0) {
          appendOperation(operations, { kind: "cursor", column: span.startColumn, row }, writer);
          appendBytes(writer, cursor(row, span.startColumn));
        }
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
        appendBytes(writer, frame.styleBytes.get(style.id) ?? styleBytes(style, frame.noColor));
        if (osc8 && span.linkId === null && activeLink !== null) {
          appendOperation(operations, { kind: "link", linkId: null }, writer);
          appendBytes(writer, CLOSE_LINK_BYTES);
          activeLink = null;
        } else if (osc8 && span.linkId !== null && activeLink !== span.linkId) {
          if (activeLink !== null) {
            appendOperation(operations, { kind: "link", linkId: null }, writer);
            appendBytes(writer, CLOSE_LINK_BYTES);
          }
          appendOperation(operations, { kind: "link", linkId: span.linkId }, writer);
          appendBytes(writer, encodedLinkBytes(frame, span.linkId));
          activeLink = span.linkId;
        }
        appendOperation(operations, { kind: "text", text: span.text }, writer, span.text);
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
    if (frame.cursor !== null) {
      appendOperation(
        operations,
        { kind: "cursor", column: frame.cursor.column, row: frame.cursor.row },
        writer,
      );
      appendBytes(writer, cursor(frame.cursor.row, frame.cursor.column));
      appendBytes(writer, csi(frame.cursor.visible ? "?25h" : "?25l"));
    } else if (fullFrame || baseline?.cursor !== null) {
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

function appendBytes(writer: TransactionByteWriter, bytes: readonly number[]): void {
  writer.append(Uint8Array.from(bytes));
}

function csi(payload: string): number[] {
  return [ESC, CSI, ...TEXT_ENCODER.encode(payload)];
}

function cursor(row: number, column: number): number[] {
  return csi(`${row + 1};${column + 1}H`);
}

function linkBytesForUri(uri: string): readonly number[] {
  return [ESC, OSC, ...TEXT_ENCODER.encode(`8;;${uri}`), BEL];
}

function styleBytes(style: CellStyleRecord, noColor = false): number[] {
  const codes: string[] = ["0"];
  for (const attribute of style.attributes) {
    codes.push(
      attribute === "bold"
        ? "1"
        : attribute === "dim"
          ? "2"
          : attribute === "italic"
            ? "3"
            : attribute === "underline"
              ? "4"
              : "7",
    );
  }
  if (!noColor) codes.push(colorCode(style.foreground, false), colorCode(style.background, true));
  return csi(`${codes.join(";")}m`);
}

function colorCode(color: string, background: boolean): string {
  const defaultCode = background ? "49" : "39";
  if (color === "default") return defaultCode;
  const rgb = parseRgb(color);
  if (rgb !== null) return `${background ? "48" : "38"};2;${rgb[0]};${rgb[1]};${rgb[2]}`;
  const named = ansiColorCode(color, background);
  if (named !== null) return named;
  throw new EncoderInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    "default, an ANSI color name, or a #RRGGBB color",
    color,
    "resolve semantic colors before encoding the CellFrame",
  );
}

function parseRgb(value: string): readonly [number, number, number] | null {
  if (!/^#[0-9a-f]{6}$/iu.test(value)) return null;
  return Object.freeze([
    Number.parseInt(value.slice(1, 3), 16),
    Number.parseInt(value.slice(3, 5), 16),
    Number.parseInt(value.slice(5, 7), 16),
  ]);
}

function ansiColorCode(color: string, background: boolean): string | null {
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
  const index = names.indexOf(color.toLowerCase());
  if (index < 0) return null;
  return String((background ? 40 : 30) + index);
}

function createFrameIndex(frame: CellFrame, noColor: boolean): FrameIndex {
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
  const links = new Map<string, CellLinkRecord>(
    frame.links.map((link) => [link.id, link] as const),
  );
  const styleBytesById = new Map<string, readonly number[]>(
    frame.styles.map((style) => [style.id, styleBytes(style, noColor)] as const),
  );
  const linkBytesById = new Map<string, readonly number[]>(
    frame.links.map((link) => [link.id, linkBytesForUri(link.uri)] as const),
  );
  const rowSignatures = rows.map((spans, row) =>
    rowSignature(rowTexts[row] ?? "", spans, styles, links),
  );
  return {
    frameId: frame.frameId,
    columns: frame.columns,
    noColor,
    rows: frame.rows,
    cursor: frame.cursor,
    rowSpans: rows,
    rowTexts,
    plainRowTexts: rowTexts.map((text) => text.trimEnd()),
    rowSignatures,
    styles,
    styleBytes: styleBytesById,
    links,
    linkBytes: linkBytesById,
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
  styles: ReadonlyMap<string, CellStyleRecord>,
  links: ReadonlyMap<string, CellLinkRecord>,
): string {
  const signature = spans
    .map((span) => {
      const style = styles.get(span.styleId);
      const link = span.linkId === null ? null : (links.get(span.linkId)?.uri ?? null);
      // IDs are frame-local. Include their rendered values so a reused ID with
      // changed style/link data cannot incorrectly suppress an incremental row.
      return JSON.stringify([
        span.startColumn,
        span.width,
        span.styleId,
        style?.foreground ?? null,
        style?.background ?? null,
        style?.attributes ?? null,
        span.linkId,
        link,
      ]);
    })
    .join(";");
  return `${text}|${signature}`;
}

function encodedLinkBytes(frame: FrameIndex, linkId: string): readonly number[] {
  const bytes = frame.linkBytes.get(linkId);
  if (bytes !== undefined) return bytes;
  throw new EncoderInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    "a link referenced by every encoded span",
    "missing frame link",
    "compose a CellFrame with cross-referenced links",
  );
}

function hasCapability(snapshot: CapabilitySnapshot, feature: string): boolean {
  return snapshot.evidence.some(
    (record) => record.feature === feature && record.state === "observed",
  );
}

function validateInput(input: TerminalEncoderInput): void {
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
  validateFrameText(input.targetFrame);
  validateFrameColors(input.targetFrame);
  if (input.baselineFrame !== undefined && input.baselineFrame !== null) {
    validateFrameText(input.baselineFrame);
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
  const profile = validateContractValue("ResourceProfile", input.resourceProfile);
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

function validateFrameText(frame: CellFrame): void {
  const links = new Map<string, CellLinkRecord>(
    frame.links.map((link) => [link.id, link] as const),
  );
  for (const span of frame.spans) {
    if (hasUnpairedSurrogate(span.text) || hasTerminalControl(span.text)) {
      throw new EncoderInputError(
        "SYTUI_BOUNDARY_INVALID_UNICODE",
        "well-formed printable Unicode frame text",
        "malformed or terminal-control text",
        "normalize text before composing the CellFrame",
      );
    }
    if (span.linkId !== null) {
      const link = links.get(span.linkId);
      if (link !== undefined && hasTerminalControl(link.uri)) {
        throw new EncoderInputError(
          "SYTUI_BOUNDARY_MALFORMED_VALUE",
          "a printable link URI",
          "terminal-control link URI",
          "remove controls from the link URI",
        );
      }
    }
  }
}

function validateFrameColors(frame: CellFrame): void {
  for (const style of frame.styles) {
    validateFrameColor(style.foreground, "foreground");
    validateFrameColor(style.background, "background");
  }
}

function validateFrameColor(value: string, label: string): void {
  if (
    value === "default" ||
    ANSI_COLOR_NAMES.has(value.toLowerCase()) ||
    /^#[0-9a-f]{6}$/iu.test(value)
  ) {
    return;
  }
  throw new EncoderInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    "default, an ANSI color name, or a #RRGGBB color",
    `${label}=${value}`,
    "resolve semantic colors before encoding the CellFrame",
  );
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function hasTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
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
