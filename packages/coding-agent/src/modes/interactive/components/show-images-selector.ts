import {
  type CancelClaim,
  type Component,
  type PointerPolicy,
  type RenderContext,
  type SelectListLayoutOptions,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import {
  COMMIT_BINDING,
  CURSOR_BINDING,
  DISMISS_BINDING,
  type Binding,
} from "../../../core/tui/list-surface-event.ts";
import { legend } from "../../../core/tui/legend.ts";
import { modalComponent, type ModalComponent } from "../../../core/tui/modal.ts";
import { Picker } from "../../../core/tui/picker.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";

const SHOW_IMAGES_SELECT_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
  regionIdPrefix: "select-item",
};
const SHOW_IMAGES_BINDINGS = [
  CURSOR_BINDING,
  { ...COMMIT_BINDING, action: "select" },
  DISMISS_BINDING,
] satisfies readonly Binding[];

/** Image display choice using the shared picker and modal chrome. */
export class ShowImagesSelectorComponent implements Component {
  private readonly picker: Picker<boolean>;
  private readonly modal: ModalComponent;

  constructor(currentValue: boolean, onSelect: (show: boolean) => void, onCancel: () => void) {
    this.picker = new Picker<boolean>({
      items: [
        { value: true, label: "yes", description: "show images inline in terminal" },
        { value: false, label: "no", description: "show text placeholder instead" },
      ],
      selectedValue: currentValue,
      theme: getSelectListTheme(),
      layout: SHOW_IMAGES_SELECT_LIST_LAYOUT,
      maxVisibleRows: 2,
      legend: false,
      onSelect: ({ value }): void => onSelect(value),
      onCancel,
    });
    this.modal = modalComponent(this.picker, {
      title: "image display",
      theme: {
        fg: (color, text) => theme.fg(color, text),
        bg: (color, text) => theme.bg(color, text),
        bold: (text) => theme.bold(text),
        surface: (color, text, width) => theme.surface(color, text, width),
      },
      size: "normal",
      legend: legend({
        bindings: SHOW_IMAGES_BINDINGS,
        style: (text) => theme.fg("dim", text),
      }),
    });
  }

  get cancelClaim(): CancelClaim {
    return this.picker.cancelClaim;
  }

  get inputLayer(): TuiInputLayer {
    return this.picker.inputLayer;
  }

  get pointerPolicy(): PointerPolicy {
    return this.picker.pointerPolicy;
  }

  getSelectList(): Picker<boolean> {
    return this.picker;
  }

  render(width: number, context?: RenderContext): string[] {
    return this.modal.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.modal.renderViewport(width, rows, context);
  }

  handleInput(data: string): void {
    this.modal.handleInput?.(data);
  }

  invalidate(): void {
    this.modal.invalidate();
  }

  dispose(): void {
    this.modal.dispose?.();
  }
}
