import type { InputKeyEvent, InputModifier, InputMouseEvent } from "@sytui/host-node";
import type { CommandInvocation, KeyModifier, SceneRenderResult } from "@sytui/core";
import {
  EVENTS_REVISION,
  type CellFrame,
  type SemanticEvent,
  type SemanticNodeProjection,
  type SemanticSnapshot,
  type SceneSnapshot,
} from "@sytui/spec";
import type { AppSource, UIActionContext, UIActionInput, UIElement } from "@sytui/jsx";
import type { TextInputController } from "@sytui/controllers";

import type {
  ComponentTestError,
  ComponentTestErrorCode,
  ComponentTestInput,
  ComponentTestOutput,
  ComponentTestPointerInput,
  ComponentTestResult,
  ComponentTestViewport,
} from "./component-renderer-types.ts";

export function outputFor(
  rendered: Readonly<{
    readonly scene: SceneSnapshot;
    readonly result: SceneRenderResult;
    readonly cellFrame: CellFrame;
    readonly interaction: ComponentTestOutput["interaction"];
  }>,
  trace: readonly SemanticEvent[],
  focusedNodeId: bigint | null,
): ComponentTestOutput {
  const semantic = semanticFor(rendered.scene, trace, focusedNodeId);
  return Object.freeze({
    accessibility: rendered.result.accessibility,
    cellFrame: rendered.cellFrame,
    frame: rendered.cellFrame,
    interaction: rendered.interaction,
    rendered: rendered.result,
    scene: rendered.scene,
    semantic,
    semanticSnapshot: semantic,
  });
}

export function semanticFor(
  scene: SceneSnapshot,
  trace: readonly SemanticEvent[],
  focusedNodeId: bigint | null,
): SemanticSnapshot {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) for (const child of node.children) parents.set(child, node.id);
  const nodes: SemanticNodeProjection[] = [];
  for (const node of scene.nodes) {
    if (node.semantics === null) continue;
    nodes.push(
      Object.freeze({
        actionIds: Object.freeze(node.bindings.map((binding) => binding.actionId)),
        id: node.id,
        parentId: semanticParent(node.id, parents, scene),
        semantics: node.semantics,
      }),
    );
  }
  return Object.freeze({
    focusedNodeId: focusedNodeId === null ? null : focusedNodeId.toString(10),
    nodes: Object.freeze(nodes),
    revision: scene.revision,
    selectedNodeIds: Object.freeze([]),
    sessionGeneration: scene.sessionGeneration,
    spec: Object.freeze({ contractId: "events" as const, revision: EVENTS_REVISION }),
    trace: Object.freeze([...trace]),
  });
}

function semanticParent(
  nodeId: string,
  parents: ReadonlyMap<string, string>,
  scene: SceneSnapshot,
): string | null {
  const semanticIds = new Set<string>(
    scene.nodes.filter((node) => node.semantics !== null).map((node) => node.id),
  );
  let parent = parents.get(nodeId);
  while (parent !== undefined) {
    if (semanticIds.has(parent)) return parent;
    parent = parents.get(parent);
  }
  return null;
}

export function elementFromInput<State>(
  input: ComponentTestInput<State>,
  props: Readonly<Record<string, unknown>> | undefined,
): UIElement {
  if (typeof input === "function") return input(props ?? {});
  if (isAppSource(input)) throw new Error("a component root or AppSource is required");
  return input;
}

export function isAppSource<State>(input: ComponentTestInput<State>): input is AppSource<State> {
  return typeof input === "object" && input !== null && "getSnapshot" in input && "render" in input;
}

export function checkedViewport(viewport: ComponentTestViewport): ComponentTestViewport {
  if (!isViewport(viewport)) throw new Error("viewport must contain positive integer dimensions");
  return Object.freeze({ columns: viewport.columns, rows: viewport.rows });
}

export function isViewport(value: unknown): value is ComponentTestViewport {
  if (!isRecord(value)) return false;
  return (
    typeof value.columns === "number" &&
    Number.isSafeInteger(value.columns) &&
    value.columns > 0 &&
    typeof value.rows === "number" &&
    Number.isSafeInteger(value.rows) &&
    value.rows > 0
  );
}

export function pointerInput(
  input: ComponentTestPointerInput,
): ComponentTestResult<InputMouseEvent> {
  if (
    !Number.isSafeInteger(input.column) ||
    input.column < 0 ||
    !Number.isSafeInteger(input.row) ||
    input.row < 0
  ) {
    return failure(
      inputError(
        "user.pointer",
        ["non-negative integer cell coordinates"],
        [`${input.column},${input.row}`],
        "send final quantized pointer coordinates",
      ),
    );
  }
  const action = input.action ?? "release";
  const button = input.button ?? "primary";
  const delta = input.delta ?? 0;
  if (action === "wheel" && ![-1, 0, 1].includes(delta)) {
    return failure(
      inputError(
        "user.pointer",
        ["wheel delta -1, 0, or 1"],
        [String(delta)],
        "use a bounded wheel delta",
      ),
    );
  }
  return success({
    action,
    button,
    column: input.column,
    delta,
    modifiers: Object.freeze([...(input.modifiers ?? [])]),
    row: input.row,
    routeGeneration: "1",
    type: "mouse",
  });
}

export function parseKeyInput(
  input: string | Readonly<{ readonly key: string; readonly modifiers?: readonly InputModifier[] }>,
): ComponentTestResult<
  Readonly<{ readonly key: string; readonly modifiers: readonly InputModifier[] }>
> {
  if (typeof input !== "string") {
    if (input.key.length === 0)
      return failure(
        inputError("user.keyboard", ["a non-empty key"], ["empty"], "send a named key"),
      );
    return success(
      Object.freeze({ key: input.key, modifiers: Object.freeze([...(input.modifiers ?? [])]) }),
    );
  }
  const token = input.startsWith("{") && input.endsWith("}") ? input.slice(1, -1) : input;
  const parts = token.split("+");
  const key = parts.pop();
  if (key === undefined || key.length === 0)
    return failure(inputError("user.keyboard", ["a non-empty key"], [input], "send a named key"));
  if (parts.length > 3)
    return failure(
      inputError(
        "user.keyboard",
        ["at most three modifiers"],
        [input],
        "send a bounded key stroke",
      ),
    );
  const modifiers: InputModifier[] = [];
  for (const part of parts) {
    const modifier = keyModifier(part);
    if (modifier === null || modifiers.includes(modifier))
      return failure(
        inputError(
          "user.keyboard",
          ["supported unique modifiers"],
          [input],
          "use ctrl, alt, shift, or meta",
        ),
      );
    modifiers.push(modifier);
  }
  return success(Object.freeze({ key, modifiers: Object.freeze(modifiers) }));
}

function keyModifier(value: string): InputModifier | null {
  const normalized = value.toLowerCase();
  if (normalized === "ctrl" || normalized === "control") return "ctrl";
  if (normalized === "alt" || normalized === "option") return "alt";
  if (normalized === "shift") return "shift";
  if (normalized === "meta" || normalized === "command") return "meta";
  return null;
}

export function inputControllerKey(
  event: InputKeyEvent,
  multiline: boolean,
): Parameters<TextInputController["dispatch"]>[0] | null {
  if (event.eventType === "release") return null;
  const modifiers = event.modifiers.map((modifier) => (modifier === "ctrl" ? "control" : modifier));
  if (event.text !== undefined && event.text.length > 0) return null;
  const key = controllerKey(
    modifiers.includes("control")
      ? (event.baseLayoutKey ?? event.shiftedKey ?? event.key)
      : (event.shiftedKey ?? event.key),
  );
  if (key === "Enter" && multiline && onlyShift(modifiers)) {
    return { kind: "command", commandId: "input.insert", text: "\n" };
  }
  if (!supportedControllerKey(key, modifiers)) return null;
  return { kind: "keyboard", key, modifiers };
}

function supportedControllerKey(
  key: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[],
): boolean {
  if (modifiers.some((modifier) => !CONTROLLER_MODIFIERS.has(modifier))) return false;
  const lower = key.toLowerCase();
  if (key === "Enter") return false;
  if (CONTROLLER_EDIT_KEYS.has(key)) return true;
  if (CONTROL_EDIT_KEYS.has(lower) && modifiers.includes("control")) {
    return !modifiers.includes("alt") && !modifiers.includes("meta");
  }
  if (lower === "y") return modifiers.includes("control");
  if (lower === "z") return modifiers.includes("control") || modifiers.includes("meta");
  if (lower === "a" && (modifiers.includes("meta") || modifiers.includes("control"))) {
    return true;
  }
  return (
    isPrintableControllerKey(key) &&
    !modifiers.includes("control") &&
    !modifiers.includes("alt") &&
    !modifiers.includes("meta")
  );
}

function onlyShift(modifiers: readonly ("alt" | "control" | "meta" | "shift")[]): boolean {
  return modifiers.length === 0 || (modifiers.length === 1 && modifiers[0] === "shift");
}

function controllerKey(key: string): string {
  return CONTROLLER_KEY_ALIASES[key] ?? CONTROLLER_KEY_ALIASES[key.toLowerCase()] ?? key;
}

const CONTROLLER_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  Backspace: "Backspace",
  Delete: "Delete",
  End: "End",
  Home: "Home",
  Enter: "Enter",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  end: "End",
  enter: "Enter",
  home: "Home",
  kp_delete: "Delete",
  "kp-delete": "Delete",
  kp_end: "End",
  "kp-end": "End",
  kp_home: "Home",
  "kp-home": "Home",
  kp_left: "ArrowLeft",
  "kp-left": "ArrowLeft",
  kp_right: "ArrowRight",
  "kp-right": "ArrowRight",
  kp_up: "ArrowUp",
  "kp-up": "ArrowUp",
  kp_down: "ArrowDown",
  "kp-down": "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  return: "Enter",
});

const CONTROLLER_EDIT_KEYS: ReadonlySet<string> = new Set<string>([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Backspace",
  "Delete",
  "End",
  "Home",
]);

const CONTROL_EDIT_KEYS: ReadonlySet<string> = new Set<string>([
  "a",
  "b",
  "d",
  "e",
  "f",
  "h",
  "k",
  "u",
  "w",
]);

const CONTROLLER_MODIFIERS: ReadonlySet<"alt" | "control" | "meta" | "shift"> = new Set<
  "alt" | "control" | "meta" | "shift"
>(["alt", "control", "meta", "shift"]);

function isPrintableControllerKey(value: string): boolean {
  if (value.length === 0 || !isWellFormedUtf16(value)) return false;
  let hasNonAscii = false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
    if (codePoint > 0x7f) hasNonAscii = true;
  }
  return value.length === 1 || hasNonAscii;
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function actionInput(invocation: CommandInvocation): UIActionInput {
  if (invocation.inputRoute === "pointer") {
    const gesture = invocation.gesture;
    return {
      button: pointerButton(invocation.button),
      gesture:
        gesture === "context" || gesture === "drag" || gesture === "scroll" ? gesture : "activate",
      kind: "pointer",
    };
  }
  if (invocation.inputRoute === "programmatic")
    return { commandId: invocation.commandId, kind: "programmatic" };
  const sequence = invocation.sequence;
  return {
    key: invocation.key,
    kind: "keyboard",
    modifiers: invocation.modifiers,
    ...(sequence === undefined ? {} : { sequence }),
  };
}

export function actionContext(
  invocation: CommandInvocation,
  target: Readonly<{ readonly actionId: bigint; readonly nodeId: bigint }> | undefined,
  commandId: string,
): UIActionContext {
  const inputRoute = invocation.inputRoute;
  const gesture = invocation.gesture;
  return Object.freeze({
    actionId: target?.actionId.toString(10) ?? invocation.actionId ?? "0",
    commandId,
    inputRoute,
    nodeId: (target?.nodeId ?? invocation.targetId ?? 0n).toString(10),
    ...(invocation.key === undefined ? {} : { key: invocation.key }),
    ...(inputRoute === "keyboard" ? { modifiers: invocation.modifiers } : {}),
    ...(inputRoute === "pointer"
      ? { button: pointerButton(invocation.button), ...(gesture === undefined ? {} : { gesture }) }
      : {}),
  });
}

export function mouseGesture(event: InputMouseEvent): "activate" | "context" | "drag" | "scroll" {
  if (event.action === "wheel") return "scroll";
  if (event.action === "move") return "drag";
  return event.button === "secondary" ? "context" : "activate";
}

function pointerButton(value: unknown): "auxiliary" | "primary" | "secondary" | null {
  return value === "auxiliary" || value === "secondary" || value === "primary" ? value : null;
}

export function modifierToCoreModifier(value: InputModifier): KeyModifier {
  return value === "ctrl" ? "control" : value;
}

export function isNodeId(value: bigint): boolean {
  return typeof value === "bigint" && value >= 0n && value <= 18_446_744_073_709_551_615n;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function success<Value>(value: Value): ComponentTestResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: ComponentTestError): ComponentTestResult<Value> {
  return Object.freeze({ error, ok: false as const });
}

export function inputError(
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  code: ComponentTestErrorCode = "component-test-invalid-input",
): ComponentTestError {
  return errorRecord(code, operation, expected, received, remedy, null);
}

export function errorRecord(
  code: ComponentTestErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  cause: unknown,
): ComponentTestError {
  return Object.freeze({
    cause: causeMetadata(cause),
    code,
    expected: Object.freeze([...expected]),
    operation,
    received: Object.freeze([...received]),
    redacted: true as const,
    remedy,
  });
}

function causeMetadata(cause: unknown): ComponentTestError["cause"] {
  if (cause === null || cause === undefined) return null;
  if (cause instanceof Error) {
    return Object.freeze({
      kind: "error",
      message: cause.message,
      name: cause.name,
      redacted: true as const,
    });
  }
  return Object.freeze({
    kind: "unknown",
    message: null,
    name: typeof cause,
    redacted: true as const,
  });
}

export function causeCode(cause: unknown): string {
  if (cause instanceof Error) return cause.name;
  return typeof cause;
}
