import { SytuiAppError } from "./errors.ts";
import type {
  SytuiCommandInvocation,
  SytuiInputKeyEvent,
  SytuiInputFocusEvent,
  SytuiInputMouseEvent,
  SytuiInputPasteEvent,
  SytuiInputResizeEvent,
  SytuiInputSignalEvent,
  SytuiInputTextEvent,
  UIActionContext,
  UIActionHandler,
} from "./public-types.ts";
import {
  handleInputPointer,
  actionPointerForInvocation,
  pointerBindingForEvent,
  pointerEventForInvocation,
  type PointerSelectionState,
  type SytuiInputPointerMetadata,
} from "./input-pointer.ts";
import {
  actionIdMatches,
  actionLinkForTarget,
  accessibilityNodeForTarget,
  isStaleInputTarget,
  type SytuiInputCommandTarget,
  type SytuiInputInteractionArtifactSnapshot,
} from "./input-link.ts";
import { normalizePublicCommandInvocation, normalizePublicMouseEvent } from "./pointer-metadata.ts";
import {
  installInputCompositionInteractionOptions,
  textControllerInput,
} from "./input-binding-composition.ts";

const MAX_SCENE_NODE_ID = 18_446_744_073_709_551_615n;

/** A command handler keyed by the semantic command ID authored in TSX. */
export type SytuiActionHandlers = Readonly<Record<string, UIActionHandler>>;

/** Policy for commands that do not have an entry in the public action map. */
export type SytuiActionPolicy = "strict" | "allow-unmanaged";

/** The bounded controller input subset used by the facade's text bridge. */
export type SytuiControllerInput =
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
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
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

type SytuiControllerCopyResult =
  | Readonly<{ readonly ok: true; readonly value: string }>
  | Readonly<{ readonly ok: false; readonly error: SytuiControllerError }>;

/** Result of a synchronous application-owned clipboard write. */
export type SytuiInputClipboardWriter = (text: string) => boolean | undefined;

/**
 * Optional clipboard integration for a bound text input.
 *
 * A writer must return true only after the text has been accepted. Cut passes
 * that result into the controller, so a rejected or missing write never
 * deletes the selected text.
 */
export interface SytuiInputClipboard {
  readonly copy?: SytuiInputClipboardWriter;
  readonly cut?: SytuiInputClipboardWriter;
}

/** Structural controller contract that keeps the concrete controller package private. */
export interface SytuiTextInputController {
  readonly snapshot: Readonly<{
    readonly focused: boolean;
    readonly value?: string;
    readonly cursor?: number;
    readonly viewport?: Readonly<{
      readonly topLine: number;
      readonly leftColumn: number;
      readonly width: number;
      readonly height: number;
    }>;
  }>;
  dispatch(input: SytuiControllerInput): SytuiControllerDispatchResult;
  /** Optional grapheme-safe selection setter used by pointer editing. */
  readonly setSelection?: (start: number, end: number) => SytuiControllerDispatchResult;
  readonly copy?: () => SytuiControllerCopyResult;
  readonly cut?: (writer: SytuiInputClipboardWriter) => SytuiControllerDispatchResult;
}

type SytuiInputBindingsSource = readonly SytuiInputBinding[] | (() => readonly SytuiInputBinding[]);

type SytuiCommandInvocationWithPointer = SytuiCommandInvocation &
  Readonly<{ readonly pointer?: SytuiInputPointerMetadata }>;

/** Callback contracts accepted by the internal host adapter. */
export interface SytuiInputInteractionOptions {
  readonly onCommand?: (invocation: SytuiCommandInvocation) => undefined;
  readonly onCommandAsync?: (invocation: SytuiCommandInvocation) => undefined | Promise<void>;
  readonly onKey?: (event: SytuiInputKeyEvent) => boolean | void;
  readonly onKeyAsync?: (event: SytuiInputKeyEvent) => boolean | void | Promise<boolean | void>;
  readonly onMouse?: (event: SytuiInputMouseEvent) => boolean | void;
  readonly onMouseAsync?: (event: SytuiInputMouseEvent) => boolean | void | Promise<boolean | void>;
  readonly onPaste?: (event: SytuiInputPasteEvent) => boolean | void;
  readonly onPasteAsync?: (event: SytuiInputPasteEvent) => boolean | void | Promise<boolean | void>;
  readonly onResize?: (event: SytuiInputResizeEvent) => void;
  readonly onComposition?: (event: SytuiInputTextEvent) => boolean | void;
  readonly onCompositionAsync?: (
    event: SytuiInputTextEvent,
  ) => boolean | void | Promise<boolean | void>;
  readonly onFocus?: (event: SytuiInputFocusEvent) => void;
  readonly onFocusAsync?: (event: SytuiInputFocusEvent) => void | Promise<void>;
  readonly onSignal?: (event: SytuiInputSignalEvent) => void;
  readonly onSignalAsync?: (event: SytuiInputSignalEvent) => void | Promise<void>;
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
  /** Optional synchronous clipboard bridge; cut stays disabled when absent. */
  readonly clipboard?: SytuiInputClipboard;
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
  const pointerSelections = new WeakMap<SytuiTextInputController, PointerSelectionState>();
  if (actions !== undefined || hasInputBindings || resolvedActionPolicy !== "allow-unmanaged") {
    options.onCommandAsync = async (invocation) => {
      const artifacts = getArtifacts();
      const context = actionContext(invocation, artifacts);
      const target = commandTargetForInvocation(invocation, artifacts);
      const targetNode = accessibilityNodeForTarget(target, artifacts);
      const invalidLinkTarget =
        isStaleInputTarget(invocation, target, artifacts) ||
        (targetNode?.role === "link" && context.link === undefined);
      const bindings = getInputBindings();
      const handler =
        actions === undefined
          ? undefined
          : (actions[context.commandId] ?? actions[invocation.commandId]);
      const pointer = (invocation as SytuiCommandInvocationWithPointer).pointer;
      const binding =
        pointer !== undefined
          ? inputBindingForNode(bindings, context.nodeId)
          : context.commandId === "input.focus"
            ? inputBindingForNode(bindings, context.nodeId)
            : undefined;
      const canFocusBinding =
        pointer === undefined &&
        binding !== undefined &&
        isTextInputTarget(artifacts, context.nodeId);
      const pointerHandled =
        binding === undefined
          ? false
          : handlePointerInvocation(binding, invocation, artifacts, pointerSelections);
      if (existing?.onCommandAsync !== undefined) {
        await existing.onCommandAsync(normalizePublicCommandInvocation(invocation));
      } else {
        existing?.onCommand?.(normalizePublicCommandInvocation(invocation));
      }
      if (invalidLinkTarget) return;
      if (typeof handler === "function") {
        await handler(context);
      } else if (bindings.length > 0 && canFocusBinding) {
        if (binding === undefined) return;
        dispatchInputController(binding.controller, {
          kind: "command",
          commandId: "input.focus",
        });
      } else if (resolvedActionPolicy === "strict" && !pointerHandled) {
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
      pointerSelections,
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
  pointerSelections: WeakMap<SytuiTextInputController, PointerSelectionState>,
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
    const clipboardResult =
      binding === undefined ? undefined : dispatchClipboardKey(binding, event);
    if (clipboardResult !== undefined) return clipboardResult;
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
        dispatchInputController(binding.controller, textControllerInput(event)))
    );
  };
  installInputCompositionInteractionOptions(options, existing, {
    getFocusedBinding: () =>
      focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId()),
    getInputBindings,
    dispatchComposition: (binding, event) =>
      dispatchInputController(binding.controller, textControllerInput(event)),
    cancelComposition: (binding) =>
      dispatchInputController(binding.controller, { kind: "command", commandId: "input.blur" }),
  });
  options.onPaste = (event) => {
    const binding = focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId());
    const existingResult = existing?.onPaste?.(event);
    return (
      existingResult === true ||
      (binding !== undefined &&
        dispatchInputController(binding.controller, {
          kind: "command",
          commandId: "input.paste",
          text: event.text,
        }))
    );
  };
  installPointerInteraction(options, existing, getInputBindings, getArtifacts, pointerSelections);
  if (existing?.onTextAsync !== undefined) {
    options.onTextAsync = async (event) => {
      const binding =
        (event.sourceKeyEvent === undefined ? undefined : keyBindings.get(event.sourceKeyEvent)) ??
        focusedInputBinding(getInputBindings(), getArtifacts(), getFocusedNodeId());
      const existingResult = await existing.onTextAsync?.(event);
      return (
        existingResult === true ||
        (binding !== undefined &&
          dispatchInputController(binding.controller, textControllerInput(event)))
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
            commandId: "input.paste",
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
      const clipboardResult =
        binding === undefined ? undefined : dispatchClipboardKey(binding, event);
      if (clipboardResult !== undefined) return clipboardResult;
      return binding !== undefined && controllerInput !== undefined
        ? dispatchInputController(binding.controller, controllerInput)
        : false;
    };
  }
}

function installPointerInteraction(
  options: MutablePartial<SytuiInputInteractionOptions>,
  existing: SytuiInputInteractionOptions | undefined,
  getInputBindings: () => readonly SytuiInputBinding[],
  getArtifacts: () => SytuiInputInteractionArtifactSnapshot | null,
  pointerSelections: WeakMap<SytuiTextInputController, PointerSelectionState>,
): void {
  options.onMouse = (event) => {
    const publicEvent = normalizePublicMouseEvent(event);
    if (existing?.onMouse?.(publicEvent) === true) return true;
    const artifacts = getArtifacts();
    const binding = pointerBindingForEvent(getInputBindings(), artifacts, event, pointerSelections);
    return binding === undefined
      ? false
      : handleInputPointer(binding, event, artifacts, pointerSelections);
  };
  if (existing?.onMouseAsync === undefined) return;
  options.onMouseAsync = async (event) => {
    const publicEvent = normalizePublicMouseEvent(event);
    if ((await existing.onMouseAsync?.(publicEvent)) === true) return true;
    const artifacts = getArtifacts();
    const binding = pointerBindingForEvent(getInputBindings(), artifacts, event, pointerSelections);
    return binding === undefined
      ? false
      : handleInputPointer(binding, event, artifacts, pointerSelections);
  };
}

function handlePointerInvocation(
  binding: SytuiInputBinding,
  invocation: SytuiCommandInvocation,
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
  states: WeakMap<SytuiTextInputController, PointerSelectionState>,
): boolean {
  const pointer = (invocation as SytuiCommandInvocationWithPointer).pointer;
  const event = pointerEventForInvocation(pointer, invocation.button);
  return event === undefined ? false : handleInputPointer(binding, event, artifacts, states);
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

function dispatchClipboardKey(
  binding: SytuiInputBinding,
  event: SytuiInputKeyEvent,
): boolean | undefined {
  const operation = clipboardOperation(event);
  if (operation === undefined) return undefined;
  const clipboard = binding.clipboard;
  if (clipboard === undefined) return undefined;

  if (operation === "copy") {
    const writer = clipboard.copy;
    const copy = binding.controller.copy;
    if (writer === undefined || copy === undefined) return undefined;
    const result = copy.call(binding.controller);
    if (!result.ok) {
      const received = `${result.error.code}: ${result.error.received.join(", ")}`;
      throw inputFailure("a copy-capable text input controller", received, result.error.remedy);
    }
    if (!isBoundedClipboardText(result.value)) {
      throw inputFailure(
        "clipboard text within the text input limit",
        "unbounded or malformed text",
        "return well-formed UTF-16 text no longer than 65536 code units",
      );
    }
    if (result.value.length === 0) return true;
    return writer(result.value) === true;
  }

  const writer = clipboard.cut;
  const cut = binding.controller.cut;
  if (writer === undefined || cut === undefined) return undefined;
  let writerCalled = false;
  let accepted = false;
  const result = cut.call(binding.controller, (text) => {
    writerCalled = true;
    if (!isBoundedClipboardText(text)) return false;
    accepted = writer(text) === true;
    return accepted;
  });
  if (!result.ok) {
    const received = `${result.error.code}: ${result.error.received.join(", ")}`;
    throw inputFailure("a cut-capable text input controller", received, result.error.remedy);
  }
  // A recognized cut with no selection is still consumed, while a rejected
  // clipboard write remains unhandled so callers can retry or report it.
  return writerCalled ? accepted : true;
}

function clipboardOperation(event: SytuiInputKeyEvent): "copy" | "cut" | undefined {
  if (event.eventType === "release" || (event.text !== undefined && event.text.length > 0)) {
    return undefined;
  }
  const modifiers = event.modifiers.map((modifier) =>
    modifier === "ctrl" ? ("control" as const) : modifier,
  );
  const hasControl = modifiers.includes("control");
  const hasMeta = modifiers.includes("meta");
  if (
    modifiers.includes("shift") ||
    modifiers.includes("alt") ||
    hasControl === hasMeta ||
    new Set<ControllerInputModifier>(modifiers).size !== modifiers.length
  ) {
    return undefined;
  }
  const key = controllerKey(
    hasControl || hasMeta
      ? (event.baseLayoutKey ?? event.shiftedKey ?? event.key)
      : (event.shiftedKey ?? event.key),
  ).toLowerCase();
  if (key === "c") return "copy";
  if (key === "x") return "cut";
  return undefined;
}

function isBoundedClipboardText(value: string): boolean {
  return value.length <= 65_536 && isWellFormedUtf16(value);
}

function supportedControllerKey(
  key: string,
  modifiers: readonly ControllerInputModifier[],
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

function onlyShift(modifiers: readonly ControllerInputModifier[]): boolean {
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

const CONTROLLER_MODIFIERS: ReadonlySet<ControllerInputModifier> = new Set<ControllerInputModifier>(
  ["alt", "control", "meta", "shift"],
);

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

type ControllerInputModifier = "alt" | "control" | "meta" | "shift";

export function dispatchInputController(
  controller: SytuiTextInputController,
  input: SytuiControllerInput,
): boolean {
  const result = controller.dispatch(input);
  if (!result.ok) {
    if (
      input.kind === "command" &&
      result.error.code === "controller-invalid-input" &&
      result.error.operation === input.commandId &&
      isIgnorableTextLimitFailure(input.commandId, result.error.expected)
    ) {
      return true;
    }
    const received = `${result.error.code}: ${result.error.received.join(", ")}`;
    throw inputFailure("a bounded text input controller dispatch", received, result.error.remedy);
  }
  return true;
}

function isIgnorableTextLimitFailure(commandId: string, expected: readonly string[]): boolean {
  if (
    commandId !== "input.insert" &&
    commandId !== "input.paste" &&
    commandId !== "input.composition-start" &&
    commandId !== "input.composition-update" &&
    commandId !== "input.composition-end"
  ) {
    return false;
  }
  return expected.some(
    (value) =>
      value === "text within maxLength" || value.startsWith("well-formed text no longer than "),
  );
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

export type MutablePartial<Value> = { -readonly [Key in keyof Value]?: Value[Key] };

function actionContext(
  invocation: SytuiCommandInvocation,
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
): UIActionContext {
  const target = commandTargetForInvocation(invocation, artifacts);
  const link = actionLinkForTarget(target, artifacts);
  const pointer = actionPointerForInvocation(
    (invocation as SytuiCommandInvocationWithPointer).pointer,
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
    ...(link === undefined ? {} : { link }),
    ...(pointer === undefined ? {} : { pointer }),
  };
  return Object.freeze(context);
}

function commandTargetForInvocation(
  invocation: SytuiCommandInvocation,
  artifacts: SytuiInputInteractionArtifactSnapshot | null,
): SytuiInputCommandTarget | undefined {
  const targets = artifacts?.commandTargets;
  if (targets === undefined) return undefined;
  const targetId = invocation.targetId;
  if (targetId !== null) {
    return targets.find(
      (candidate) =>
        candidate.nodeId === targetId &&
        candidate.commandId === invocation.commandId &&
        actionIdMatches(candidate, invocation.actionId),
    );
  }
  return targets.find(
    (candidate) =>
      candidate.commandId === invocation.commandId &&
      actionIdMatches(candidate, invocation.actionId),
  );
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
