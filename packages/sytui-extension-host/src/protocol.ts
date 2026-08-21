import type { JsonObject, JsonValue } from "@sytui/spec";

import {
  componentFailure,
  componentSuccess,
  type ComponentDiagnostic,
  type ComponentDispatchInput,
  type ComponentHostResult,
  type ComponentTaskRequest,
  type ComponentTaskSettlementInput,
} from "./contracts.ts";
import { canonicalByteLength, normalizeComponentJson } from "./policy.ts";

export interface RunnerUsage {
  readonly memoryBytes: number;
  readonly executionMicros: number;
  readonly hostCallMicros: number;
  readonly events: number;
}

export type ParsedStartResult =
  | Readonly<{
      readonly kind: "ready";
      readonly memoryBytes: number;
      readonly imports: readonly string[];
    }>
  | Readonly<{ readonly kind: "trap"; readonly trapCode: string }>;

export type ParsedTurnResult =
  | Readonly<{
      readonly kind: "completed";
      readonly instanceId: string;
      readonly generation: string;
      readonly scene: JsonValue;
      readonly tasks: readonly ComponentTaskRequest[];
      readonly diagnostics: readonly ComponentDiagnostic[];
      readonly usage: RunnerUsage;
      readonly outputBytes: number;
    }>
  | Readonly<{ readonly kind: "trap"; readonly trapCode: string }>;

const MAX_TIMER_DELAY_MICROS = 60_000_000;
const MAX_DIAGNOSTIC_MESSAGE = 256;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const TEXT_ENCODER = new TextEncoder();

export function parseDispatchInput(value: unknown): ComponentHostResult<ComponentDispatchInput> {
  const normalized = normalizeComponentJson(value, "component.turn");
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (
    object === null ||
    !hasExactKeys(object, ["expectedRevision", "generation", "instanceId", "payload"])
  ) {
    return invalidProtocol("component.turn", "a closed dispatch input", "malformed dispatch");
  }
  const instanceId = readIdentifier(object, "instanceId");
  const generation = readUint64String(object, "generation");
  const expectedRevision = readNullableUint64String(object, "expectedRevision");
  const payload = object["payload"];
  if (
    instanceId === null ||
    generation === null ||
    expectedRevision === undefined ||
    payload === undefined
  ) {
    return invalidProtocol(
      "component.turn",
      "valid identity, revision, and payload",
      "invalid dispatch",
    );
  }
  return componentSuccess(Object.freeze({ instanceId, generation, expectedRevision, payload }));
}

export function parseTaskSettlement(
  value: unknown,
): ComponentHostResult<ComponentTaskSettlementInput> {
  const normalized = normalizeComponentJson(value, "component.task");
  if (!normalized.ok) return normalized;
  const object = asObject(normalized.value);
  if (
    object === null ||
    !hasExactKeys(object, ["expectedRevision", "generation", "instanceId", "taskId"])
  ) {
    return invalidProtocol("component.task", "a closed task settlement", "malformed settlement");
  }
  const taskId = readIdentifier(object, "taskId");
  const instanceId = readIdentifier(object, "instanceId");
  const generation = readUint64String(object, "generation");
  const expectedRevision = readUint64String(object, "expectedRevision");
  if (taskId === null || instanceId === null || generation === null || expectedRevision === null) {
    return invalidProtocol("component.task", "valid current task identity", "invalid settlement");
  }
  return componentSuccess(Object.freeze({ taskId, instanceId, generation, expectedRevision }));
}

export function parseStartResult(
  value: unknown,
  outputLimit: number,
): ComponentHostResult<ParsedStartResult> {
  const normalized = normalizeComponentJson(value, "component.start");
  if (!normalized.ok) return normalized;
  const outputBytes = boundedCanonicalByteLength(normalized.value, outputLimit);
  if (outputBytes === null) return outputLimitFailure("component.start", outputLimit);
  const object = asObject(normalized.value);
  if (object === null) return invalidProtocol("component.start", "a runner result", "non-object");
  if (object["kind"] === "ready" && hasExactKeys(object, ["imports", "kind", "memoryBytes"])) {
    const memoryBytes = readSafeInteger(object, "memoryBytes");
    const imports = parseRunnerImports(object["imports"]);
    if (memoryBytes !== null && imports !== null)
      return componentSuccess(Object.freeze({ kind: "ready", memoryBytes, imports }));
  }
  if (object["kind"] === "trap" && hasExactKeys(object, ["kind", "trapCode"])) {
    const trapCode = readIdentifier(object, "trapCode");
    if (trapCode !== null) return componentSuccess(Object.freeze({ kind: "trap", trapCode }));
  }
  return invalidProtocol("component.start", "ready or trap runner result", "invalid runner result");
}

export function parseTurnResult(
  value: unknown,
  outputLimit: number,
): ComponentHostResult<ParsedTurnResult> {
  const normalized = normalizeComponentJson(value, "component.turn.output");
  if (!normalized.ok) return normalized;
  const outputBytes = boundedCanonicalByteLength(normalized.value, outputLimit);
  if (outputBytes === null) return outputLimitFailure("component.turn.output", outputLimit);
  const object = asObject(normalized.value);
  if (object === null)
    return invalidProtocol("component.turn.output", "a runner result", "non-object");
  if (object["kind"] === "trap" && hasExactKeys(object, ["kind", "trapCode"])) {
    const trapCode = readIdentifier(object, "trapCode");
    if (trapCode !== null) return componentSuccess(Object.freeze({ kind: "trap", trapCode }));
  }
  if (
    object["kind"] !== "completed" ||
    !hasExactKeys(object, [
      "diagnostics",
      "generation",
      "instanceId",
      "kind",
      "scene",
      "tasks",
      "usage",
    ])
  ) {
    return invalidProtocol(
      "component.turn.output",
      "a complete turn result",
      "invalid runner result",
    );
  }
  const instanceId = readIdentifier(object, "instanceId");
  const generation = readUint64String(object, "generation");
  const tasks = parseTasks(object["tasks"]);
  const diagnostics = parseDiagnostics(object["diagnostics"]);
  const usage = parseUsage(object["usage"]);
  const scene = object["scene"];
  if (
    instanceId === null ||
    generation === null ||
    tasks === null ||
    diagnostics === null ||
    usage === null ||
    scene === undefined
  ) {
    return invalidProtocol(
      "component.turn.output",
      "bounded value-only turn fields",
      "invalid turn fields",
    );
  }
  return componentSuccess(
    Object.freeze({
      kind: "completed",
      instanceId,
      generation,
      scene,
      tasks,
      diagnostics,
      usage,
      outputBytes,
    }),
  );
}

function parseTasks(value: JsonValue | undefined): readonly ComponentTaskRequest[] | null {
  if (!isJsonArray(value)) return null;
  const tasks: ComponentTaskRequest[] = [];
  for (const entry of value) {
    const object = asObject(entry);
    if (
      object === null ||
      !hasExactKeys(object, [
        "delayMicros",
        "expectedRevision",
        "generation",
        "instanceId",
        "kind",
        "taskId",
      ])
    ) {
      return null;
    }
    const taskId = readIdentifier(object, "taskId");
    const instanceId = readIdentifier(object, "instanceId");
    const generation = readUint64String(object, "generation");
    const expectedRevision = readUint64String(object, "expectedRevision");
    const delayMicros = readSafeInteger(object, "delayMicros");
    if (
      taskId === null ||
      object["kind"] !== "timer" ||
      instanceId === null ||
      generation === null ||
      expectedRevision === null ||
      delayMicros === null ||
      delayMicros > MAX_TIMER_DELAY_MICROS
    ) {
      return null;
    }
    tasks.push(
      Object.freeze({
        taskId,
        kind: "timer",
        delayMicros,
        instanceId,
        generation,
        expectedRevision,
      }),
    );
  }
  return Object.freeze(tasks);
}

function parseRunnerImports(value: JsonValue | undefined): readonly string[] | null {
  if (!isJsonArray(value) || value.length > 32) return null;
  const imports: string[] = [];
  for (const entry of value) {
    if (
      typeof entry !== "string" ||
      !/^[a-z][a-z0-9.-]{0,63}:[A-Za-z0-9./_-]{1,128}$/u.test(entry) ||
      imports.includes(entry)
    ) {
      return null;
    }
    imports.push(entry);
  }
  return Object.freeze(imports);
}

function outputLimitFailure(operation: string, outputLimit: number): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_RESOURCE_LIMIT",
    "resource-limit",
    operation,
    [`outputBytes no greater than ${outputLimit}`],
    [`outputBytes greater than ${outputLimit}`],
    "reduce the complete value-only Component output",
    {},
    "bounded",
    "failed",
  );
}

function boundedCanonicalByteLength(value: JsonValue, outputLimit: number): number | null {
  if (!Number.isSafeInteger(outputLimit) || outputLimit < 0) return null;
  let bytes = 0;

  const append = (count: number): boolean => {
    if (count > outputLimit - bytes) return false;
    bytes += count;
    return true;
  };

  const measure = (current: JsonValue): boolean => {
    if (current === null || typeof current === "boolean" || typeof current === "number") {
      return append(encodedByteLength(JSON.stringify(current)));
    }
    if (typeof current === "string") return append(encodedByteLength(JSON.stringify(current)));
    if (isJsonArray(current)) {
      if (!append(1)) return false;
      for (let index = 0; index < current.length; index += 1) {
        if (index > 0 && !append(1)) return false;
        const child = current[index];
        if (child === undefined || !measure(child)) return false;
      }
      return append(1);
    }
    const object = asObject(current);
    if (object === null || !append(1)) return false;
    const keys = Object.keys(object).toSorted(compareUtf16);
    for (let index = 0; index < keys.length; index += 1) {
      if (index > 0 && !append(1)) return false;
      const key = keys[index];
      if (key === undefined || !append(encodedByteLength(JSON.stringify(key))) || !append(1)) {
        return false;
      }
      const child = object[key];
      if (child === undefined || !measure(child)) return false;
    }
    return append(1);
  };

  return measure(value) ? bytes : null;
}

function encodedByteLength(value: string | undefined): number {
  if (value === undefined) return Number.MAX_SAFE_INTEGER;
  return TEXT_ENCODER.encode(value).byteLength;
}

function compareUtf16(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function parseDiagnostics(value: JsonValue | undefined): readonly ComponentDiagnostic[] | null {
  if (!isJsonArray(value)) return null;
  const diagnostics: ComponentDiagnostic[] = [];
  for (const entry of value) {
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["code", "level", "message"])) return null;
    const code = readIdentifier(object, "code");
    const message = readString(object, "message");
    if (
      code === null ||
      (object["level"] !== "error" &&
        object["level"] !== "info" &&
        object["level"] !== "warning") ||
      message === null ||
      message.length > MAX_DIAGNOSTIC_MESSAGE ||
      !isSafeText(message)
    ) {
      return null;
    }
    diagnostics.push(Object.freeze({ level: object["level"], code, message }));
  }
  return Object.freeze(diagnostics);
}

function parseUsage(value: JsonValue | undefined): RunnerUsage | null {
  const object = asObject(value);
  if (
    object === null ||
    !hasExactKeys(object, ["events", "executionMicros", "hostCallMicros", "memoryBytes"])
  ) {
    return null;
  }
  const memoryBytes = readSafeInteger(object, "memoryBytes");
  const executionMicros = readSafeInteger(object, "executionMicros");
  const hostCallMicros = readSafeInteger(object, "hostCallMicros");
  const events = readSafeInteger(object, "events");
  return memoryBytes === null ||
    executionMicros === null ||
    hostCallMicros === null ||
    events === null
    ? null
    : Object.freeze({ memoryBytes, executionMicros, hostCallMicros, events });
}

export function dispatchByteLength(input: ComponentDispatchInput): number {
  return canonicalByteLength(
    Object.freeze({
      instanceId: input.instanceId,
      generation: input.generation,
      expectedRevision: input.expectedRevision,
      payload: input.payload,
    }),
  );
}

export function sceneRevision(scene: JsonValue): string | null {
  const object = asObject(scene);
  return object === null ? null : readUint64String(object, "revision");
}

export function measureScene(
  scene: JsonValue,
): Readonly<{ readonly nodes: number; readonly depth: number }> {
  const object = asObject(scene);
  const nodeValue = object?.["nodes"];
  const rootValue = object?.["roots"];
  const nodes = isJsonArray(nodeValue) ? nodeValue : [];
  const roots = isJsonArray(rootValue) ? rootValue : [];
  const childrenById = new Map<string, readonly string[]>();
  for (const entry of nodes) {
    const node = asObject(entry);
    const id = node === null ? null : readString(node, "id");
    const childValue = node?.["children"];
    const children = isJsonArray(childValue)
      ? childValue.filter((child): child is string => typeof child === "string")
      : [];
    if (id !== null) childrenById.set(id, children);
  }
  const rootIds = roots.flatMap((entry) => {
    const root = asObject(entry);
    const nodeId = root === null ? null : readString(root, "nodeId");
    return nodeId === null ? [] : [nodeId];
  });
  const measuredDepths = new Map<string, number>();
  const depth = rootIds.reduce(
    (maximum, rootId) => Math.max(maximum, sceneDepth(rootId, childrenById, measuredDepths)),
    0,
  );
  return Object.freeze({ nodes: nodes.length, depth });
}

function sceneDepth(
  rootId: string,
  childrenById: ReadonlyMap<string, readonly string[]>,
  measuredDepths: Map<string, number>,
): number {
  const known = measuredDepths.get(rootId);
  if (known !== undefined) return known;
  const active = new Set<string>();
  active.add(rootId);
  const stack: Array<{
    readonly id: string;
    readonly children: readonly string[];
    nextChild: number;
    depth: number;
  }> = [{ id: rootId, children: childrenById.get(rootId) ?? [], nextChild: 0, depth: 1 }];
  while (stack.length > 0) {
    const frame = stack.at(-1);
    if (frame === undefined) break;
    const child = frame.children[frame.nextChild];
    if (child === undefined) {
      measuredDepths.set(frame.id, frame.depth);
      active.delete(frame.id);
      stack.pop();
      const parent = stack.at(-1);
      if (parent !== undefined) parent.depth = Math.max(parent.depth, frame.depth + 1);
      continue;
    }
    frame.nextChild += 1;
    if (active.has(child)) return Number.MAX_SAFE_INTEGER;
    const childDepth = measuredDepths.get(child);
    if (childDepth !== undefined) {
      frame.depth = Math.max(frame.depth, childDepth + 1);
      continue;
    }
    active.add(child);
    stack.push({ id: child, children: childrenById.get(child) ?? [], nextChild: 0, depth: 1 });
  }
  return measuredDepths.get(rootId) ?? 0;
}

function invalidProtocol(
  operation: string,
  expected: string,
  received: string,
): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_PROTOCOL_VIOLATION",
    "protocol-violation",
    operation,
    [expected],
    [received],
    "repair the closed value-only Component protocol message",
    {},
    "never",
    "failed",
  );
}

function readSafeInteger(object: JsonObject, key: string): number | null {
  const value = object[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readIdentifier(object: JsonObject, key: string): string | null {
  const value = readString(object, key);
  return value !== null && /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/u.test(value) ? value : null;
}

function readString(object: JsonObject, key: string): string | null {
  const value = object[key];
  return typeof value === "string" ? value : null;
}

function readUint64String(object: JsonObject, key: string): string | null {
  const value = readString(object, key);
  if (value === null || !/^(?:0|[1-9][0-9]{0,19})$/u.test(value)) return null;
  return BigInt(value) <= UINT64_MAX ? value : null;
}

function readNullableUint64String(object: JsonObject, key: string): string | null | undefined {
  if (object[key] === null) return null;
  return readUint64String(object, key) ?? undefined;
}

function asObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !isJsonArray(value) ? value : null;
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function hasExactKeys(object: JsonObject, expected: readonly string[]): boolean {
  const keys = Object.keys(object);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

function isSafeText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return false;
  }
  return true;
}
