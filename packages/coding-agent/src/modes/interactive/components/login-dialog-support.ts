import {
  type CancelClaim,
  type Component,
  type Focusable,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  Text,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import type { TextFormField } from "../../../core/tui/index.ts";
import { modalBodyRows } from "../../../core/tui/overlay.ts";
import { theme } from "../theme/theme.ts";

const CONTROL_CHARACTERS = /\p{Cc}/gu;

export const MODAL_THEME = {
  fg: (color: Parameters<typeof theme.fg>[0], text: string): string => theme.fg(color, text),
  bg: (color: Parameters<typeof theme.bg>[0], text: string): string => theme.bg(color, text),
  bold: (text: string): string => theme.bold(text),
  surface: (color: Parameters<typeof theme.surface>[0], text: string, width?: number): string =>
    theme.surface(color, text, width),
};

export function withoutControlCharacters(value: string): string {
  return value.replace(CONTROL_CHARACTERS, "");
}

export function hyperlink(target: string, label: string): string {
  return `\x1b]8;;${withoutControlCharacters(target)}\x07${withoutControlCharacters(label)}\x1b]8;;\x07`;
}

export interface AuthUrlActions {
  canDragCopy(): boolean;
  copy(): Promise<boolean>;
  dismiss(): void;
  open(): Promise<void>;
  requestRender(): void;
}

export type LoginInputFields = readonly [TextFormField<"value">];

interface LoginDialogBodyHost {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;
  setFocused(focused: boolean): void;
  render(width: number, rows: number, context?: RenderContext): string[];
  invalidate(): void;
  dispose(): void;
}

export class LoginDialogBody implements Component, Focusable {
  private readonly host: LoginDialogBodyHost;
  private hasFocus = false;

  constructor(host: LoginDialogBodyHost) {
    this.host = host;
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    this.host.setFocused(value);
  }

  get cancelClaim(): CancelClaim {
    return this.host.cancelClaim;
  }

  get inputLayer(): TuiInputLayer {
    return this.host.inputLayer;
  }

  get pointerPolicy(): PointerPolicy {
    return this.host.inputLayer.pointerPolicy;
  }

  render(width: number, context?: RenderContext): string[] {
    return this.host.render(width, modalBodyRows("large"), context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.host.render(width, rows, context);
  }

  invalidate(): void {
    this.host.invalidate();
  }

  dispose(): void {
    this.host.dispose();
  }
}

export class AuthUrlText extends Text {
  private readonly url: string;
  private readonly actions: AuthUrlActions;
  private pressAnchor: { readonly column: number; readonly row: number } | undefined;
  private pressCopyMode = false;
  private pressDismissesSelection = false;
  private selectionStarted = false;
  private selected = false;

  constructor(url: string, actions: AuthUrlActions) {
    super("", 1, 0);
    this.url = url;
    this.actions = actions;
  }

  override render(width: number, context?: RenderContext): string[] {
    const link = theme.fg("accent", theme.underline(hyperlink(this.url, this.url)));
    this.setText(this.selected ? `\x1b[7m${link}\x1b[27m` : link);
    const lines = super.render(width);
    if (lines.length > 0) {
      const dragCopy = this.actions.canDragCopy();
      context?.publish({
        id: "login-auth-url",
        column: Math.min(1, Math.max(0, width - 1)),
        row: 0,
        width: Math.max(1, width - 2),
        height: lines.length,
        clickOnly: true,
        captureKey: "login-auth-url",
        ...(dragCopy ? { supportsDrag: true, textSelectionSurface: true } : {}),
        handlePointer: (intent) => this.handlePointer(intent),
      });
    }
    return lines;
  }

  private handlePointer(intent: PointerIntent): void {
    switch (intent.kind) {
      case "activate":
        if (!this.actions.canDragCopy()) {
          if (intent.copyMode !== true) void this.actions.open();
          return;
        }
        this.pressAnchor = { column: intent.column, row: intent.row };
        this.pressCopyMode = intent.copyMode === true;
        this.pressDismissesSelection = this.selected;
        this.selectionStarted = false;
        if (this.selected) {
          this.selected = false;
          this.actions.requestRender();
        }
        return;
      case "drag":
        if (intent.phase === "move") this.extendSelection(intent.column, intent.row);
        else this.finishSelection(intent.column, intent.row);
        return;
      case "dismiss":
        this.actions.dismiss();
        return;
      case "hover":
      case "scroll":
        return;
    }
  }

  private extendSelection(column: number, row: number): void {
    const anchor = this.pressAnchor;
    if (anchor === undefined) return;
    if (
      !this.selectionStarted &&
      Math.abs(column - anchor.column) + Math.abs(row - anchor.row) < 1
    ) {
      return;
    }
    this.selectionStarted = true;
    if (!this.selected) {
      this.selected = true;
      this.actions.requestRender();
    }
  }

  private finishSelection(column: number, row: number): void {
    const anchor = this.pressAnchor;
    const dragged =
      anchor !== undefined &&
      (this.selectionStarted || Math.abs(column - anchor.column) + Math.abs(row - anchor.row) >= 1);
    const copyMode = this.pressCopyMode;
    const suppressOpen = this.pressDismissesSelection;
    this.pressAnchor = undefined;
    this.pressCopyMode = false;
    this.pressDismissesSelection = false;
    this.selectionStarted = false;

    if (dragged) {
      this.selected = true;
      this.actions.requestRender();
      void this.copySelection();
      return;
    }
    if (anchor !== undefined && !copyMode && !suppressOpen) void this.actions.open();
  }

  private async copySelection(): Promise<void> {
    const copied = await this.actions.copy();
    if (!copied) {
      this.selected = false;
      this.actions.requestRender();
    }
  }
}
