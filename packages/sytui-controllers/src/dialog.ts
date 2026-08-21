import {
  ControllerBase,
  ControllerInputError,
  describeCause,
  failure,
  invalidInput,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";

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
