import {
  failure,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import {
  MenuController,
  type SelectionControllerOptions,
  type SelectionSnapshot,
} from "./selection.ts";

export interface ContextMenuSnapshot extends SelectionSnapshot {
  readonly open: boolean;
}

export interface ContextMenuControllerOptions extends SelectionControllerOptions {
  readonly open?: boolean;
}

/** Selection state with explicit open/close commands for context-menu hosts. */
export class ContextMenuController extends MenuController {
  #open: boolean;

  constructor(options: ContextMenuControllerOptions) {
    super(options);
    this.#open = options.open ?? false;
  }

  override get snapshot(): ContextMenuSnapshot {
    return Object.freeze({ ...super.snapshot, open: this.#open });
  }

  setOpen(open: boolean): ControllerResult<ContextMenuSnapshot> {
    const result = this.dispatch({
      kind: "command",
      commandId: open ? "context-menu.open" : "context-menu.close",
    });
    if (!result.ok) return failure(result.error);
    return success(result.value.snapshot);
  }

  override dispatch(
    input: ControllerInput,
  ): ControllerResult<ControllerDispatch<ContextMenuSnapshot>> {
    if (input.kind === "command") {
      switch (input.commandId) {
        case "context-menu.open":
          return this.updateOpen(true, input.commandId);
        case "context-menu.close":
          return this.updateOpen(false, input.commandId);
        case "context-menu.toggle":
          return this.updateOpen(!this.#open, input.commandId);
        case "context-menu.select":
        case "selection.select":
          return this.selectAndClose(input);
        default:
          break;
      }
    }
    if (input.kind === "pointer" && input.index === undefined) {
      if (input.gesture === "context") {
        return this.updateOpen(true, "context-menu.open");
      }
      if (input.gesture === "activate") {
        return this.updateOpen(!this.#open, "context-menu.toggle");
      }
    }
    if (input.kind === "keyboard") {
      if (input.key === "Escape") return this.updateOpen(false, "context-menu.close");
      if (
        input.key === "ContextMenu" ||
        (input.key === "F10" && input.modifiers?.includes("shift"))
      ) {
        return this.updateOpen(true, "context-menu.open");
      }
    }
    if (input.kind === "pointer" && input.gesture === "activate") {
      return this.selectAndClose(input);
    }
    return this.mapSelection(super.dispatch(input));
  }

  private selectAndClose(
    input: Extract<ControllerInput, { readonly kind: "pointer" | "command" }>,
  ): ControllerResult<ControllerDispatch<ContextMenuSnapshot>> {
    const index = input.index;
    const commandId = input.kind === "command" ? input.commandId : undefined;
    if (index === undefined || !isFiniteInteger(index)) {
      return this.mapSelection(
        super.dispatch({ kind: "command", commandId: "selection.select", index: -1 }),
        commandId,
      );
    }
    const item = this.snapshot.items[index];
    if (item === undefined || item.disabled === true) {
      return this.mapSelection(
        super.dispatch({ kind: "command", commandId: "selection.select", index }),
        commandId,
      );
    }
    const wasOpen = this.#open;
    this.#open = false;
    const result = super.dispatch({ kind: "command", commandId: "selection.select", index });
    if (!result.ok) this.#open = wasOpen;
    return this.mapSelection(result, commandId);
  }

  private updateOpen(
    open: boolean,
    commandId: string,
  ): ControllerResult<ControllerDispatch<ContextMenuSnapshot>> {
    if (open === this.#open) {
      return success(
        Object.freeze({
          commandId,
          changed: false,
          activated: false,
          snapshot: this.snapshot,
        }),
      );
    }
    this.#open = open;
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

  private mapSelection(
    result: ControllerResult<ControllerDispatch<SelectionSnapshot>>,
    commandId?: string,
  ): ControllerResult<ControllerDispatch<ContextMenuSnapshot>> {
    if (!result.ok) return failure(result.error);
    return success(
      Object.freeze({
        ...result.value,
        ...(commandId === undefined ? {} : { commandId }),
        snapshot: this.snapshot,
      }),
    );
  }
}
