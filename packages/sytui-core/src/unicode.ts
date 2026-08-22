import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
} from "@sytui/spec";
import { buildRawClusters } from "./unicode-grapheme.ts";
import { decodeInput, UnicodeInputError, type UnicodeFailureCode } from "./unicode-input.ts";
import { getUnicodeProfile, UNICODE_PROFILES } from "./unicode-profile.ts";
import { renderClusters } from "./unicode-render.ts";
import {
  buildSegmentation,
  malformedDiagnostics,
  materializeClusters,
} from "./unicode-segmentation.ts";
import type {
  UnicodeProfile,
  UnicodeProfileId,
  UnicodeRenderRequest,
  UnicodeRenderResult,
  UnicodeSegmentRequest,
  UnicodeSegmentation,
  UnicodeTextInput,
} from "./unicode-types.ts";

const MAX_TEXT_UNITS = 1_000_000;
const MAX_DIMENSION = 32_768;
const MAX_OWNER_ID = 128;

export { getUnicodeProfile, UNICODE_PROFILES };
export type {
  UnicodeCell,
  UnicodeCluster,
  UnicodeClusterKind,
  UnicodeDiagnostic,
  UnicodeDiagnosticCode,
  UnicodeProfile,
  UnicodeProfileId,
  UnicodeRenderRequest,
  UnicodeRenderResult,
  UnicodeSegmentRequest,
  UnicodeSegmentation,
  UnicodeSpan,
  UnicodeTextInput,
} from "./unicode-types.ts";

export function segmentUnicode(
  request: UnicodeSegmentRequest,
): ContractResult<UnicodeSegmentation> {
  try {
    const profile = getProfileOrThrow(request.profile);
    validateSegmentRequest(request);
    const decoded = decodeInput(request.text);
    const rawClusters = buildRawClusters(decoded.units, profile);
    const initialColumn = request.initialColumn ?? 0;
    const clusters = materializeClusters(rawClusters, profile, initialColumn);
    const diagnostics = malformedDiagnostics(decoded.malformed);
    return contractSuccess(buildSegmentation(profile, clusters, diagnostics, decoded.sourceLength));
  } catch (cause: unknown) {
    return unicodeFailure(cause);
  }
}

export function renderUnicode(request: UnicodeRenderRequest): ContractResult<UnicodeRenderResult> {
  try {
    const profile = getProfileOrThrow(request.profile);
    validateRenderRequest(request);
    const decoded = decodeInput(request.text);
    const rawClusters = buildRawClusters(decoded.units, profile);
    const diagnostics = malformedDiagnostics(decoded.malformed);
    const rendered = renderClusters(
      rawClusters,
      profile,
      request,
      diagnostics,
      decoded.sourceLength,
    );
    return contractSuccess(rendered);
  } catch (cause: unknown) {
    return unicodeFailure(cause);
  }
}

function getProfileOrThrow(id: UnicodeProfileId | undefined): UnicodeProfile {
  return getUnicodeProfile(id ?? "sytui-unicode-17-narrow-v1");
}

function validateSegmentRequest(request: UnicodeSegmentRequest): void {
  validateTextInput(request.text);
  validateDimension(request.initialColumn ?? 0, "initial column");
}

function validateRenderRequest(request: UnicodeRenderRequest): void {
  validateTextInput(request.text);
  validateDimension(request.columns, "columns");
  validateDimension(request.rows, "rows");
  validateDimension(request.initialColumn ?? 0, "initial column");
  if ((request.initialColumn ?? 0) > request.columns) {
    invalid("an initial column within the viewport", String(request.initialColumn));
  }
  const semanticOwner = request.semanticOwner ?? "0";
  if (semanticOwner.length === 0 || semanticOwner.length > MAX_OWNER_ID) {
    invalid("a semantic owner ID between 1 and 128 characters", semanticOwner);
  }
  if (request.hitOwner !== undefined && request.hitOwner !== null) {
    if (request.hitOwner.length === 0 || request.hitOwner.length > MAX_OWNER_ID) {
      invalid("a hit owner ID between 1 and 128 characters", request.hitOwner);
    }
  }
}

function validateTextInput(input: UnicodeTextInput): void {
  if (!(typeof input === "string" || input instanceof Uint8Array)) {
    invalid("a string or Uint8Array text input", typeof input);
  }
  if (input.length > MAX_TEXT_UNITS) limit("text units", input.length);
}

function validateDimension(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_DIMENSION) limit(label, value);
}

function invalid(expected: string, received: string): never {
  throw new UnicodeInputError(
    "SYTUI_UNICODE_INVALID_INPUT",
    expected,
    received,
    "send a bounded Unicode value with the documented profile and viewport fields",
  );
}

function limit(label: string, received: number): never {
  throw new UnicodeInputError(
    "SYTUI_UNICODE_LIMIT_EXCEEDED",
    `${label} within the Unicode transaction limit`,
    `${label}=${String(received)}`,
    "reduce the text or viewport dimensions and retry",
  );
}

function unsafe(label: string, received: number): never {
  throw new UnicodeInputError(
    "SYTUI_UNICODE_UNSAFE_NUMBER",
    `${label} as a non-negative safe integer`,
    `${label}=${String(received)}`,
    "replace the value with a bounded terminal cell measurement",
  );
}

function unicodeFailure(cause: unknown): ContractResult<never> {
  if (cause instanceof UnicodeInputError) {
    return contractFailure({
      code: unicodeContractCode(cause.code),
      class: cause.code === "SYTUI_UNICODE_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
      operation: "boundary.parse",
      expected: [cause.expected],
      received: [cause.received],
      remedy: cause.remedy,
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: SYTUI_CORE_REVISION,
      }),
    });
  }
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a valid Unicode transaction"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the Unicode input and retry",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

function unicodeContractCode(
  code: UnicodeFailureCode,
):
  | "SYTUI_BOUNDARY_INVALID_UNICODE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER" {
  switch (code) {
    case "SYTUI_UNICODE_INVALID_INPUT":
      return "SYTUI_BOUNDARY_INVALID_UNICODE";
    case "SYTUI_UNICODE_LIMIT_EXCEEDED":
      return "SYTUI_BOUNDARY_LIMIT_EXCEEDED";
    case "SYTUI_UNICODE_UNSAFE_NUMBER":
      return "SYTUI_BOUNDARY_UNSAFE_NUMBER";
  }
}
