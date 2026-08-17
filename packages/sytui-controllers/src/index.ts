import type { KeyModifier, PointerGesture } from "@sytui/core";

const MAX_CONTROLLER_ITEMS = 65_536;
const MAX_CONTROLLER_LISTENERS = 4_096;
const MAX_TEXT_LENGTH = 65_536;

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
  subscribe(listener: ControllerListener<State>): () => void;
  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<State>>;
  dispose(): ControllerResult<null>;
}

class ControllerInputError extends Error {
  readonly code = "controller-invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "ControllerInputError";
  }
}

function success<Value>(value: Value): ControllerResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: ControllerError): ControllerResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function errorRecord(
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

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}:${cause.message.length}`;
  return typeof cause;
}

function activeError(operation: string): ControllerError {
  return errorRecord(
    "controller-disposed",
    operation,
    ["an active controller"],
    ["disposed"],
    "create a new controller before dispatching input",
  );
}

function invalidInput(operation: string, received: string, expected: string): ControllerError {
  return errorRecord(
    "controller-invalid-input",
    operation,
    [expected],
    [received],
    "send a bounded controller input matching the public contract",
  );
}

function isFiniteInteger(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value);
}

function validateItems(items: readonly ControllerItem[]): readonly ControllerItem[] {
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

function initialIndex(items: readonly ControllerItem[], selectedIndex: number | undefined): number {
  if (items.length === 0) return -1;
  if (selectedIndex === undefined) return 0;
  if (!isFiniteInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= items.length) {
    throw new ControllerInputError("selectedIndex must identify an existing item");
  }
  return selectedIndex;
}

function selectedIndexList(index: number): readonly number[] {
  return index < 0 ? Object.freeze([]) : Object.freeze([index]);
}

abstract class ControllerBase<State extends ControllerSnapshot> implements Controller<State> {
  #snapshot: State;
  #listeners: ControllerListener<State>[] = [];
  #disposed = false;

  protected constructor(snapshot: State) {
    this.#snapshot = snapshot;
  }

  get snapshot(): State {
    return this.#snapshot;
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
    let notificationError: ControllerError | null = null;
    for (const listener of this.#listeners) {
      try {
        listener(next);
      } catch (cause: unknown) {
        notificationError ??= errorRecord(
          "controller-listener-failed",
          "controller.notify",
          ["a non-throwing subscriber"],
          [describeCause(cause)],
          "repair or remove the subscriber before dispatching again",
        );
      }
    }
    return notificationError === null ? success(next) : failure(notificationError);
  }

  protected active(operation: string): ControllerResult<true> {
    return this.#disposed ? failure(activeError(operation)) : success(true);
  }

  protected nextRevision(): bigint {
    return this.#snapshot.revision + 1n;
  }

  abstract dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<State>>;
}

type SelectionCommand =
  | Readonly<{ readonly kind: "move"; readonly delta: -1 | 1; readonly commandId: string }>
  | Readonly<{ readonly kind: "first"; readonly commandId: string }>
  | Readonly<{ readonly kind: "last"; readonly commandId: string }>
  | Readonly<{
      readonly kind: "select";
      readonly index: number;
      readonly toggle: boolean;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "activate"; readonly commandId: string }>;

export interface SelectionSnapshot extends ControllerSnapshot {
  readonly kind: "selection";
  readonly items: readonly ControllerItem[];
  readonly activeIndex: number;
  readonly selectedIndices: readonly number[];
  readonly loop: boolean;
}

export interface SelectionControllerOptions {
  readonly items: readonly ControllerItem[];
  readonly selectedIndex?: number;
  readonly loop?: boolean;
}

export class SelectionController extends ControllerBase<SelectionSnapshot> {
  constructor(options: SelectionControllerOptions) {
    const items = validateItems(options.items);
    const activeIndex = initialIndex(items, options.selectedIndex);
    super(
      Object.freeze({
        kind: "selection" as const,
        revision: 0n,
        status: "active" as const,
        items,
        activeIndex,
        selectedIndices: selectedIndexList(activeIndex),
        loop: options.loop ?? false,
      }),
    );
  }

  setItems(items: readonly ControllerItem[]): ControllerResult<SelectionSnapshot> {
    const active = this.active("selection.set-items");
    if (!active.ok) return active;
    try {
      const normalized = validateItems(items);
      const activeIndex =
        normalized.length === 0
          ? -1
          : Math.min(Math.max(this.snapshot.activeIndex, 0), normalized.length - 1);
      return this.commit(
        Object.freeze({
          ...this.snapshot,
          revision: this.nextRevision(),
          items: normalized,
          activeIndex,
          selectedIndices: selectedIndexList(activeIndex),
        }),
      );
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          "selection.set-items",
          describeCause(cause),
          `at most ${MAX_CONTROLLER_ITEMS} unique bounded items`,
        ),
      );
    }
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<SelectionSnapshot>> {
    const active = this.active("selection.dispatch");
    if (!active.ok) return active;
    const command = this.commandFor(input);
    if (!command.ok) return command;
    if (command.value.kind === "activate") {
      if (this.snapshot.activeIndex < 0) {
        return failure(invalidInput("selection.activate", "empty", "a selectable item"));
      }
      return success(
        Object.freeze({
          commandId: command.value.commandId,
          changed: false,
          activated: true,
          snapshot: this.snapshot,
        }),
      );
    }
    const nextIndex = this.nextIndex(command.value);
    if (!nextIndex.ok) return nextIndex;
    const previous = this.snapshot;
    let selectedIndices = this.snapshot.selectedIndices;
    let activeIndex = nextIndex.value;
    let activated = false;
    if (command.value.kind === "select") {
      activeIndex = command.value.index;
      selectedIndices = command.value.toggle
        ? toggleIndex(this.snapshot.selectedIndices, command.value.index)
        : selectedIndexList(command.value.index);
      activated = false;
    } else if (command.value.kind === "first" || command.value.kind === "last") {
      selectedIndices = selectedIndexList(activeIndex);
    }
    const committed = this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        activeIndex,
        selectedIndices,
      }),
    );
    if (!committed.ok) return committed;
    return success(
      Object.freeze({
        commandId: command.value.commandId,
        changed: committed.value.revision !== previous.revision,
        activated,
        snapshot: committed.value,
      }),
    );
  }

  private commandFor(input: ControllerInput): ControllerResult<SelectionCommand> {
    if (input.kind === "command") {
      switch (input.commandId) {
        case "selection.next":
          return success({ kind: "move", delta: 1, commandId: input.commandId });
        case "selection.previous":
          return success({ kind: "move", delta: -1, commandId: input.commandId });
        case "selection.first":
          return success({ kind: "first", commandId: input.commandId });
        case "selection.last":
          return success({ kind: "last", commandId: input.commandId });
        case "selection.activate":
          return success({ kind: "activate", commandId: input.commandId });
        case "selection.select":
        case "selection.toggle":
          if (input.index === undefined || !isFiniteInteger(input.index)) {
            return failure(invalidInput("selection.command", "missing index", "an integer index"));
          }
          return success({
            kind: "select",
            index: input.index,
            toggle: input.commandId === "selection.toggle",
            commandId: input.commandId,
          });
        default:
          return failure(invalidInput("selection.command", input.commandId, "a selection command"));
      }
    }
    if (input.kind === "keyboard") {
      const previous = input.key === "ArrowUp" || input.key === "k";
      const next = input.key === "ArrowDown" || input.key === "j";
      if (previous && !input.modifiers?.includes("control")) {
        return success({ kind: "move", delta: -1, commandId: "selection.previous" });
      }
      if (next && !input.modifiers?.includes("control")) {
        return success({ kind: "move", delta: 1, commandId: "selection.next" });
      }
      if (input.key === "Home") return success({ kind: "first", commandId: "selection.first" });
      if (input.key === "End") return success({ kind: "last", commandId: "selection.last" });
      if (input.key === "Enter" || input.key === " ") {
        return success({ kind: "activate", commandId: "selection.activate" });
      }
      return failure(invalidInput("selection.keyboard", input.key, "a supported selection key"));
    }
    if (input.gesture === "activate") {
      if (input.index === undefined || !isFiniteInteger(input.index)) {
        return failure(invalidInput("selection.pointer", "missing index", "an integer index"));
      }
      return success({
        kind: "select",
        index: input.index,
        toggle: false,
        commandId: "selection.select",
      });
    }
    if (input.gesture === "scroll") {
      const delta = input.delta ?? 0;
      if (!isFiniteInteger(delta) || delta === 0) {
        return failure(
          invalidInput("selection.pointer", String(delta), "a non-zero integer delta"),
        );
      }
      return success({
        kind: "move",
        delta: delta > 0 ? 1 : -1,
        commandId: delta > 0 ? "selection.next" : "selection.previous",
      });
    }
    return failure(invalidInput("selection.pointer", input.gesture, "activate or scroll"));
  }

  private nextIndex(
    command: Exclude<SelectionCommand, { readonly kind: "activate" }>,
  ): ControllerResult<number> {
    if (this.snapshot.items.length === 0) {
      return failure(invalidInput("selection.move", "empty", "a non-empty item list"));
    }
    if (command.kind === "select") {
      if (command.index < 0 || command.index >= this.snapshot.items.length) {
        return failure(
          invalidInput("selection.select", String(command.index), "an existing item index"),
        );
      }
      return success(command.index);
    }
    if (command.kind === "first") return success(0);
    if (command.kind === "last") return success(this.snapshot.items.length - 1);
    const candidate = this.snapshot.activeIndex + command.delta;
    if (this.snapshot.loop) {
      return success((candidate + this.snapshot.items.length) % this.snapshot.items.length);
    }
    return success(Math.min(Math.max(candidate, 0), this.snapshot.items.length - 1));
  }
}

function toggleIndex(indices: readonly number[], index: number): readonly number[] {
  if (indices.includes(index))
    return Object.freeze(indices.filter((candidate) => candidate !== index));
  const next = [...indices];
  let position = next.length;
  for (let candidate = 0; candidate < next.length; candidate += 1) {
    if ((next[candidate] ?? index) > index) {
      position = candidate;
      break;
    }
  }
  next.splice(position, 0, index);
  return Object.freeze(next);
}

export class TabsController extends SelectionController {}
export class ListController extends SelectionController {}
export class MenuController extends SelectionController {}
export class TableController extends SelectionController {}

export interface DialogSnapshot extends ControllerSnapshot {
  readonly kind: "dialog";
  readonly open: boolean;
  readonly invokerId: string | null;
  readonly focusableIds: readonly string[];
  readonly focusedIndex: number;
}

export interface DialogControllerOptions {
  readonly focusableIds?: readonly string[];
}

export class DialogController extends ControllerBase<DialogSnapshot> {
  constructor(options: DialogControllerOptions = {}) {
    const focusableIds = validateIds(options.focusableIds ?? []);
    super(
      Object.freeze({
        kind: "dialog" as const,
        revision: 0n,
        status: "active" as const,
        open: false,
        invokerId: null,
        focusableIds,
        focusedIndex: focusableIds.length > 0 ? 0 : -1,
      }),
    );
  }

  open(
    invokerId: string | null,
    focusableIds = this.snapshot.focusableIds,
  ): ControllerResult<DialogSnapshot> {
    if (invokerId !== null && invokerId.length === 0) {
      return failure(
        invalidInput("dialog.open", "empty invoker", "a non-empty invoker ID or null"),
      );
    }
    let ids: readonly string[];
    try {
      ids = validateIds(focusableIds);
    } catch (cause: unknown) {
      return failure(invalidInput("dialog.open", describeCause(cause), "bounded unique focus IDs"));
    }
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        open: true,
        invokerId,
        focusableIds: ids,
        focusedIndex: ids.length > 0 ? 0 : -1,
      }),
    );
  }

  close(): ControllerResult<DialogSnapshot> {
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        open: false,
      }),
    );
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<DialogSnapshot>> {
    const active = this.active("dialog.dispatch");
    if (!active.ok) return active;
    const command = dialogCommand(input);
    if (!command.ok) return command;
    if (command.value === "dialog.close") {
      const closed = this.close();
      if (!closed.ok) return closed;
      return success(
        Object.freeze({
          commandId: command.value,
          changed: true,
          activated: false,
          snapshot: closed.value,
        }),
      );
    }
    if (command.value === "dialog.cancel") {
      return success(
        Object.freeze({
          commandId: command.value,
          changed: false,
          activated: true,
          snapshot: this.snapshot,
        }),
      );
    }
    return success(
      Object.freeze({
        commandId: command.value,
        changed: false,
        activated: false,
        snapshot: this.snapshot,
      }),
    );
  }
}

function dialogCommand(
  input: ControllerInput,
): ControllerResult<"dialog.close" | "dialog.cancel" | "dialog.focus"> {
  if (input.kind === "command") {
    if (input.commandId === "dialog.close" || input.commandId === "dialog.cancel") {
      return success(input.commandId);
    }
    if (input.commandId === "dialog.focus") return success(input.commandId);
    return failure(invalidInput("dialog.command", input.commandId, "a dialog command"));
  }
  if (input.kind === "keyboard") {
    if (input.key === "Escape") return success("dialog.close");
    if (input.key === "Tab") return success("dialog.focus");
    return failure(invalidInput("dialog.keyboard", input.key, "Escape or Tab"));
  }
  if (input.gesture === "activate") return success("dialog.focus");
  return failure(invalidInput("dialog.pointer", input.gesture, "activate"));
}

function validateIds(ids: readonly string[]): readonly string[] {
  if (ids.length > MAX_CONTROLLER_ITEMS) throw new ControllerInputError("too many IDs");
  const normalized: string[] = [];
  for (const id of ids) {
    if (id.length === 0 || id.length > 256 || normalized.includes(id)) {
      throw new ControllerInputError("focus IDs must be non-empty and unique");
    }
    normalized.push(id);
  }
  return Object.freeze(normalized);
}

export interface TextInputSnapshot extends ControllerSnapshot {
  readonly kind: "text-input";
  readonly value: string;
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly focused: boolean;
  readonly maxLength: number;
}

export interface TextInputControllerOptions {
  readonly value?: string;
  readonly maxLength?: number;
}

export class TextInputController extends ControllerBase<TextInputSnapshot> {
  constructor(options: TextInputControllerOptions = {}) {
    const maxLength = options.maxLength ?? MAX_TEXT_LENGTH;
    if (!isFiniteInteger(maxLength) || maxLength < 1 || maxLength > MAX_TEXT_LENGTH) {
      throw new ControllerInputError(`maxLength must be between 1 and ${MAX_TEXT_LENGTH}`);
    }
    const value = options.value ?? "";
    if (value.length > maxLength) throw new ControllerInputError("initial text exceeds maxLength");
    super(
      Object.freeze({
        kind: "text-input" as const,
        revision: 0n,
        status: "active" as const,
        value,
        cursor: value.length,
        selectionStart: value.length,
        selectionEnd: value.length,
        focused: false,
        maxLength,
      }),
    );
  }

  setValue(value: string): ControllerResult<TextInputSnapshot> {
    if (value.length > this.snapshot.maxLength) {
      return failure(
        invalidInput("input.set-value", String(value.length), "text within maxLength"),
      );
    }
    return this.commit(this.nextTextState(value, value.length, false));
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    const active = this.active("input.dispatch");
    if (!active.ok) return active;
    const command = textCommand(input);
    if (!command.ok) return command;
    if (command.value.kind === "focus") {
      const focused = this.commit(
        Object.freeze({ ...this.snapshot, revision: this.nextRevision(), focused: true }),
      );
      if (!focused.ok) return focused;
      return success(
        Object.freeze({
          commandId: "input.focus",
          changed: true,
          activated: false,
          snapshot: focused.value,
        }),
      );
    }
    if (command.value.kind === "insert") {
      const inserted = this.insert(command.value.text);
      if (!inserted.ok) return inserted;
      return success(
        Object.freeze({
          commandId: "input.insert",
          changed: true,
          activated: false,
          snapshot: inserted.value,
        }),
      );
    }
    const next = this.edit(command.value.kind);
    if (!next.ok) return next;
    return success(
      Object.freeze({
        commandId: `input.${command.value.kind}`,
        changed: true,
        activated: false,
        snapshot: next.value,
      }),
    );
  }

  private insert(text: string): ControllerResult<TextInputSnapshot> {
    if (text.length === 0) return success(this.snapshot);
    const before = this.snapshot.value.slice(0, this.snapshot.selectionStart);
    const after = this.snapshot.value.slice(this.snapshot.selectionEnd);
    const value = `${before}${text}${after}`;
    if (value.length > this.snapshot.maxLength) {
      return failure(invalidInput("input.insert", String(value.length), "text within maxLength"));
    }
    return this.commit(this.nextTextState(value, before.length + text.length, true));
  }

  private edit(
    kind: "delete-backward" | "delete-forward" | "left" | "right" | "home" | "end",
  ): ControllerResult<TextInputSnapshot> {
    const { cursor, selectionStart, selectionEnd, value } = this.snapshot;
    if (kind === "left")
      return this.commit(this.nextTextState(value, Math.max(0, cursor - 1), true));
    if (kind === "right")
      return this.commit(this.nextTextState(value, Math.min(value.length, cursor + 1), true));
    if (kind === "home") return this.commit(this.nextTextState(value, 0, true));
    if (kind === "end") return this.commit(this.nextTextState(value, value.length, true));
    if (selectionStart !== selectionEnd) {
      const nextValue = `${value.slice(0, selectionStart)}${value.slice(selectionEnd)}`;
      return this.commit(this.nextTextState(nextValue, selectionStart, true));
    }
    if (kind === "delete-backward" && cursor > 0) {
      return this.commit(
        this.nextTextState(`${value.slice(0, cursor - 1)}${value.slice(cursor)}`, cursor - 1, true),
      );
    }
    if (kind === "delete-forward" && cursor < value.length) {
      return this.commit(
        this.nextTextState(`${value.slice(0, cursor)}${value.slice(cursor + 1)}`, cursor, true),
      );
    }
    return success(this.snapshot);
  }

  private nextTextState(value: string, cursor: number, focused: boolean): TextInputSnapshot {
    return Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      value,
      cursor,
      selectionStart: cursor,
      selectionEnd: cursor,
      focused,
    });
  }
}

type TextCommand =
  | Readonly<{ readonly kind: "focus" }>
  | Readonly<{ readonly kind: "insert"; readonly text: string }>
  | Readonly<{
      readonly kind: "delete-backward" | "delete-forward" | "left" | "right" | "home" | "end";
    }>;

function textCommand(input: ControllerInput): ControllerResult<TextCommand> {
  if (input.kind === "command") {
    if (input.commandId === "input.focus") return success({ kind: "focus" });
    if (input.commandId === "input.insert" && input.text !== undefined)
      return success({ kind: "insert", text: input.text });
    const commandIds: Readonly<Record<string, Exclude<TextCommand["kind"], "focus" | "insert">>> = {
      "input.delete-backward": "delete-backward",
      "input.delete-forward": "delete-forward",
      "input.left": "left",
      "input.right": "right",
      "input.home": "home",
      "input.end": "end",
    };
    const kind = commandIds[input.commandId];
    if (kind !== undefined) return success({ kind });
    return failure(invalidInput("input.command", input.commandId, "an input command"));
  }
  if (input.kind === "pointer") {
    if (input.gesture === "activate") return success({ kind: "focus" });
    return failure(invalidInput("input.pointer", input.gesture, "activate"));
  }
  if (input.key === "Backspace") return success({ kind: "delete-backward" });
  if (input.key === "Delete") return success({ kind: "delete-forward" });
  if (input.key === "ArrowLeft") return success({ kind: "left" });
  if (input.key === "ArrowRight") return success({ kind: "right" });
  if (input.key === "Home") return success({ kind: "home" });
  if (input.key === "End") return success({ kind: "end" });
  if ((input.modifiers ?? []).length === 0 && input.key.length === 1)
    return success({ kind: "insert", text: input.key });
  return failure(invalidInput("input.keyboard", input.key, "a supported editing key"));
}

export interface VirtualizationSnapshot extends ControllerSnapshot {
  readonly kind: "virtualization";
  readonly itemCount: number;
  readonly viewportSize: number;
  readonly overscan: number;
  readonly offset: number;
  readonly start: number;
  readonly end: number;
}

export interface VirtualizationControllerOptions {
  readonly itemCount: number;
  readonly viewportSize: number;
  readonly overscan?: number;
  readonly offset?: number;
}

export class VirtualizationController extends ControllerBase<VirtualizationSnapshot> {
  constructor(options: VirtualizationControllerOptions) {
    const itemCount = boundedCount(options.itemCount, "itemCount");
    const viewportSize = boundedCount(options.viewportSize, "viewportSize");
    const overscan = boundedCount(options.overscan ?? 2, "overscan");
    const offset = clampOffset(options.offset ?? 0, itemCount, viewportSize);
    super(
      Object.freeze({
        kind: "virtualization" as const,
        revision: 0n,
        status: "active" as const,
        itemCount,
        viewportSize,
        overscan,
        offset,
        start: Math.max(0, offset - overscan),
        end: Math.min(itemCount, offset + viewportSize + overscan),
      }),
    );
  }

  resize(viewportSize: number): ControllerResult<VirtualizationSnapshot> {
    if (!isFiniteInteger(viewportSize) || viewportSize < 1)
      return failure(
        invalidInput("virtualization.resize", String(viewportSize), "a positive viewport size"),
      );
    const offset = clampOffset(this.snapshot.offset, this.snapshot.itemCount, viewportSize);
    return this.commit(this.nextVirtualState(offset, viewportSize));
  }

  scrollTo(offset: number): ControllerResult<VirtualizationSnapshot> {
    if (!isFiniteInteger(offset))
      return failure(invalidInput("virtualization.scroll", String(offset), "an integer offset"));
    return this.commit(
      this.nextVirtualState(
        clampOffset(offset, this.snapshot.itemCount, this.snapshot.viewportSize),
        this.snapshot.viewportSize,
      ),
    );
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<VirtualizationSnapshot>> {
    const active = this.active("virtualization.dispatch");
    if (!active.ok) return active;
    const command = virtualizationCommand(input);
    if (!command.ok) return command;
    if (command.value.kind === "resize") {
      const resized = this.resize(command.value.value);
      if (!resized.ok) return resized;
      return success(
        Object.freeze({
          commandId: "virtualization.resize",
          changed: true,
          activated: false,
          snapshot: resized.value,
        }),
      );
    }
    const offset = clampOffset(
      this.snapshot.offset + command.value.delta,
      this.snapshot.itemCount,
      this.snapshot.viewportSize,
    );
    const scrolled = this.commit(this.nextVirtualState(offset, this.snapshot.viewportSize));
    if (!scrolled.ok) return scrolled;
    return success(
      Object.freeze({
        commandId: "virtualization.scroll",
        changed: offset !== this.snapshot.offset,
        activated: false,
        snapshot: scrolled.value,
      }),
    );
  }

  private nextVirtualState(offset: number, viewportSize: number): VirtualizationSnapshot {
    return Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      viewportSize,
      offset,
      start: Math.max(0, offset - this.snapshot.overscan),
      end: Math.min(this.snapshot.itemCount, offset + viewportSize + this.snapshot.overscan),
    });
  }
}

function boundedCount(value: number, label: string): number {
  if (!isFiniteInteger(value) || value < 0 || value > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`${label} must be a bounded non-negative integer`);
  }
  return value;
}

function clampOffset(offset: number, itemCount: number, viewportSize: number): number {
  return Math.min(Math.max(0, offset), Math.max(0, itemCount - viewportSize));
}

type VirtualizationCommand =
  | Readonly<{ readonly kind: "scroll"; readonly delta: number }>
  | Readonly<{ readonly kind: "resize"; readonly value: number }>;

function virtualizationCommand(input: ControllerInput): ControllerResult<VirtualizationCommand> {
  if (input.kind === "command") {
    if (input.commandId === "virtualization.scroll") {
      const amount = input.amount ?? 0;
      if (!isFiniteInteger(amount) || amount === 0)
        return failure(
          invalidInput("virtualization.command", String(amount), "a non-zero integer amount"),
        );
      return success({ kind: "scroll", delta: amount });
    }
    if (input.commandId === "virtualization.resize" && input.amount !== undefined) {
      return success({ kind: "resize", value: input.amount });
    }
    return failure(
      invalidInput("virtualization.command", input.commandId, "a virtualization command"),
    );
  }
  if (input.kind === "keyboard") {
    if (input.key === "ArrowDown") return success({ kind: "scroll", delta: 1 });
    if (input.key === "ArrowUp") return success({ kind: "scroll", delta: -1 });
    return failure(invalidInput("virtualization.keyboard", input.key, "an arrow key"));
  }
  if (input.gesture === "scroll") {
    const delta = input.delta ?? 0;
    if (!isFiniteInteger(delta) || delta === 0)
      return failure(
        invalidInput("virtualization.pointer", String(delta), "a non-zero integer delta"),
      );
    return success({ kind: "scroll", delta });
  }
  return failure(invalidInput("virtualization.pointer", input.gesture, "scroll"));
}

export function createSelectionController(
  options: SelectionControllerOptions,
): ControllerResult<SelectionController> {
  try {
    return success(new SelectionController(options));
  } catch (cause: unknown) {
    return failure(
      invalidInput("selection.create", describeCause(cause), "valid bounded selection options"),
    );
  }
}

export function createTextInputController(
  options: TextInputControllerOptions = {},
): ControllerResult<TextInputController> {
  try {
    return success(new TextInputController(options));
  } catch (cause: unknown) {
    return failure(
      invalidInput("input.create", describeCause(cause), "valid bounded input options"),
    );
  }
}

export function createVirtualizationController(
  options: VirtualizationControllerOptions,
): ControllerResult<VirtualizationController> {
  try {
    return success(new VirtualizationController(options));
  } catch (cause: unknown) {
    return failure(
      invalidInput(
        "virtualization.create",
        describeCause(cause),
        "valid bounded virtualization options",
      ),
    );
  }
}
