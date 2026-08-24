import {
  ControllerBase,
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import { isWellFormedUtf16 } from "./text-input-commands.ts";
import { type TextInputController, type TextInputSnapshot } from "./text-input.ts";
import {
  MAX_EDITOR_COMPLETION_DETAIL_LENGTH,
  MAX_EDITOR_COMPLETION_ID_LENGTH,
  MAX_EDITOR_COMPLETION_ITEMS,
  MAX_EDITOR_COMPLETION_LABEL_LENGTH,
  MAX_EDITOR_REPLACEMENT_LENGTH,
} from "./editor-tool-limits.ts";

export interface EditorCompletionItem {
  readonly id: string;
  readonly label: string;
  readonly insertText?: string;
  readonly detail?: string;
  readonly disabled?: boolean;
}

export interface EditorCompletionSnapshot extends ControllerSnapshot {
  readonly kind: "editor-completion";
  readonly open: boolean;
  readonly items: readonly EditorCompletionItem[];
  readonly activeIndex: number;
  readonly loop: boolean;
}

export interface EditorCompletionControllerOptions {
  readonly items?: readonly EditorCompletionItem[];
  readonly loop?: boolean;
  readonly open?: boolean;
  readonly maxItems?: number;
}

export interface EditorCompletionRange {
  readonly start: number;
  readonly end: number;
}

export class EditorCompletionController extends ControllerBase<EditorCompletionSnapshot> {
  readonly #maxItems: number;

  constructor(options: EditorCompletionControllerOptions = {}) {
    const maxItems = validateCompletionLimit(options.maxItems ?? MAX_EDITOR_COMPLETION_ITEMS);
    const items = normalizeCompletionItems(options.items ?? [], maxItems);
    const loop = validateBoolean(options.loop ?? true, "loop");
    const open = validateBoolean(options.open ?? false, "open");
    super(
      Object.freeze({
        kind: "editor-completion" as const,
        revision: 0n,
        status: "active" as const,
        open,
        items,
        activeIndex: firstEnabledCompletion(items),
        loop,
      }),
    );
    this.#maxItems = maxItems;
  }

  setItems(items: readonly EditorCompletionItem[]): ControllerResult<EditorCompletionSnapshot> {
    const active = this.active("editor.completion.set-items");
    if (!active.ok) return active;
    let normalized: readonly EditorCompletionItem[];
    try {
      normalized = normalizeCompletionItems(items, this.#maxItems);
    } catch (cause: unknown) {
      return failure(
        invalidInput("editor.completion.set-items", describeCause(cause), "bounded unique items"),
      );
    }
    const previousId = this.snapshot.items[this.snapshot.activeIndex]?.id;
    const retained =
      previousId === undefined ? undefined : normalized.findIndex((item) => item.id === previousId);
    const activeIndex =
      retained !== undefined && retained >= 0 ? retained : firstEnabledCompletion(normalized);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        items: normalized,
        activeIndex,
      }),
    );
  }

  open(): ControllerResult<EditorCompletionSnapshot> {
    return this.setOpen(true);
  }

  close(): ControllerResult<EditorCompletionSnapshot> {
    return this.setOpen(false);
  }

  cancel(): ControllerResult<EditorCompletionSnapshot> {
    return this.close();
  }

  move(amount = 1): ControllerResult<EditorCompletionSnapshot> {
    const active = this.active("editor.completion.move");
    if (!active.ok) return active;
    if (!isFiniteInteger(amount) || Math.abs(amount) > MAX_EDITOR_COMPLETION_ITEMS) {
      return failure(
        invalidInput("editor.completion.move", String(amount), "a bounded integer step"),
      );
    }
    const enabled = enabledCompletionIndexes(this.snapshot.items);
    if (enabled.length === 0 || amount === 0) return success(this.snapshot);
    const currentPosition = Math.max(0, enabled.indexOf(this.snapshot.activeIndex));
    const targetPosition = moveCompletionIndex(
      currentPosition,
      amount,
      enabled.length,
      this.snapshot.loop,
    );
    return this.select(enabled[targetPosition] ?? enabled[0]);
  }

  select(index: number): ControllerResult<EditorCompletionSnapshot> {
    const active = this.active("editor.completion.select");
    if (!active.ok) return active;
    if (!isFiniteInteger(index) || index < 0 || index >= this.snapshot.items.length) {
      return failure(
        invalidInput("editor.completion.select", String(index), "an existing item index"),
      );
    }
    const item = this.snapshot.items[index];
    if (item === undefined || item.disabled === true) {
      return failure(
        invalidInput("editor.completion.select", String(index), "an enabled item index"),
      );
    }
    if (index === this.snapshot.activeIndex) return success(this.snapshot);
    return this.commit(
      Object.freeze({ ...this.snapshot, revision: this.nextRevision(), activeIndex: index }),
    );
  }

  accept(
    controller: TextInputController,
    range?: EditorCompletionRange,
  ): ControllerResult<TextInputSnapshot> {
    const active = this.active("editor.completion.accept");
    if (!active.ok) return active;
    if (!this.snapshot.open) {
      return failure(
        invalidInput("editor.completion.accept", "closed completion", "an open completion"),
      );
    }
    const item = this.snapshot.items[this.snapshot.activeIndex];
    if (item === undefined || item.disabled === true) {
      return failure(
        invalidInput("editor.completion.accept", "no enabled item", "an enabled item"),
      );
    }
    const insertion = item.insertText ?? item.label;
    const target = range ?? {
      start: controller.snapshot.selectionStart,
      end: controller.snapshot.selectionEnd,
    };
    const selected = controller.setSelection(target.start, target.end);
    if (!selected.ok) return selected;
    const inserted = controller.dispatch({
      kind: "command",
      commandId: "input.insert",
      text: insertion,
    });
    if (!inserted.ok) return failure(inserted.error);
    const closed = this.close();
    if (!closed.ok) return failure(closed.error);
    return success(inserted.value.snapshot);
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<EditorCompletionSnapshot>> {
    const active = this.active("editor.completion.dispatch");
    if (!active.ok) return active;
    const before = this.snapshot;
    if (input.kind === "command") {
      const result = this.dispatchCommand(input.commandId, input.index);
      if (!result.ok) return result;
      return completionDispatch(input.commandId, before, result.value, false);
    }
    if (input.kind === "keyboard") {
      let result: ControllerResult<EditorCompletionSnapshot>;
      let commandId: string;
      if (input.key === "Escape") {
        result = this.close();
        commandId = "editor.completion.close";
      } else if (input.key === "ArrowDown") {
        result = this.move(1);
        commandId = "editor.completion.next";
      } else if (input.key === "ArrowUp") {
        result = this.move(-1);
        commandId = "editor.completion.previous";
      } else if (input.key === "Enter") {
        result = success(this.snapshot);
        commandId = "editor.completion.accept";
      } else {
        return failure(
          invalidInput(
            "editor.completion.keyboard",
            input.key,
            "ArrowUp, ArrowDown, Enter, or Escape",
          ),
        );
      }
      if (!result.ok) return result;
      return completionDispatch(commandId, before, result.value, commandId.endsWith("accept"));
    }
    if (input.gesture === "activate") {
      if (input.index === undefined) {
        return completionDispatch("editor.completion.accept", before, this.snapshot, true);
      }
      const result = this.select(input.index);
      if (!result.ok) return result;
      return completionDispatch("editor.completion.select", before, result.value, false);
    }
    return failure(
      invalidInput("editor.completion.pointer", input.gesture, "activate with an item index"),
    );
  }

  private setOpen(open: boolean): ControllerResult<EditorCompletionSnapshot> {
    const active = this.active("editor.completion.set-open");
    if (!active.ok) return active;
    if (open === this.snapshot.open) return success(this.snapshot);
    return this.commit(Object.freeze({ ...this.snapshot, revision: this.nextRevision(), open }));
  }

  private dispatchCommand(
    commandId: string,
    index: number | undefined,
  ): ControllerResult<EditorCompletionSnapshot> {
    switch (commandId) {
      case "editor.completion.open":
        return this.open();
      case "editor.completion.close":
      case "editor.completion.cancel":
        return this.close();
      case "editor.completion.toggle":
        return this.setOpen(!this.snapshot.open);
      case "editor.completion.next":
        return this.move(1);
      case "editor.completion.previous":
        return this.move(-1);
      case "editor.completion.select":
        return index === undefined
          ? failure(invalidInput(commandId, "missing index", "an existing item index"))
          : this.select(index);
      case "editor.completion.accept":
        return success(this.snapshot);
      default:
        return failure(
          invalidInput("editor.completion.command", commandId, "an editor completion command"),
        );
    }
  }
}

function completionDispatch(
  commandId: string,
  before: EditorCompletionSnapshot,
  snapshot: EditorCompletionSnapshot,
  activated: boolean,
): ControllerResult<ControllerDispatch<EditorCompletionSnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot.revision !== before.revision,
      activated,
      snapshot,
    }),
  );
}

function validateCompletionLimit(value: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_EDITOR_COMPLETION_ITEMS) {
    throw new ControllerInputError(`maxItems must be between 1 and ${MAX_EDITOR_COMPLETION_ITEMS}`);
  }
  return value;
}

function validateBoolean(value: boolean, name: string): boolean {
  if (typeof value !== "boolean") throw new ControllerInputError(`${name} must be boolean`);
  return value;
}

function normalizeCompletionItems(
  items: readonly EditorCompletionItem[],
  maxItems: number,
): readonly EditorCompletionItem[] {
  const candidate: unknown = items;
  if (!Array.isArray(candidate) || items.length > maxItems) {
    throw new ControllerInputError(`at most ${maxItems} completion items are supported`);
  }
  const seen = new Set<string>();
  const normalized: EditorCompletionItem[] = [];
  for (const item of items) {
    if (
      item === null ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      item.id.length === 0 ||
      item.id.length > MAX_EDITOR_COMPLETION_ID_LENGTH ||
      seen.has(item.id)
    ) {
      throw new ControllerInputError("completion item IDs must be bounded, non-empty, and unique");
    }
    if (
      typeof item.label !== "string" ||
      item.label.length === 0 ||
      item.label.length > MAX_EDITOR_COMPLETION_LABEL_LENGTH
    ) {
      throw new ControllerInputError("completion item labels must be bounded and non-empty");
    }
    if (item.insertText !== undefined && typeof item.insertText !== "string") {
      throw new ControllerInputError("completion insert text must be text");
    }
    if (item.insertText !== undefined && item.insertText.length > MAX_EDITOR_REPLACEMENT_LENGTH) {
      throw new ControllerInputError("completion insert text must be bounded");
    }
    if (item.detail !== undefined && typeof item.detail !== "string") {
      throw new ControllerInputError("completion details must be text");
    }
    if (item.detail !== undefined && item.detail.length > MAX_EDITOR_COMPLETION_DETAIL_LENGTH) {
      throw new ControllerInputError("completion details must be bounded");
    }
    if (item.insertText !== undefined && !isWellFormedUtf16(item.insertText)) {
      throw new ControllerInputError("completion insert text must be well-formed UTF-16");
    }
    if (item.disabled !== undefined && typeof item.disabled !== "boolean") {
      throw new ControllerInputError("completion disabled state must be boolean");
    }
    seen.add(item.id);
    normalized.push(
      Object.freeze({
        id: item.id,
        label: item.label,
        ...(item.insertText === undefined ? {} : { insertText: item.insertText }),
        ...(item.detail === undefined ? {} : { detail: item.detail }),
        ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
      }),
    );
  }
  return Object.freeze(normalized);
}

function firstEnabledCompletion(items: readonly EditorCompletionItem[]): number {
  return items.findIndex((item) => item.disabled !== true);
}

function enabledCompletionIndexes(items: readonly EditorCompletionItem[]): readonly number[] {
  return Object.freeze(
    items.reduce<number[]>((indexes, item, index) => {
      if (item.disabled !== true) indexes.push(index);
      return indexes;
    }, []),
  );
}

function moveCompletionIndex(
  current: number,
  amount: number,
  length: number,
  loop: boolean,
): number {
  const next = current + amount;
  if (loop) return ((next % length) + length) % length;
  return Math.max(0, Math.min(length - 1, next));
}
