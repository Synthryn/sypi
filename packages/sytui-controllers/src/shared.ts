import type { KeyModifier, PointerGesture } from "@sytui/core";

export const MAX_CONTROLLER_ITEMS = 65_536;
export const MAX_CONTROLLER_LISTENERS = 4_096;
export const MAX_TEXT_LENGTH = 65_536;

export type ControllerErrorCode =
  | "controller-disposed"
  | "controller-invalid-input"
  | "controller-limit-exceeded"
  | "controller-listener-failed";

export interface ControllerError {
  readonly code: ControllerErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type ControllerResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ControllerError }>;

export interface ControllerItem {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export type ControllerInput =
  | Readonly<{
      readonly kind: "keyboard";
      readonly key: string;
      readonly modifiers?: readonly KeyModifier[];
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly gesture: PointerGesture;
      readonly index?: number;
      readonly delta?: number;
    }>
  | Readonly<{
      readonly kind: "command";
      readonly commandId: string;
      readonly index?: number;
      readonly amount?: number;
      readonly text?: string;
      /** Binds a command to the exact request/entry instance it reviewed. */
      readonly instanceToken?: string;
      /** Optional absolute UTF-16 caret offset for an IME preedit update. */
      readonly compositionCursor?: number;
      /** Optional UTF-16 selected-range start within an IME preedit. */
      readonly compositionSelectionStart?: number;
      /** Optional UTF-16 selected-range end within an IME preedit. */
      readonly compositionSelectionEnd?: number;
    }>;

export interface ControllerSnapshot {
  readonly revision: bigint;
  readonly status: "active";
}

export interface ControllerDispatch<Value extends ControllerSnapshot> {
  readonly commandId: string;
  readonly changed: boolean;
  readonly activated: boolean;
  readonly snapshot: Value;
}

export type ControllerListener<State> = (snapshot: State) => void;

export interface Controller<State extends ControllerSnapshot> {
  readonly snapshot: State;
  readonly listenerFailure: ControllerError | null;
  subscribe(listener: ControllerListener<State>): () => void;
  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<State>>;
  dispose(): ControllerResult<null>;
}

export class ControllerInputError extends Error {
  readonly code = "controller-invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "ControllerInputError";
  }
}

export function success<Value>(value: Value): ControllerResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: ControllerError): ControllerResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

export function errorRecord(
  code: ControllerErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): ControllerError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    redacted: true as const,
  });
}

export function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}:${cause.message.length}`;
  return typeof cause;
}

export function activeError(operation: string): ControllerError {
  return errorRecord(
    "controller-disposed",
    operation,
    ["an active controller"],
    ["disposed"],
    "create a new controller before dispatching input",
  );
}

export function invalidInput(
  operation: string,
  received: string,
  expected: string,
): ControllerError {
  return errorRecord(
    "controller-invalid-input",
    operation,
    [expected],
    [received],
    "send a bounded controller input matching the public contract",
  );
}

export function isFiniteInteger(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value);
}

export function validateItems(items: readonly ControllerItem[]): readonly ControllerItem[] {
  if (items.length > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`at most ${MAX_CONTROLLER_ITEMS} items are supported`);
  }
  const normalized: ControllerItem[] = [];
  for (const item of items) {
    if (item.id.length === 0 || item.id.length > 256 || item.label.length > 4096) {
      throw new ControllerInputError("item IDs and labels must be bounded");
    }
    if (normalized.some((candidate) => candidate.id === item.id)) {
      throw new ControllerInputError(`duplicate controller item ${item.id}`);
    }
    normalized.push(Object.freeze({ ...item }));
  }
  return Object.freeze(normalized);
}

export function initialIndex(
  items: readonly ControllerItem[],
  selectedIndex: number | undefined,
): number {
  if (items.length === 0) return -1;
  if (
    selectedIndex !== undefined &&
    (!isFiniteInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= items.length)
  ) {
    throw new ControllerInputError("selectedIndex must identify an existing item");
  }
  const requested = selectedIndex ?? 0;
  if (items[requested]?.disabled !== true) return requested;
  return items.findIndex((item) => item.disabled !== true);
}

export function selectedIndexList(index: number): readonly number[] {
  return index < 0 ? Object.freeze([]) : Object.freeze([index]);
}

export abstract class ControllerBase<
  State extends ControllerSnapshot,
> implements Controller<State> {
  #snapshot: State;
  #listeners: ControllerListener<State>[] = [];
  #listenerFailure: ControllerError | null = null;
  #disposed = false;

  protected constructor(snapshot: State) {
    this.#snapshot = snapshot;
  }

  get snapshot(): State {
    return this.#snapshot;
  }

  get listenerFailure(): ControllerError | null {
    return this.#listenerFailure;
  }

  subscribe(listener: ControllerListener<State>): () => void {
    if (this.#disposed) return () => undefined;
    if (this.#listeners.length >= MAX_CONTROLLER_LISTENERS) {
      throw new ControllerInputError(`at most ${MAX_CONTROLLER_LISTENERS} listeners are supported`);
    }
    this.#listeners.push(listener);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const index = this.#listeners.indexOf(listener);
      if (index >= 0) this.#listeners.splice(index, 1);
    };
  }

  dispose(): ControllerResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    this.#listeners = [];
    return success(null);
  }

  protected commit(next: State): ControllerResult<State> {
    if (this.#disposed) return failure(activeError("controller.commit"));
    this.#snapshot = next;
    const listeners = this.#listeners.slice();
    for (const listener of listeners) {
      try {
        listener(next);
      } catch (cause: unknown) {
        this.#listenerFailure ??= errorRecord(
          "controller-listener-failed",
          "controller.notify",
          ["a non-throwing subscriber"],
          [describeCause(cause)],
          "repair or remove the subscriber before dispatching again",
        );
        // A listener cannot roll back the already-published snapshot. Remove
        // it so the committed mutation remains a successful operation and the
        // same failure cannot repeat on the next dispatch.
        const index = this.#listeners.indexOf(listener);
        if (index >= 0) this.#listeners.splice(index, 1);
      }
    }
    return success(next);
  }

  protected active(operation: string): ControllerResult<true> {
    return this.#disposed ? failure(activeError(operation)) : success(true);
  }

  protected nextRevision(): bigint {
    return this.#snapshot.revision + 1n;
  }

  abstract dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<State>>;
}
