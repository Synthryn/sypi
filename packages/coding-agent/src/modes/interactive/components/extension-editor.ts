/**
 * Multi-line editor component for extensions.
 * Supports Ctrl+G for external editor.
 */

import {
  Container,
  Editor,
  type Component,
  type EditorOptions,
  type Focusable,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  Spacer,
  Text,
  type TUI,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import { editInExternalEditor } from "../external-editor.ts";
import { getEditorTheme, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint } from "./keybinding-hints.ts";

interface EditorHintAction {
  readonly id: "submit" | "cancel";
  readonly text: string;
  readonly onActivate: () => void;
}

interface EditorHintPlacement {
  readonly action: EditorHintAction;
  readonly row: number;
  readonly column: number;
  readonly width: number;
}

/** Keyboard hints for the editor also expose the actions to a mouse. */
class EditorActionHint implements Component {
  private readonly actions: readonly [EditorHintAction, EditorHintAction];
  private readonly newlineText: string;
  private readonly externalText: string | undefined;

  constructor(
    onSubmit: () => void,
    onCancel: () => void,
    newlineText: string,
    externalText: string | undefined,
  ) {
    this.actions = [
      {
        id: "submit",
        text: keyHint("tui.select.confirm", "click submit"),
        onActivate: onSubmit,
      },
      {
        id: "cancel",
        text: keyHint("tui.select.cancel", "click cancel"),
        onActivate: onCancel,
      },
    ];
    this.newlineText = newlineText;
    this.externalText = externalText;
  }

  render(width: number, context?: RenderContext): string[] {
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const contentWidth = Math.max(1, columns - 2);
    const segments = [
      this.actions[0],
      { id: undefined, text: this.newlineText },
      this.actions[1],
      ...(this.externalText === undefined ? [] : [{ id: undefined, text: this.externalText }]),
    ];
    const lines: string[] = [];
    const placements: EditorHintPlacement[] = [];
    let line = "";
    let lineWidth = 0;
    let row = 0;

    const flush = (): void => {
      if (line === "") return;
      lines.push(line);
      line = "";
      lineWidth = 0;
      row += 1;
    };

    for (const segment of segments) {
      const rendered = truncateToWidth(segment.text, contentWidth, "…");
      const segmentWidth = Math.max(1, visibleWidth(rendered));
      const separatorWidth = line === "" ? 0 : 2;
      if (line !== "" && lineWidth + separatorWidth + segmentWidth > contentWidth) {
        flush();
      }
      const column = lineWidth + (line === "" ? 0 : 2);
      if (line !== "") line += "  ";
      line += rendered;
      lineWidth = column + segmentWidth;
      if (segment.id !== undefined) {
        placements.push({
          action: segment,
          row,
          column: column + 1,
          width: segmentWidth,
        });
      }
    }
    flush();

    if (context !== undefined) {
      for (const placement of placements) {
        context.publish({
          id: `extension-editor-${placement.action.id}`,
          captureKey: `extension-editor-${placement.action.id}`,
          column: placement.column,
          row: placement.row,
          width: placement.width,
          height: 1,
          clickOnly: true,
          activateOnRelease: true,
          handlePointer: (intent) => this.handlePointer(placement.action, intent),
        });
      }
    }

    return lines.map((rendered) => {
      const visible = visibleWidth(rendered);
      return ` ${rendered}${" ".repeat(Math.max(0, columns - visible - 1))}`;
    });
  }

  invalidate(): void {}

  private handlePointer(action: EditorHintAction, intent: PointerIntent): void {
    if (intent.copyMode === true) return;
    if (intent.kind === "activate" || intent.kind === "dismiss") action.onActivate();
  }
}

export class ExtensionEditorComponent extends Container implements Focusable {
  readonly pointerPolicy = "full" as const;
  private editor: Editor;
  private onSubmitCallback: (value: string) => void;
  private onCancelCallback: () => void;
  private tui: TUI;
  private keybindings: KeybindingsManager | undefined;
  private externalEditorCommand: string | undefined;

  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.editor.focused = value;
  }

  constructor(
    tui: TUI,
    keybindings: KeybindingsManager | undefined,
    title: string,
    prefill: string | undefined,
    onSubmit: (value: string) => void,
    onCancel: () => void,
    options?: EditorOptions,
    externalEditorCommand?: string,
  ) {
    super();

    this.tui = tui;
    this.keybindings = keybindings;
    this.externalEditorCommand =
      externalEditorCommand ||
      process.env["VISUAL"] ||
      process.env["EDITOR"] ||
      (process.platform === "win32" ? "notepad" : "nano");
    this.onSubmitCallback = onSubmit;
    this.onCancelCallback = onCancel;

    // Add top border
    this.addChild(new DynamicBorder());
    this.addChild(new Spacer(1));

    // Add title
    this.addChild(new Text(theme.fg("accent", title), 1, 0));
    this.addChild(new Spacer(1));

    // Create editor
    this.editor = new Editor(tui, getEditorTheme(), options);
    if (prefill) {
      this.editor.setText(prefill);
    }
    // Wire up Enter to submit (Shift+Enter for newlines, like the main editor)
    this.editor.onSubmit = (text: string) => {
      this.onSubmitCallback(text);
    };
    this.addChild(this.editor);

    this.addChild(new Spacer(1));

    // Add hint
    this.addChild(
      new EditorActionHint(
        () => this.onSubmitCallback(this.editor.getText()),
        this.onCancelCallback,
        keyHint("tui.input.newLine", "newline"),
        this.keybindings === undefined
          ? undefined
          : keyHint("app.editor.external", "external editor"),
      ),
    );

    this.addChild(new Spacer(1));

    // Add bottom border
    this.addChild(new DynamicBorder());
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    // Escape or Ctrl+C to cancel
    if (kb.matches(keyData, "tui.select.cancel")) {
      this.onCancelCallback();
      return;
    }

    // External editor (app keybinding) — only when the host seam supplies one
    if (this.keybindings?.matches(keyData, "app.editor.external") === true) {
      void this.handleOpenExternalEditor();
      return;
    }

    // Forward to editor
    this.editor.handleInput(keyData);
  }

  /** Replace the whole document; used to restore a draft a failed submit left behind. */
  setText(text: string): void {
    this.editor.setText(text);
  }

  override render(width: number, context?: RenderContext): string[] {
    return super.render(width, context).map((line) => theme.surfaceFor("input", line, width));
  }

  private async handleOpenExternalEditor(): Promise<void> {
    const content = this.editor.getText();
    const command = this.externalEditorCommand;
    if (command === undefined) return;
    this.tui.stop();
    try {
      const result = await editInExternalEditor({
        command,
        content,
      });
      if (result.status === "complete") {
        this.editor.setText(result.content);
      } else if (result.error !== undefined) {
        process.stderr.write(`external editor: ${result.error}\n`);
      }
    } finally {
      this.tui.start();
      this.tui.requestRender(true);
    }
  }
}
