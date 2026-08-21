import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";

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
