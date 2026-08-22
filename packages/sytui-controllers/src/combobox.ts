import {
  MAX_TEXT_LENGTH,
  failure,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerItem,
  type ControllerResult,
} from "./shared.ts";
import {
  SelectionController,
  type SelectionControllerOptions,
  type SelectionSnapshot,
} from "./selection.ts";

export interface ComboboxSnapshot extends SelectionSnapshot {
  readonly query: string;
  readonly open: boolean;
}

export interface ComboboxControllerOptions extends SelectionControllerOptions {
  readonly query?: string;
  readonly open?: boolean;
}

/**
 * Selection state with a bounded query and lifecycle state for combobox
 * surfaces. Filtering remains application-owned; the controller only owns
 * the query and the active option so it can be reused by any view.
 */
export class ComboboxController extends SelectionController {
  #query: string;
  #open: boolean;

  constructor(options: ComboboxControllerOptions) {
    super(options);
    this.#query = normalizeQuery(options.query ?? "");
    this.#open = options.open ?? false;
  }

  override get snapshot(): ComboboxSnapshot {
    return Object.freeze({
      ...super.snapshot,
      query: this.#query,
      open: this.#open,
    });
  }

  override setItems(items: readonly ControllerItem[]): ControllerResult<ComboboxSnapshot> {
    const result = super.setItems(items);
    if (!result.ok) return failure(result.error);
    return success(this.snapshot);
  }

  setQuery(query: string): ControllerResult<ComboboxSnapshot> {
    const result = this.dispatch({ kind: "command", commandId: "combobox.input", text: query });
    if (!result.ok) return failure(result.error);
    return success(result.value.snapshot);
  }

  setOpen(open: boolean): ControllerResult<ComboboxSnapshot> {
    const result = this.dispatch({
      kind: "command",
      commandId: open ? "combobox.open" : "combobox.close",
    });
    if (!result.ok) return failure(result.error);
    return success(result.value.snapshot);
  }

  override dispatch(
    input: ControllerInput,
  ): ControllerResult<ControllerDispatch<ComboboxSnapshot>> {
    if (input.kind === "command") {
      switch (input.commandId) {
        case "combobox.input":
        case "combobox.query":
          return this.updateQuery(input.text ?? "", input.commandId);
        case "combobox.clear":
          return this.updateQuery("", input.commandId);
        case "combobox.open":
          return this.updateOpen(true, input.commandId);
        case "combobox.close":
          return this.updateOpen(false, input.commandId);
        case "combobox.toggle":
          return this.updateOpen(!this.#open, input.commandId);
        case "combobox.select":
          return this.selectAndClose(input);
        default:
          break;
      }
    }

    if (input.kind === "keyboard") {
      if (input.key === "Escape") return this.updateOpen(false, "combobox.close");
      if ((input.key === "Enter" || input.key === " ") && !this.#open) {
        return this.updateOpen(true, "combobox.open");
      }
      if ((input.key === "ArrowDown" || input.key === "ArrowUp") && !this.#open) {
        const opened = this.updateOpen(true, "combobox.open");
        if (!opened.ok) return opened;
      }
    }

    if (input.kind === "pointer" && input.index === undefined) {
      if (input.gesture === "activate" || input.gesture === "context") {
        return this.updateOpen(!this.#open, this.#open ? "combobox.close" : "combobox.open");
      }
    }

    if (
      (input.kind === "pointer" && input.gesture === "activate") ||
      (input.kind === "command" && input.commandId === "selection.select")
    ) {
      return this.selectAndClose(input);
    }

    return this.mapSelection(super.dispatch(input));
  }

  private selectAndClose(
    input: Extract<ControllerInput, { readonly kind: "pointer" | "command" }>,
  ): ControllerResult<ControllerDispatch<ComboboxSnapshot>> {
    const index = input.index;
    if (index === undefined || !isFiniteInteger(index)) {
      return this.mapSelection(
        super.dispatch({ kind: "command", commandId: "selection.select", index: -1 }),
        input.kind === "command" ? input.commandId : undefined,
      );
    }
    const item = this.snapshot.items[index];
    if (item === undefined || item.disabled === true) {
      return this.mapSelection(
        super.dispatch({ kind: "command", commandId: "selection.select", index }),
        input.kind === "command" ? input.commandId : undefined,
      );
    }
    const wasOpen = this.#open;
    this.#open = false;
    const result = super.dispatch({ kind: "command", commandId: "selection.select", index });
    if (!result.ok) this.#open = wasOpen;
    return this.mapSelection(result, input.kind === "command" ? input.commandId : undefined);
  }

  private updateQuery(
    query: string,
    commandId: string,
  ): ControllerResult<ControllerDispatch<ComboboxSnapshot>> {
    const next = normalizeQuery(query);
    if (next === this.#query) return this.unchanged(commandId);
    this.#query = next;
    return this.commitState(commandId);
  }

  private updateOpen(
    open: boolean,
    commandId: string,
  ): ControllerResult<ControllerDispatch<ComboboxSnapshot>> {
    if (open === this.#open) return this.unchanged(commandId);
    this.#open = open;
    return this.commitState(commandId);
  }

  private commitState(commandId: string): ControllerResult<ControllerDispatch<ComboboxSnapshot>> {
    const previousRevision = this.snapshot.revision;
    const committed = this.commitSelectionSnapshot();
    if (!committed.ok) return failure(committed.error);
    return success(
      Object.freeze({
        commandId,
        changed: committed.value.revision !== previousRevision,
        activated: false,
        snapshot: this.snapshot,
      }),
    );
  }

  private unchanged(commandId: string): ControllerResult<ControllerDispatch<ComboboxSnapshot>> {
    return success(
      Object.freeze({
        commandId,
        changed: false,
        activated: false,
        snapshot: this.snapshot,
      }),
    );
  }

  private mapSelection(
    result: ControllerResult<ControllerDispatch<SelectionSnapshot>>,
    commandId?: string,
  ): ControllerResult<ControllerDispatch<ComboboxSnapshot>> {
    if (!result.ok) return failure(result.error);
    return success(
      Object.freeze({
        ...result.value,
        commandId: commandId ?? result.value.commandId,
        snapshot: this.snapshot,
      }),
    );
  }
}

function normalizeQuery(value: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ");
  if (normalized.length <= MAX_TEXT_LENGTH) return normalized;
  return Array.from(normalized).slice(0, MAX_TEXT_LENGTH).join("");
}
