/**
 * Multi-line editor component for extensions.
 * Supports Ctrl+G for external editor.
 */

import {
  Container,
  Editor,
  type EditorOptions,
  type Focusable,
  getKeybindings,
  type RenderContext,
  Spacer,
  Text,
  type TUI,
} from "@synthryn/sypi-tui";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import { editInExternalEditor } from "../external-editor.ts";
import { getEditorTheme, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint } from "./keybinding-hints.ts";

export class ExtensionEditorComponent extends Container implements Focusable {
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
    const hint =
      keyHint("tui.select.confirm", "submit") +
      "  " +
      keyHint("tui.input.newLine", "newline") +
      "  " +
      keyHint("tui.select.cancel", "cancel") +
      (this.keybindings === undefined
        ? ""
        : `  ${keyHint("app.editor.external", "external editor")}`);
    this.addChild(new Text(hint, 1, 0));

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
