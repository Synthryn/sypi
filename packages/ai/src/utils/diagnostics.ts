export interface DiagnosticErrorInfo {
  name?: string;
  message: string;
  stack?: string;
  code?: string | number;
}

export interface AssistantMessageDiagnostic {
  type: string;
  timestamp: number;
  error?: DiagnosticErrorInfo;
  details?: Record<string, unknown>;
}

const PROVIDER_DIAGNOSTIC_CODES = {
  transport: "provider.transport_failed",
  response: "provider.response_failed",
  protocol: "provider.protocol_failed",
  unknown: "provider.unknown_failed",
} as const;

const PROVIDER_DIAGNOSTIC_MESSAGES = {
  [PROVIDER_DIAGNOSTIC_CODES.transport]: "provider: transport failed",
  [PROVIDER_DIAGNOSTIC_CODES.response]: "provider: response failed",
  [PROVIDER_DIAGNOSTIC_CODES.protocol]: "provider: protocol failed",
  [PROVIDER_DIAGNOSTIC_CODES.unknown]: "provider: request failed",
} as const;

export const MAX_PROVIDER_DIAGNOSTIC_BYTES = 4096;
export const MAX_PROVIDER_DIAGNOSTIC_WORK_UNITS = 8;

export type ProviderDiagnosticKind = keyof typeof PROVIDER_DIAGNOSTIC_CODES;
export type ProviderDiagnosticCode = (typeof PROVIDER_DIAGNOSTIC_CODES)[ProviderDiagnosticKind];

export interface ProviderDiagnostic {
  code: ProviderDiagnosticCode;
  message: (typeof PROVIDER_DIAGNOSTIC_MESSAGES)[ProviderDiagnosticCode];
  status?: number;
  bytes?: number;
  workUnits?: number;
}

type ProviderDiagnosticInput = {
  status?: unknown;
  bytes?: unknown;
  workUnits?: unknown;
};

function boundedInteger(value: unknown, ceiling: number, minimum: number): number | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum)
    return undefined;
  return Math.min(value, ceiling);
}

function providerDiagnosticKind(value: string): ProviderDiagnosticKind {
  return Object.hasOwn(PROVIDER_DIAGNOSTIC_CODES, value)
    ? (value as ProviderDiagnosticKind)
    : "unknown";
}

function providerDiagnosticInput(value: unknown): ProviderDiagnosticInput | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as ProviderDiagnosticInput)
    : undefined;
}

/** Bounded, content-free provider failure record for future provider bridges. */
export function createProviderDiagnostic(kind: string, input?: unknown): ProviderDiagnostic {
  const normalizedKind = providerDiagnosticKind(kind);
  const code = PROVIDER_DIAGNOSTIC_CODES[normalizedKind];
  const source = providerDiagnosticInput(input);
  const status = boundedInteger(source?.status, 599, 100);
  const bytes = boundedInteger(source?.bytes, MAX_PROVIDER_DIAGNOSTIC_BYTES, 0);
  const workUnits = boundedInteger(source?.workUnits, MAX_PROVIDER_DIAGNOSTIC_WORK_UNITS, 0);

  return {
    code,
    message: PROVIDER_DIAGNOSTIC_MESSAGES[code],
    ...(status === undefined ? {} : { status }),
    ...(bytes === undefined ? {} : { bytes }),
    ...(workUnits === undefined ? {} : { workUnits }),
  };
}

export function formatThrownValue(value: unknown): string {
  if (value instanceof Error) return value.message || value.name;
  if (typeof value === "string") return value;
  return String(value);
}

export function extractDiagnosticError(error: unknown): DiagnosticErrorInfo {
  if (!(error instanceof Error)) return { name: "ThrownValue", message: formatThrownValue(error) };
  const code = (error as Error & { code?: unknown }).code;
  return {
    name: error.name || undefined,
    message: error.message || error.name,
    stack: error.stack,
    code: typeof code === "string" || typeof code === "number" ? code : undefined,
  };
}

export function createAssistantMessageDiagnostic(
  type: string,
  error: unknown,
  details?: Record<string, unknown>,
): AssistantMessageDiagnostic {
  return { type, timestamp: Date.now(), error: extractDiagnosticError(error), details };
}

export function appendAssistantMessageDiagnostic(
  message: { diagnostics?: AssistantMessageDiagnostic[] },
  diagnostic: AssistantMessageDiagnostic,
): void {
  message.diagnostics = [...(message.diagnostics ?? []), diagnostic];
}
