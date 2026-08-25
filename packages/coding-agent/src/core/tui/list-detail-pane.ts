import {
  type CancelClaim,
  type Component,
  type PointerPolicy,
  type RenderContext,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { Picker, type PickerItem, type PickerSelection, type PickerTheme } from "./picker.ts";
import type { ListDetailItem, ListDetailOptions, ListDetailSelection } from "./list-detail.ts";

type ListDetailSelectionTarget<Value> =
  | { readonly kind: "value"; readonly value: Value }
  | { readonly kind: "index"; readonly index: number }
  | { readonly kind: "default" };

function hasSelectedValue<Value>(
  options: ListDetailOptions<Value>,
): options is ListDetailOptions<Value> & {
  readonly selectedValue: Value;
  readonly selectedIndex?: never;
} {
  return Object.prototype.hasOwnProperty.call(options, "selectedValue");
}

function initialSelectionTarget<Value>(
  options: ListDetailOptions<Value>,
): ListDetailSelectionTarget<Value> {
  if (hasSelectedValue(options)) return { kind: "value", value: options.selectedValue };
  if (options.selectedIndex !== undefined) return { kind: "index", index: options.selectedIndex };
  return { kind: "default" };
}

function disposeComponent(component: Component): void {
  component.dispose?.();
}

function pickerFor<Value>(
  options: ListDetailOptions<Value>,
  items: readonly ListDetailItem<Value>[],
  target: ListDetailSelectionTarget<Value>,
  id: string,
  onSelectionChange: (selection: ListDetailSelection<Value>) => void,
  isCurrent?: () => boolean,
): Picker<Value> {
  const common = {
    items,
    onSelect: (selection: ListDetailSelection<Value>): void => {
      if (isCurrent?.() === false) return;
      options.onSelect?.(selection);
    },
    onCancel: (): void => {
      if (isCurrent?.() === false) return;
      options.onCancel();
    },
    onSelectionChange,
    layout: {
      ...options.listLayout,
      regionIdPrefix: options.listLayout?.regionIdPrefix ?? `${id}-item`,
    },
    ...(options.listTitle === undefined ? {} : { title: options.listTitle }),
    ...(options.listEmptyState === undefined ? {} : { emptyState: options.listEmptyState }),
    ...(options.listLegend === undefined ? {} : { legend: options.listLegend }),
    ...(options.listTheme === undefined ? {} : { theme: options.listTheme }),
    ...(options.maxVisibleRows === undefined ? {} : { maxVisibleRows: options.maxVisibleRows }),
  };

  if (target.kind === "value") return new Picker({ ...common, selectedValue: target.value });
  if (target.kind === "index") return new Picker({ ...common, selectedIndex: target.index });
  return new Picker(common);
}

export class ListPane<Value> implements Component {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;

  private readonly options: ListDetailOptions<Value>;
  private readonly id: string;
  private readonly onSelectionChange: (selection: ListDetailSelection<Value>) => void;
  private picker: Picker<Value>;
  private items: readonly ListDetailItem<Value>[];
  private selectedIdentity: { readonly value: Value } | undefined;
  private selectedIndex = 0;
  private pickerGeneration = 0;
  private disposed = false;

  constructor(
    options: ListDetailOptions<Value>,
    id: string,
    onSelectionChange: (selection: ListDetailSelection<Value>) => void,
  ) {
    this.options = options;
    this.id = id;
    this.onSelectionChange = onSelectionChange;
    this.items = [...options.items];
    this.picker = this.createPicker(initialSelectionTarget(options));
    this.captureSelection(this.picker.getSelection());

    const pointerPolicy = (): PointerPolicy => this.picker.inputLayer.pointerPolicy;
    const wantsKeyRelease = (): boolean => this.picker.inputLayer.wantsKeyRelease ?? false;
    const directPointer = (): boolean => this.picker.inputLayer.directPointer ?? false;
    const activeClaim = (): CancelClaim => this.picker.cancelClaim;
    this.inputLayer = {
      get pointerPolicy(): PointerPolicy {
        return pointerPolicy();
      },
      get wantsKeyRelease(): boolean {
        return wantsKeyRelease();
      },
      get directPointer(): boolean {
        return directPointer();
      },
      handleInput: (event): void => {
        if (!this.disposed) this.picker.inputLayer.handleInput(event);
      },
    };
    this.cancelClaim = {
      get rung() {
        const claim = activeClaim();
        return claim.isActive() ? claim.rung : "focused-layer";
      },
      isActive: (): boolean => !this.disposed && this.picker.cancelClaim.isActive(),
      settle: (gesture): void => {
        if (!this.disposed) this.picker.cancelClaim.settle(gesture);
      },
    };
  }

  getItems(): readonly ListDetailItem<Value>[] {
    return this.items;
  }

  getSelection(): ListDetailSelection<Value> | undefined {
    return this.picker.getSelection();
  }

  setItems(items: readonly ListDetailItem<Value>[]): ListDetailSelection<Value> | undefined {
    if (this.disposed) return this.getSelection();
    this.items = [...items];
    const selectedIdentity = this.selectedIdentity;
    const selectedIndex =
      selectedIdentity === undefined
        ? -1
        : this.items.findIndex((item) => Object.is(item.value, selectedIdentity.value));
    const target: ListDetailSelectionTarget<Value> =
      selectedIndex >= 0
        ? { kind: "index", index: selectedIndex }
        : {
            kind: "index",
            index: Math.min(this.selectedIndex, Math.max(0, this.items.length - 1)),
          };
    const previous = this.picker;
    const generation = ++this.pickerGeneration;
    this.picker = this.createPicker(target, generation);
    disposeComponent(previous);
    const selection = this.picker.getSelection();
    this.captureSelection(selection);
    return selection;
  }

  handleInput(data: string): void {
    if (!this.disposed) this.picker.handleInput(data);
  }

  render(width: number, context?: RenderContext): string[] {
    return this.picker.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.picker.renderViewport(width, rows, context);
  }

  invalidate(): void {
    if (!this.disposed) this.picker.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    disposeComponent(this.picker);
  }

  private createPicker(
    selection: ListDetailSelectionTarget<Value>,
    generation = this.pickerGeneration,
  ): Picker<Value> {
    return pickerFor(
      this.options,
      this.items,
      selection,
      this.id,
      (next): void => {
        if (this.disposed || generation !== this.pickerGeneration) return;
        this.captureSelection(next);
        this.onSelectionChange(next);
      },
      () => !this.disposed && generation === this.pickerGeneration,
    );
  }

  private captureSelection(selection: ListDetailSelection<Value> | undefined): void {
    if (selection === undefined) return;
    this.selectedIdentity = { value: selection.value };
    this.selectedIndex = selection.index;
  }
}

export type { PickerItem, PickerSelection, PickerTheme };
