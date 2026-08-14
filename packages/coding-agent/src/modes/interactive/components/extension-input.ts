/**
 * Simple text input component for extensions.
 */

import {
  type CancelClaim,
  Container,
  type Focusable,
  type PointerPolicy,
  type RenderContext,
  type TuiInputLayer,
  type TUI,
} from "@synthryn/sypi-tui";
import {
  FocusScope,
  Form,
  modalComponent,
  type ModalComponent,
  type TextFormField,
} from "../../../core/tui/index.ts";
import { theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";

const MODAL_THEME = {
  fg: (color: Parameters<typeof theme.fg>[0], text: string): string => theme.fg(color, text),
  bg: (color: Parameters<typeof theme.bg>[0], text: string): string => theme.bg(color, text),
  bold: (text: string): string => theme.bold(text),
  surface: (color: Parameters<typeof theme.surface>[0], text: string, width?: number): string =>
    theme.surface(color, text, width),
};

export interface ExtensionInputOptions {
  tui?: TUI;
  timeout?: number;
  initialValue?: string;
  initialCursor?: "start" | "end";
}

type ExtensionInputFields = readonly [TextFormField<"value">];

export class ExtensionInputComponent extends Container implements Focusable {
  private readonly form: Form<ExtensionInputFields>;
  private readonly focusScope: FocusScope;
  private modal: ModalComponent;
  private countdown: CountdownTimer | undefined;
  private displayTitle: string;
  private disposed = false;

  get focused(): boolean {
    return this.focusScope.focused;
  }

  set focused(value: boolean) {
    this.focusScope.focused = value;
  }

  get cancelClaim(): CancelClaim | undefined {
    return this.modal.cancelClaim;
  }

  get inputLayer(): TuiInputLayer | undefined {
    return this.modal.inputLayer;
  }

  get pointerPolicy(): PointerPolicy | undefined {
    return this.modal.pointerPolicy;
  }

  constructor(
    title: string,
    placeholder: string | undefined,
    onSubmit: (value: string) => void,
    onCancel: () => void,
    opts?: ExtensionInputOptions,
  ) {
    super();
    this.displayTitle = title;
    const field: TextFormField<"value"> = {
      kind: "text",
      key: "value",
      label: "value",
      initialValue: opts?.initialValue ?? "",
      ...(opts?.initialCursor === undefined ? {} : { initialCursor: opts.initialCursor }),
      ...(placeholder === undefined || placeholder === ""
        ? {}
        : { placeholder, description: placeholder }),
    };
    this.form = new Form({
      fields: [field],
      requestRender: (): void => opts?.tui?.requestRender(),
      onSubmit: (values): void => onSubmit(values.value),
      onCancel,
    });
    this.focusScope = new FocusScope([this.form], { childOwnership: "owned" });
    this.modal = this.createModal();

    if (opts?.timeout && opts.timeout > 0 && opts.tui) {
      this.countdown = new CountdownTimer(
        opts.timeout,
        opts.tui,
        (seconds) => {
          this.displayTitle = `${title} (${seconds}s)`;
          this.modal = this.createModal();
        },
        onCancel,
      );
    }
  }

  handleInput(keyData: string): void {
    this.modal.handleInput?.(keyData);
  }

  override render(width: number, context?: RenderContext): string[] {
    return this.modal.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.modal.renderViewport(width, rows, context);
  }

  override invalidate(): void {
    this.modal.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.countdown?.dispose();
    this.countdown = undefined;
    this.modal.dispose?.();
  }

  private createModal(): ModalComponent {
    return modalComponent(this.focusScope, {
      title: this.displayTitle,
      theme: MODAL_THEME,
      size: "normal",
    });
  }
}
