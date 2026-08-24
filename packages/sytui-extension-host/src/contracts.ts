import type { JsonValue, ResourceProfile, SYTUI_CORE_REVISION } from "@sytui/spec";

export const COMPONENT_WORLD_REVISION = "0.1" as const;
export const MAX_COMPONENT_IMPORTS = 32;
export const MAX_COMPONENT_CAPABILITIES = 32;
const MAX_ERROR_TEXT = 512;
const SENSITIVE_ERROR_PATTERN =
  /\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|password|secret)\b/iu;

export type ComponentHostErrorCode =
  | "SYTUI_COMPONENT_BREAKER_OPEN"
  | "SYTUI_COMPONENT_CANCELLED"
  | "SYTUI_COMPONENT_CAPABILITY_DENIED"
  | "SYTUI_COMPONENT_CLOSED"
  | "SYTUI_COMPONENT_DEADLINE"
  | "SYTUI_COMPONENT_API_RANGE_INVALID"
  | "SYTUI_COMPONENT_API_RANGE_MISSING"
  | "SYTUI_COMPONENT_API_UNSUPPORTED"
  | "SYTUI_COMPONENT_IMPORT_DENIED"
  | "SYTUI_COMPONENT_INVALID_INPUT"
  | "SYTUI_COMPONENT_INVALID_STATE"
  | "SYTUI_COMPONENT_PROTOCOL_VIOLATION"
  | "SYTUI_COMPONENT_RESOURCE_LIMIT"
  | "SYTUI_COMPONENT_RUNNER_DIED"
  | "SYTUI_COMPONENT_STALE"
  | "SYTUI_COMPONENT_TASK_TERMINAL"
  | "SYTUI_COMPONENT_TRAP";

export type ComponentHostErrorClass =
  | "cancelled"
  | "contract-mismatch"
  | "host-failure"
  | "invalid-input"
  | "invalid-state"
  | "protocol-violation"
  | "resource-limit"
  | "security-refusal"
  | "stale-generation"
  | "unavailable-capability";

export interface ComponentHostError {
  readonly code: ComponentHostErrorCode;
  readonly class: ComponentHostErrorClass;
  readonly operation: string;
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly retryability: "after-correction" | "bounded" | "never";
  readonly terminalOutcome: "cancelled" | "failed" | "rejected" | "unavailable";
  readonly redacted: true;
}

export type ComponentHostResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ComponentHostError }>;

export interface ComponentCapabilityRequest {
  readonly capability: string;
  readonly required: boolean;
  readonly scope: string;
}

export interface ComponentManifest {
  readonly manifestRevision: "0.1";
  readonly packageId: string;
  readonly artifactVersion: string;
  readonly artifactDigest: string;
  readonly contractId: "sytui.core";
  readonly contractRevision: typeof SYTUI_CORE_REVISION;
  readonly semanticHash: string;
  /** Optional during the compatibility migration; strict hosts require it. */
  readonly extensionApi?: string;
  readonly contributionId: string;
  readonly installationId: string;
  readonly instanceId: string;
  readonly displayName: string;
  readonly extensionClass: "component";
  readonly imports: readonly string[];
  readonly capabilityRequests: readonly ComponentCapabilityRequest[];
  readonly resourceProfile: ResourceProfile;
  readonly stateSchemaRevision: "0";
  readonly platforms: readonly string[];
  readonly licenseExpression: string;
  readonly publisher: Readonly<{ readonly name: string; readonly source: string }>;
  readonly provenanceDigest: string | null;
}

export interface ComponentImportRule {
  readonly importId: string;
  readonly capability: string;
}

export interface LegacyExtensionApiCompatibility {
  /** Absolute UTC expiry for the migration-only compatibility window. */
  readonly expiresAt: string;
}

export interface ComponentHostPolicy {
  readonly importAllowlist: readonly ComponentImportRule[];
  readonly supportedCapabilities: readonly string[];
  readonly applicationCapabilities: readonly string[];
  readonly userCapabilities: readonly string[];
  readonly resourceLimits: ResourceProfile;
  /** Host API version checked against each manifest's extensionApi range. */
  readonly extensionApiVersion?: string;
  /**
   * @deprecated Hosts refuse missing extensionApi ranges by default. Keep this
   * strict-only field for policy source compatibility; it cannot allow legacy
   * manifests.
   */
  readonly requireExtensionApi?: boolean;
  /** Migration-only opt-in; production policies must omit this field. */
  readonly legacyExtensionApiCompatibility?: LegacyExtensionApiCompatibility;
}

export interface ComponentHostAdmissionOptions {
  /** Injected epoch milliseconds for deterministic legacy-window checks. */
  readonly nowEpochMs?: number;
}

export interface ComponentGrant {
  readonly capabilities: readonly string[];
  readonly capabilityScopes: readonly Readonly<{
    readonly capability: string;
    readonly scope: string;
  }>[];
  readonly imports: readonly string[];
}

export interface ComponentRunnerBudget {
  readonly memoryBytes: number;
  readonly stackBytes: number;
  readonly executionMicros: number;
  readonly hostCallMicros: number;
  readonly messageBytes: number;
  readonly sceneNodes: number;
  readonly sceneDepth: number;
  readonly pendingTasks: number;
  readonly eventsPerSecond: number;
  readonly outputBytes: number;
}

export interface ComponentRunnerStartRequest {
  readonly worldRevision: typeof COMPONENT_WORLD_REVISION;
  readonly packageId: string;
  readonly installationId: string;
  readonly instanceId: string;
  readonly generation: string;
  readonly imports: readonly string[];
  readonly capabilities: readonly string[];
  readonly budget: ComponentRunnerBudget;
}

export interface ComponentRunnerTurnRequest {
  readonly instanceId: string;
  readonly generation: string;
  readonly expectedRevision: string | null;
  readonly payload: JsonValue;
  readonly budget: ComponentRunnerBudget;
}

export interface ComponentRunnerStopRequest {
  readonly instanceId: string;
  readonly generation: string;
  readonly reason: "close" | "failure" | "restart";
}

export interface ComponentRunner {
  start(request: ComponentRunnerStartRequest): Promise<unknown>;
  turn(request: ComponentRunnerTurnRequest): Promise<unknown>;
  stop(request: ComponentRunnerStopRequest): Promise<void>;
  forceDispose(request: ComponentRunnerStopRequest): void;
}

export type ComponentExecutionGateResult =
  | Readonly<{ readonly kind: "completed"; readonly value: unknown }>
  | Readonly<{ readonly kind: "deadline" }>;

export interface ComponentExecutionGate {
  run(
    limitMicros: number,
    operation: () => Promise<unknown>,
  ): Promise<ComponentExecutionGateResult>;
}

export interface ComponentDispatchInput {
  readonly instanceId: string;
  readonly generation: string;
  readonly expectedRevision: string | null;
  readonly payload: JsonValue;
}

export interface ComponentTaskRequest {
  readonly taskId: string;
  readonly kind: "timer";
  readonly delayMicros: number;
  readonly instanceId: string;
  readonly generation: string;
  readonly expectedRevision: string;
}

export interface ComponentTaskSettlementInput {
  readonly taskId: string;
  readonly instanceId: string;
  readonly generation: string;
  readonly expectedRevision: string;
}

export interface ComponentDiagnostic {
  readonly level: "error" | "info" | "warning";
  readonly code: string;
  readonly message: string;
}

export interface ComponentFailurePlaceholder {
  readonly kind: "component-failure-placeholder";
  readonly owner: "host";
  readonly instanceId: string;
  readonly generation: string;
  readonly code: ComponentHostErrorCode;
  readonly message: "component unavailable";
  readonly restart: "available" | "breaker-open" | "close-pending";
}

export type ComponentPresentation =
  | Readonly<{ readonly kind: "empty" }>
  | Readonly<{ readonly kind: "scene"; readonly revision: string; readonly scene: JsonValue }>
  | ComponentFailurePlaceholder;

export type ComponentSupervisorPhase = "stopped" | "running" | "failed" | "breaker-open" | "closed";

export interface ComponentSupervisorSnapshot {
  readonly phase: ComponentSupervisorPhase;
  readonly instanceId: string;
  readonly generation: string;
  readonly committedRevision: string | null;
  readonly pendingTasks: number;
  readonly terminalTasks: readonly ComponentTaskReceipt[];
  readonly restartAttempts: number;
  readonly cleanupFailed: boolean;
  readonly grantedCapabilities: readonly string[];
  readonly presentation: ComponentPresentation;
}

export interface ComponentStartReceipt {
  readonly generation: string;
  readonly grantedCapabilities: readonly string[];
  readonly imports: readonly string[];
}

export interface ComponentTurnReceipt {
  readonly generation: string;
  readonly revision: string;
  readonly sceneNodes: number;
  readonly sceneDepth: number;
  readonly diagnostics: readonly ComponentDiagnostic[];
  readonly tasks: readonly ComponentTaskRequest[];
}

export interface ComponentTaskReceipt {
  readonly taskId: string;
  readonly outcome: "cancelled" | "completed";
}

export interface ComponentRestartReceipt {
  readonly generation: string;
  readonly restartAttempts: number;
}

export interface ComponentCloseReceipt {
  readonly alreadyClosed: boolean;
  readonly cleanupFailed: boolean;
}

export interface ComponentHostAdmission {
  readonly manifest: ComponentManifest;
  readonly policy: ComponentHostPolicy;
  readonly grant: ComponentGrant;
}

export function componentSuccess<Value>(value: Value): ComponentHostResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function componentFailure(
  code: ComponentHostErrorCode,
  errorClass: ComponentHostErrorClass,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  context: Readonly<{ readonly instanceId?: string; readonly generation?: string }> = {},
  retryability: ComponentHostError["retryability"] = "after-correction",
  terminalOutcome: ComponentHostError["terminalOutcome"] = "rejected",
): ComponentHostResult<never> {
  return Object.freeze({
    ok: false as const,
    error: Object.freeze({
      code,
      class: errorClass,
      operation,
      instanceId: context.instanceId ?? null,
      generation: context.generation ?? null,
      expected: Object.freeze(expected.map(sanitizeErrorText)),
      received: Object.freeze(received.map(sanitizeErrorText)),
      remedy: sanitizeErrorText(remedy),
      retryability,
      terminalOutcome,
      redacted: true as const,
    }),
  });
}

function sanitizeErrorText(value: string): string {
  if (SENSITIVE_ERROR_PATTERN.test(value)) return "<redacted>";
  if (value.length > MAX_ERROR_TEXT) return `<text:length=${value.length}>`;
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    output +=
      codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f) ? "\uFFFD" : value.charAt(index);
  }
  return output;
}
