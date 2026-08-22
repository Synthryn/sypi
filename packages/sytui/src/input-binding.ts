import { SytuiAppError } from "./errors.ts";
import type {
  SytuiCommandInvocation,
  SytuiInputKeyEvent,
  SytuiInputPasteEvent,
  SytuiInputResizeEvent,
  SytuiInputTextEvent,
  UIActionContext,
  UIActionHandler,
} from "./public-types.ts";

const MAX_SCENE_NODE_ID = 18_446_744_073_709_551_615n;

/** A command handler keyed by the semantic command ID authored in TSX. */
export type SytuiActionHandlers = Readonly<Record<string, UIActionHandler>>;

/** Policy for commands that do not have an entry in the public action map. */
export type SytuiActionPolicy = "strict" | "allow-unmanaged";

/** The bounded controller input subset used by the facade's text bridge. */
type SytuiControllerInput =
  | Readonly<{
      readonly kind: "keyboard";
      readonly key: string;
      readonly modifiers?: readonly ControllerInputModifier[];
    }>
  | Readonly<{
      readonly kind: "command";
      readonly commandId: string;
      readonly index?: number;
      readonly amount?: number;
      readonly text?: string;
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly gesture: "activate" | "context" | "drag" | "scroll";
      readonly index?: number;
      readonly delta?: number;
    }>;

interface SytuiControllerError {
  readonly code: string;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted?: true;
}

type SytuiControllerDispatchResult =
  | Readonly<{ readonly ok: true; readonly value: unknown }>
  | Readonly<{ readonly ok: false; readonly error: SytuiControllerError }>;

/** Structural controller contract that keeps the concrete controller package private. */
export interface SytuiTextInputController {
  readonly snapshot: Readonly<{ readonly focused: boolean }>;
  dispatch(input: SytuiControllerInput): SytuiControllerDispatchResult;
}

type SytuiInputBindingsSource = readonly SytuiInputBinding[] | (() => readonly SytuiInputBinding[]);

interface SytuiInputAccessibilityNode {
  readonly id: string;
  readonly role: string;
}

interface SytuiInputCommandTarget {
  readonly commandId: string;
  readonly semanticCommandId: string;
  readonly actionId: bigint;
  readonly nodeId: bigint;
}

interface SytuiInputInteractionArtifactSnapshot {
  readonly accessibility: Readonly<{
    readonly nodes: readonly SytuiInputAccessibilityNode[];
  }>;
  readonly commandTargets?: readonly SytuiInputCommandTarget[];
}

/** Callback contracts accepted by the internal host adapter. */
interface SytuiInputInteractionOptions {
  readonly onCommand?: (invocation: SytuiCommandInvocation) => undefined;
  readonly onCommandAsync?: (invocation: SytuiCommandInvocation) => undefined | Promise<void>;
  readonly onKey?: (event: SytuiInputKeyEvent) => boolean | void;
  readonly onKeyAsync?: (event: SytuiInputKeyEvent) => boolean | void | Promise<boolean | void>;
  readonly onPaste?: (event: SytuiInputPasteEvent) => boolean | void;
  readonly onPasteAsync?: (event: SytuiInputPasteEvent) => boolean | void | Promise<boolean | void>;
  readonly onResize?: (event: SytuiInputResizeEvent) => void;
  readonly onText?: (event: SytuiInputTextEvent) => boolean | void;
  readonly onTextAsync?: (event: SytuiInputTextEvent) => boolean | void | Promise<boolean | void>;
}

/**
 * Connects one public text controller to the focused `<Input>` surface.
 *
 * The controller remains application-owned. The facade forwards terminal
 * events through its typed dispatch contract without serializing controller
 * state into a scene.
 */
export interface SytuiInputBinding {
  /** Numeric scene node ID shared with the bound `<Input id={...}>`. */
  readonly nodeId: bigint;
  readonly controller: SytuiTextInputController;
  /** Set when the bound `<Input>` or `<Editor>` accepts newline insertion. */
  readonly multiline?: boolean;
}

export function createActionInteractionOptions(
  existing: SytuiInputInteractionOptions | undefined,
  actions: SytuiActionHandlers | undefined,
  actionPolicy: SytuiActionPolicy | undefined,
  inputBindings: SytuiInputBindingsSource,
  getArtifacts: () => SytuiInputInteractionArtifactSnapshot | null,
  getFocusedNodeId: () => bigint | null,
): Partial<SytuiInputInteractionOptions> | undefined {
  const resolvedActionPolicy = actionPolicy ?? "strict";
  const getInputBindings =
    typeof inputBindings === "function"
      ? inputBindings
      : (): readonly SytuiInputBinding[] => inputBindings;
  const hasInputBindings = typeof inputBindings === "function" || inputBindings.length > 0;
  if (actions === undefined && !hasInputBindings && resolvedActionPolicy === "allow-unmanaged") {
    return existing;
  }
  const options: MutablePartial<SytuiInputInteractionOptions> = {
    ...existing,
  };
  if (actions !== undefined || hasInputBindings || resolvedActionPolicy !== "allow-unmanaged") {
    options.onCommandAsync = async (invocation) => {
      const artifacts = getArtifacts();
      const context = actionContext(invocation, artifacts);
      const bindings = getInputBindings();
      const handler =
        actions === undefined
          ? undefined
          : (actions[context.commandId] ?? actions[invocation.commandId]);
      const binding =
        context.commandId === "input.focus"
          ? inputBindingForNode(bindings, context.nodeId)
          : undefined;
      const canFocusBinding = binding !== undefined && isTextInputTarget(artifacts, context.nodeId);
      if (existing?.onCommandAsync !== undefined) {
        await existing.onCommandAsync(invocation);
      } else {
        existing?.onCommand?.(invocation);
      }
      if (typeof handler === "function") {
        await handler(context);
      } else if (bindings.length > 0 && canFocusBinding) {
        if (binding === undefined) return;
        dispatchInputController(binding.controller, {
          kind: "command",
          commandId: "input.focus",
        });
      } else if (resolvedActionPolicy === "strict") {
        throw missingActionHandler(context);
      }
    };
  }
  if (hasInputBindings) {
    addInputBindingInteractionOptions(
      options,
      existing,
      getInputBindings,
      getArtifacts,
      getFocusedNodeId,
    );
  }
  return options;
}

function addInputBindingInteractionOptions(
  options: MutablePartial<SytuiInputInteractionOptions>,
  existing: SytuiInputInteractionOptions | undefined,
  getInputBindings: () => readonly SytuiInputBinding[],
  getArtifacts: () => SytuiInputInteractionArtifactSnapshot | null,
  getFocusedNodeId: () => bigint | null,
): void {
  const keyBindings = new WeakMap<SytuiInputKeyEvent, SytuiInputBinding>();
  options.onKey = (event) => {
    const binding = focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId());
    if (binding !== undefined) keyBindings.set(event, binding);
    const existingResult = existing?.onKey?.(event);
    if (existingResult === true) return true;
    const controllerInput =
      binding === undefined
        ? undefined
        : keyboardControllerInput(event, binding.multiline === true);
    return binding !== undefined && controllerInput !== undefined
      ? dispatchInputController(binding.controller, controllerInput)
      : false;
  };
  options.onText = (event) => {
    const binding =
      (event.sourceKeyEvent === undefined ? undefined : keyBindings.get(event.sourceKeyEvent)) ??
      focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId());
    const existingResult = existing?.onText?.(event);
    return (
      existingResult === true ||
      (binding !== undefined &&
        dispatchInputController(binding.controller, {
          kind: "command",
          commandId: "input.insert",
          text: event.text,
        }))
    );
  };
  options.onPaste = (event) => {
    const binding = focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId());
    const existingResult = existing?.onPaste?.(event);
    return (
      existingResult === true ||
      (binding !== undefined &&
        dispatchInputController(binding.controller, {
          kind: "command",
          commandId: "input.insert",
          text: event.text,
        }))
    );
  };
  if (existing?.onTextAsync !== undefined) {
    options.onTextAsync = async (event) => {
      const binding =
        (event.sourceKeyEvent === undefined ? undefined : keyBindings.get(event.sourceKeyEvent)) ??
        focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId());
      const existingResult = await existing.onTextAsync?.(event);
      return (
        existingResult === true ||
        (binding !== undefined &&
          dispatchInputController(binding.controller, {
            kind: "command",
            commandId: "input.insert",
            text: event.text,
          }))
      );
    };
  }
  if (existing?.onPasteAsync !== undefined) {
    options.onPasteAsync = async (event) => {
      const binding = focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId());
      const existingResult = await existing.onPasteAsync?.(event);
      return (
        existingResult === true ||
        (binding !== undefined &&
          dispatchInputController(binding.controller, {
            kind: "command",
            commandId: "input.insert",
            text: event.text,
          }))
      );
    };
  }
  if (existing?.onKeyAsync !== undefined || existing?.onTextAsync !== undefined) {
    options.onKeyAsync = async (event) => {
      const binding = focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId());
      if (binding !== undefined) keyBindings.set(event, binding);
      const existingResult =
        existing.onKeyAsync === undefined
          ? existing.onKey?.(event)
          : await existing.onKeyAsync(event);
      if (existingResult === true) return true;
      const controllerInput =
        binding === undefined
          ? undefined
          : keyboardControllerInput(event, binding.multiline === true);
      return binding !== undefined && controllerInput !== undefined
        ? dispatchInputController(binding.controller, controllerInput)
        : false;
    };
  }
}

function keyboardControllerInput(
  event: SytuiInputKeyEvent,
  multiline: boolean,
): SytuiControllerInput | undefined {
  if (event.eventType === "release") return undefined;
  const modifiers = event.modifiers.map((modifier) =>
    modifier === "ctrl" ? ("control" as const) : modifier,
  );
  if (event.text !== undefined && event.text.length > 0) return undefined;
  const key = controllerKey(
    modifiers.includes("control")
      ? (event.baseLayoutKey ?? event.shiftedKey ?? event.key)
      : (event.shiftedKey ?? event.key),
  );
  if (key === "Enter" && multiline && onlyShift(modifiers)) {
    return { kind: "command", commandId: "input.insert", text: "\n" };
  }
  if (!supportedControllerKey(key, modifiers)) return undefined;
  return {
    kind: "keyboard",
    key,
    modifiers,
  };
}

function supportedControllerKey(
  key: string,
  modifiers: readonly ControllerInputModifier[],
): boolean {
  if (modifiers.some((modifier) => modifier !== "control" && modifier !== "shift")) {
    return false;
  }
  if (modifiers.includes("control")) {
    return CONTROL_EDIT_KEYS.has(key.toLowerCase());
  }
  if (CONTROLLER_EDIT_KEYS.has(key)) return onlyShift(modifiers);
  return key.length === 1 && onlyShift(modifiers);
}

function onlyShift(modifiers: readonly ControllerInputModifier[]): boolean {
  return modifiers.length === 0 || (modifiers.length === 1 && modifiers[0] === "shift");
}

function controllerKey(key: string): string {
  return CONTROLLER_KEY_ALIASES[key] ?? key;
}

const CONTROLLER_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Backspace: "Backspace",
  Delete: "Delete",
  End: "End",
  Home: "Home",
  Enter: "Enter",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  backspace: "Backspace",
  delete: "Delete",
  end: "End",
  enter: "Enter",
  home: "Home",
  left: "ArrowLeft",
  right: "ArrowRight",
});

const CONTROLLER_EDIT_KEYS: ReadonlySet<string> = new Set<string>([
  "ArrowLeft",
  "ArrowRight",
  "Backspace",
  "Delete",
  "End",
  "Home",
]);

const CONTROL_EDIT_KEYS: ReadonlySet<string> = new Set<string>(["a", "b", "d", "e", "f", "h"]);

type ControllerInputModifier = "alt" | "control" | "meta" | "shift";

function dispatchInputController(
  controller: SytuiTextInputController,
  input: SytuiControllerInput,
): boolean {
  const result = controller.dispatch(input);
  if (!result.ok) {
    if (
      input.kind === "command" &&
      input.commandId === "input.insert" &&
      result.error.code === "controller-invalid-input" &&
      result.error.operation === "input.insert" &&
      result.error.expected.includes("text within maxLength")
    ) {
      return true;
    }
    const received = `${result.error.code}: ${result.error.received.join(", ")}`;
    throw inputFailure("a bounded text input controller dispatch", received, result.error.remedy);
  }
  return true;
}

function isTextInputTarget(
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
  nodeId: string,
): boolean {
  if (artifacts === null) return false;
  return artifacts.accessibility.nodes.find((node) => node.id === nodeId)?.role === "textbox";
}

export function normalizeInputBindings(
  inputBinding: SytuiInputBinding | undefined,
  inputBindings: readonly SytuiInputBinding[] | undefined,
): readonly SytuiInputBinding[] {
  const combined = [
    ...(inputBinding === undefined ? [] : [inputBinding]),
    ...(inputBindings ?? []),
  ];
  const seen = new Set<string>();
  for (const binding of combined) {
    if (
      typeof binding.nodeId !== "bigint" ||
      binding.nodeId < 0n ||
      binding.nodeId > MAX_SCENE_NODE_ID
    ) {
      throw inputFailure(
        "public input binding node IDs within the scene range",
        String(binding.nodeId),
        "use a non-negative bigint no greater than 18446744073709551615",
      );
    }
    const nodeId = binding.nodeId.toString(10);
    if (seen.has(nodeId)) {
      throw inputFailure(
        "unique public input binding node IDs",
        nodeId,
        "assign each bound controller to one distinct numeric Input node ID",
      );
    }
    seen.add(nodeId);
  }
  const controllers = new Set<SytuiTextInputController>();
  for (const binding of combined) {
    if (controllers.has(binding.controller)) {
      throw inputFailure(
        "one public input binding per text controller",
        binding.nodeId.toString(10),
        "bind each text controller to exactly one Input node ID",
      );
    }
    controllers.add(binding.controller);
  }
  return Object.freeze(combined);
}

export function validateInputBindings(
  bindings: readonly SytuiInputBinding[],
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
): void {
  if (bindings.length === 0) return;
  if (artifacts === null) {
    throw inputFailure(
      "a complete public input artifact snapshot",
      "missing interaction artifacts",
      "render a complete Input scene before installing controller bindings",
    );
  }
  for (const binding of bindings) {
    const node = artifacts.accessibility.nodes.find(
      (candidate) => candidate.id === binding.nodeId.toString(10),
    );
    if (node !== undefined && node.role !== "textbox") {
      throw inputFailure(
        "a bound numeric scene node with textbox semantics",
        binding.nodeId.toString(10),
        "set the same numeric ID on a public Input element and render it as a textbox",
      );
    }
  }
}

function inputBindingForNode(
  bindings: readonly SytuiInputBinding[],
  nodeId: string,
): SytuiInputBinding | undefined {
  return bindings.find((binding) => binding.nodeId.toString(10) === nodeId);
}

function focusedInputBinding(
  bindings: readonly SytuiInputBinding[],
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
  focusedNodeId: bigint | null,
): SytuiInputBinding | undefined {
  if (focusedNodeId === null) return undefined;
  const binding = inputBindingForNode(bindings, focusedNodeId.toString(10));
  if (binding === undefined || !isTextInputTarget(artifacts, focusedNodeId.toString(10))) {
    return undefined;
  }
  return binding;
}

export function synchronizeBoundInputFocus(
  bindings: readonly SytuiInputBinding[],
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
  focusedNodeId: bigint | null,
): void {
  const focused = focusedInputBinding(bindings, artifacts, focusedNodeId);
  for (const binding of bindings) {
    const shouldFocus = focused === binding;
    const isFocused = binding.controller.snapshot.focused;
    if (shouldFocus === isFocused) continue;
    const result = binding.controller.dispatch({
      kind: "command",
      commandId: shouldFocus ? "input.focus" : "input.blur",
    });
    if (!result.ok) {
      const received = `${result.error.code}: ${result.error.received.join(", ")}`;
      throw inputFailure(
        shouldFocus
          ? "an active text input controller focus"
          : "an active text input controller blur",
        received,
        result.error.remedy,
      );
    }
  }
}

type MutablePartial<Value> = { -readonly [Key in keyof Value]?: Value[Key] };

function actionContext(
  invocation: SytuiCommandInvocation,
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
): UIActionContext {
  const target = artifacts?.commandTargets?.find(
    (candidate) => candidate.commandId === invocation.commandId,
  );
  const context: UIActionContext = {
    actionId: invocation.actionId ?? target?.actionId.toString(10) ?? "0",
    commandId: target?.semanticCommandId ?? invocation.commandId,
    inputRoute: invocation.inputRoute,
    nodeId: invocation.targetId?.toString(10) ?? target?.nodeId.toString(10) ?? "0",
    ...(invocation.key === undefined ? {} : { key: invocation.key }),
    ...(invocation.modifiers === undefined
      ? {}
      : { modifiers: Object.freeze([...invocation.modifiers]) }),
    ...(invocation.sequence === undefined
      ? {}
      : { sequence: copyKeySequence(invocation.sequence) }),
    ...(invocation.gesture === undefined ? {} : { gesture: invocation.gesture }),
    ...(invocation.button === undefined ? {} : { button: invocation.button }),
  };
  return Object.freeze(context);
}

function copyKeySequence(
  sequence: NonNullable<SytuiCommandInvocation["sequence"]>,
): NonNullable<UIActionContext["sequence"]> {
  return Object.freeze(
    sequence.map((stroke) =>
      Object.freeze({
        key: stroke.key,
        ...(stroke.modifiers === undefined
          ? {}
          : { modifiers: Object.freeze([...stroke.modifiers]) }),
      }),
    ),
  );
}

function missingActionHandler(context: UIActionContext): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_ACTION_HANDLER_MISSING",
    message: `no action handler is registered for ${context.commandId}`,
    remedy: 'register the command in actions or set actionPolicy to "allow-unmanaged"',
    cause: context.commandId,
  });
}

function inputFailure(expected: string, received: string, remedy: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_INPUT_FAILURE",
    message: received,
    remedy,
    cause: `expected ${expected}; received ${received}`,
  });
}
