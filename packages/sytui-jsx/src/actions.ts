import {
  MAX_COMPOSITE_KEY_LENGTH,
  isSafeHyperlinkUri,
  normalizeKeyStroke,
  type KeyModifier,
  type KeyStroke,
} from "@sytui/core";
import type { ActionBinding, SceneSnapshot } from "@sytui/spec";

const MAX_HANDLERS = 4_096;
const COMMAND_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
/** Keep link labels bounded before they enter an app-owned opener. */
export const MAX_ACTION_LINK_DISPLAY_LENGTH = 4_096;

export interface UIActionContext {
  readonly nodeId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly key?: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift")[];
  readonly sequence?: readonly KeyStroke[];
  readonly gesture?: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
  /** Validated link facts from the committed semantic node; opening stays app-owned. */
  readonly link?: UIActionLinkMetadata;
  /** Pointer geometry preserved for controller adapters and custom actions. */
  readonly pointer?: UIPointerActionMetadata;
}

/** Immutable, terminal-safe link facts carried to an application action handler. */
export interface UIActionLinkMetadata {
  readonly uri: string;
  readonly display: string;
}

/** Bounded pointer facts attached to a semantic action invocation. */
export interface UIPointerActionMetadata {
  readonly phase: "cancel" | "move" | "press" | "release" | "wheel";
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly deltaColumn?: number;
  readonly deltaRow?: number;
  readonly axis?: "both" | "horizontal" | "none" | "vertical";
  readonly modifiers: readonly ("alt" | "control" | "meta" | "shift")[];
  readonly wheel?: Readonly<{
    readonly axis: "both" | "horizontal" | "none" | "vertical";
    readonly direction: "down" | "left" | "right" | "up";
    readonly delta: number;
    readonly deltaColumn: number;
    readonly deltaRow: number;
  }>;
}

export type UIActionHandler = (context: UIActionContext) => void | Promise<void>;

export type UIActionErrorCode =
  | "action-handler-failed"
  | "action-handler-missing"
  | "action-invalid-input"
  | "action-limit-exceeded"
  | "action-not-found"
  | "action-disabled";

export interface UIActionError {
  readonly code: UIActionErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type UIActionResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: UIActionError }>;

export interface UIActionDispatch {
  readonly nodeId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly link?: UIActionLinkMetadata;
}

export interface UIActionRegistryOptions {
  readonly maxHandlers?: number;
}

/** Keeps executable callbacks outside immutable scene props while sharing routes. */
export class UIActionRegistry {
  readonly #handlers = new Map<string, UIActionHandler>();
  readonly #maxHandlers: number;

  constructor(options: UIActionRegistryOptions = {}) {
    const maxHandlers = options.maxHandlers ?? MAX_HANDLERS;
    if (!Number.isSafeInteger(maxHandlers) || maxHandlers < 1 || maxHandlers > MAX_HANDLERS) {
      throw new ActionInputError("handler limit must be a positive bounded integer");
    }
    this.#maxHandlers = maxHandlers;
  }

  register(commandId: string, handler: UIActionHandler): UIActionResult<null> {
    if (!COMMAND_PATTERN.test(commandId) || typeof handler !== "function") {
      return failure(
        error(
          "action-invalid-input",
          "action.register",
          ["a stable command ID and function handler"],
          [commandId, typeof handler],
          "register one bounded handler for the command ID used by a scene binding",
        ),
      );
    }
    if (!this.#handlers.has(commandId) && this.#handlers.size >= this.#maxHandlers) {
      return failure(
        error(
          "action-limit-exceeded",
          "action.register",
          [`at most ${this.#maxHandlers} handlers`],
          [String(this.#handlers.size + 1)],
          "remove an unused handler before registering another command",
        ),
      );
    }
    this.#handlers.set(commandId, handler);
    return success(null);
  }

  unregister(commandId: string): UIActionResult<null> {
    this.#handlers.delete(commandId);
    return success(null);
  }

  async dispatch(
    scene: SceneSnapshot,
    nodeId: string,
    input: UIActionInput,
  ): Promise<UIActionResult<UIActionDispatch>> {
    const node = scene.nodes.find((candidate) => candidate.id === nodeId);
    if (node === undefined) {
      return failure(
        error(
          "action-not-found",
          "action.dispatch",
          ["a node ID present in the committed scene"],
          [nodeId],
          "dispatch against the current scene revision",
        ),
      );
    }
    if (node.style.interaction.disabled || node.semantics?.state.disabled === true) {
      return disabledFailure(
        ["node"],
        "enable the node in its committed style and semantic state before dispatching input",
      );
    }
    const match = matchingBinding(node.bindings, input);
    if (match === null) {
      const disabledMatch = matchingBinding(node.bindings, input, true);
      if (disabledMatch?.binding.disabled === true) {
        return disabledFailure(
          [disabledMatch.binding.commandId],
          "enable the matched action binding before dispatching input",
        );
      }
      return failure(
        error(
          "action-not-found",
          "action.dispatch",
          ["a binding matching the input route"],
          [input.kind],
          "declare equivalent keyboard and pointer routes on the action binding",
        ),
      );
    }
    if (match.binding.disabled) {
      return disabledFailure(
        [match.binding.commandId],
        "enable the matched action binding before dispatching input",
      );
    }
    const link = actionLinkForNode(node);
    if (node.semantics?.role === "link" && link === undefined) {
      return failure(
        error(
          "action-invalid-input",
          "action.dispatch",
          ["a committed link with a safe URI and display label"],
          [nodeId],
          "render a new scene with a valid link target before dispatching the action",
        ),
      );
    }
    const handler = this.#handlers.get(match.binding.commandId);
    if (handler === undefined) {
      return failure(
        error(
          "action-handler-missing",
          "action.dispatch",
          ["a registered handler for the bound command ID"],
          [match.binding.commandId],
          "register the command handler before dispatching input",
        ),
      );
    }
    const context = Object.freeze({
      nodeId,
      actionId: match.binding.actionId,
      commandId: match.binding.commandId,
      inputRoute: input.kind,
      ...(input.kind === "keyboard"
        ? {
            ...(input.key === undefined ? {} : { key: input.key }),
            modifiers: Object.freeze([...(input.modifiers ?? [])]),
            ...(match.sequence === undefined
              ? {}
              : { sequence: Object.freeze([...match.sequence]) }),
          }
        : input.kind === "pointer"
          ? {
              gesture: input.gesture,
              button: input.button,
              ...(input.pointer === undefined ? {} : { pointer: input.pointer }),
            }
          : {}),
      ...(link === undefined ? {} : { link }),
    });
    try {
      await handler(context);
      return success(
        Object.freeze({
          nodeId,
          actionId: match.binding.actionId,
          commandId: match.binding.commandId,
          inputRoute: input.kind,
          ...(link === undefined ? {} : { link }),
        }),
      );
    } catch (cause: unknown) {
      return failure(
        error(
          "action-handler-failed",
          "action.dispatch",
          ["a handler that completes without throwing"],
          [describeCause(cause)],
          "repair the command handler and retry the input",
        ),
      );
    }
  }
}

/**
 * Derive link metadata only from the scene node selected by the binding.
 * This deliberately does not resolve, open, or emit a terminal hyperlink.
 */
export function actionLinkForNode(
  node: SceneSnapshot["nodes"][number],
): UIActionLinkMetadata | undefined {
  const semantics = node.semantics;
  if (semantics?.role !== "link") return undefined;
  const uri = semantics.value;
  if (uri === null || !isSafeHyperlinkUri(uri)) return undefined;
  if (!isSafeLinkDisplay(semantics.name)) return undefined;
  return Object.freeze({ uri, display: semantics.name });
}

/** Shared display boundary for Markdown and app-authored semantic links. */
export function isSafeLinkDisplay(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.length > MAX_ACTION_LINK_DISPLAY_LENGTH || value.trim().length === 0) return false;
  return !hasUnsafeLinkDisplayCharacter(value);
}

function hasUnsafeLinkDisplayCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
      continue;
    }
    if (
      (code >= 0xdc00 && code <= 0xdfff) ||
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x200e ||
      code === 0x200f ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

export type UIActionInput =
  | Readonly<{
      readonly kind: "keyboard";
      readonly key?: string;
      readonly modifiers?: readonly KeyModifier[];
      /** A complete key sequence; `key` is retained for one-stroke callers. */
      readonly sequence?: readonly UIActionKey[];
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly gesture: "activate" | "context" | "drag" | "scroll";
      readonly button?: "auxiliary" | "primary" | "secondary" | null;
      readonly pointer?: UIPointerActionMetadata;
    }>
  | Readonly<{ readonly kind: "programmatic"; readonly commandId: string }>;

export function createActionRegistry(options: UIActionRegistryOptions = {}): UIActionRegistry {
  return new UIActionRegistry(options);
}

interface BindingMatch {
  readonly binding: ActionBinding;
  readonly sequence?: readonly KeyStroke[];
}

type UIActionKey = string | KeyStroke;

const MODIFIER_ALIASES: Readonly<Record<string, KeyModifier>> = Object.freeze({
  alt: "alt",
  command: "meta",
  control: "control",
  ctrl: "control",
  meta: "meta",
  option: "alt",
  shift: "shift",
});

function matchingBinding(
  bindings: readonly ActionBinding[],
  input: UIActionInput,
  includeDisabled = false,
): BindingMatch | null {
  const inputSignature = input.kind === "keyboard" ? keyboardInputSignature(input) : null;
  for (const binding of bindings) {
    if (binding.disabled && !includeDisabled) continue;
    if (input.kind === "programmatic" && binding.commandId === input.commandId) return { binding };
    if (input.kind === "keyboard" && inputSignature !== null) {
      for (const route of binding.keyboardRoutes) {
        const routeSignature = keyboardRouteSignature(route.keys);
        if (routeSignature !== null && routeSignature.signature === inputSignature.signature) {
          return { binding, sequence: inputSignature.sequence };
        }
      }
    }
    if (
      input.kind === "pointer" &&
      binding.pointerRoutes.some(
        (route) =>
          route.gesture === input.gesture &&
          (route.button === null || route.button === (input.button ?? "primary")),
      )
    ) {
      return { binding };
    }
  }
  return null;
}

function disabledFailure(
  received: readonly string[],
  remedy: string,
): UIActionResult<UIActionDispatch> {
  return failure(
    error(
      "action-disabled",
      "action.dispatch",
      ["an enabled node and action binding"],
      received,
      remedy,
    ),
  );
}

interface KeyboardSignature {
  readonly sequence: readonly KeyStroke[];
  readonly signature: string;
}

function keyboardInputSignature(
  input: Extract<UIActionInput, { readonly kind: "keyboard" }>,
): KeyboardSignature | null {
  if (input.sequence !== undefined) return keyboardSequenceSignature(input.sequence);
  if (input.key === undefined) return null;
  return keyboardSequenceSignature([{ key: input.key, modifiers: input.modifiers }]);
}

function keyboardRouteSignature(keys: readonly string[]): KeyboardSignature | null {
  return keyboardSequenceSignature(keys);
}

function keyboardSequenceSignature(keys: readonly UIActionKey[]): KeyboardSignature | null {
  if (keys.length === 0 || keys.length > MAX_COMPOSITE_KEY_LENGTH) return null;
  const sequence: KeyStroke[] = [];
  const signatures: string[] = [];
  for (const key of keys) {
    const parsed = actionKeyStroke(key);
    if (parsed === null) return null;
    const normalized = normalizeKeyStroke(parsed);
    if (!normalized.ok) return null;
    const stroke = normalized.value;
    const modifiers = stroke.modifiers ?? [];
    sequence.push(stroke);
    signatures.push(`${modifiers.join("+")}${modifiers.length > 0 ? "+" : ""}${stroke.key}`);
  }
  return Object.freeze({
    sequence: Object.freeze(sequence),
    signature: signatures.join(">"),
  });
}

function actionKeyStroke(value: UIActionKey): KeyStroke | null {
  if (typeof value === "string") return parseKeyString(value);
  const parsed = parseKeyString(value.key);
  if (parsed === null) return null;
  if (parsed.key === value.key) return value;
  const modifiers = [...(parsed.modifiers ?? []), ...(value.modifiers ?? [])];
  if (new Set<KeyModifier>(modifiers).size !== modifiers.length) return null;
  return { key: parsed.key, modifiers };
}

function parseKeyString(value: string): KeyStroke | null {
  if (value.length === 0) return null;
  const parts = value.split("+");
  if (parts.length === 1) return { key: value };
  const key = parts.at(-1);
  if (key === undefined || key.length === 0) return { key: value };
  const modifiers: KeyModifier[] = [];
  for (const part of parts.slice(0, -1)) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()];
    if (modifier === undefined || modifiers.includes(modifier)) return { key: value };
    modifiers.push(modifier);
  }
  return { key, modifiers };
}

function success<Value>(value: Value): UIActionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(errorValue: UIActionError): UIActionResult<Value> {
  return Object.freeze({ ok: false as const, error: errorValue });
}

function error(
  code: UIActionErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): UIActionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    redacted: true as const,
  });
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `<${cause.name}>` : `<${typeof cause}>`;
}

class ActionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionInputError";
  }
}
