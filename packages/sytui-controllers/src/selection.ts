import {
  ControllerBase,
  describeCause,
  failure,
  initialIndex,
  invalidInput,
  isFiniteInteger,
  selectedIndexList,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerItem,
  type ControllerResult,
  type ControllerSnapshot,
  validateItems,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";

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
      const activeIndex = nearestEnabledIndex(normalized, this.snapshot.activeIndex);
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
    const enabled = enabledIndices(this.snapshot.items);
    if (enabled.length === 0) {
      return failure(invalidInput("selection.move", "empty", "a non-empty enabled item list"));
    }
    if (command.kind === "select") {
      if (
        command.index < 0 ||
        command.index >= this.snapshot.items.length ||
        this.snapshot.items[command.index]?.disabled === true
      ) {
        return failure(
          invalidInput("selection.select", String(command.index), "an existing enabled item index"),
        );
      }
      return success(command.index);
    }
    if (command.kind === "first") return success(enabled[0] ?? -1);
    if (command.kind === "last") return success(enabled.at(-1) ?? -1);
    const current = enabled.indexOf(this.snapshot.activeIndex);
    const currentPosition = current < 0 ? (command.delta > 0 ? -1 : enabled.length) : current;
    const candidate = currentPosition + command.delta;
    if (this.snapshot.loop) {
      const wrapped = (candidate + enabled.length) % enabled.length;
      return success(enabled[wrapped] ?? -1);
    }
    return success(enabled[Math.min(Math.max(candidate, 0), enabled.length - 1)] ?? -1);
  }

  /**
   * Publishes an unchanged selection snapshot for controllers that add
   * lifecycle state while reusing the selection state machine.
   */
  protected commitSelectionSnapshot(): ControllerResult<SelectionSnapshot> {
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
      }),
    );
  }
}

function enabledIndices(items: readonly ControllerItem[]): readonly number[] {
  const indices: number[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (items[index]?.disabled !== true) indices.push(index);
  }
  return indices;
}

function nearestEnabledIndex(items: readonly ControllerItem[], requested: number): number {
  if (items.length === 0) return -1;
  if (requested >= 0 && requested < items.length && items[requested]?.disabled !== true) {
    return requested;
  }
  return items.findIndex((item) => item.disabled !== true);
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

export class TabsController extends SelectionController {
  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<SelectionSnapshot>> {
    if (input.kind === "keyboard") {
      if (input.key === "ArrowLeft") {
        return super.dispatch({ ...input, key: "ArrowUp" });
      }
      if (input.key === "ArrowRight") {
        return super.dispatch({ ...input, key: "ArrowDown" });
      }
    }
    return super.dispatch(input);
  }
}
export class ListController extends SelectionController {}
export class MenuController extends SelectionController {}
export class TableController extends SelectionController {}
