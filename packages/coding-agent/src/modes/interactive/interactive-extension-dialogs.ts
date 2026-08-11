import type { Container, EditorComponent, TUI } from "@synthryn/sypi-tui";
import type { ExtensionUIDialogOptions } from "../../core/extensions/index.ts";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { ExtensionEditorComponent } from "./components/extension-editor.ts";
import { ExtensionInputComponent } from "./components/extension-input.ts";
import { ExtensionSelectorComponent } from "./components/extension-selector.ts";

export interface InteractiveExtensionDialogsHost {
  readonly ui: TUI;
  readonly keybindings: KeybindingsManager;
  readonly editorContainer: Container;
  getEditor(): EditorComponent;
  getExternalEditorCommand(): string | undefined;
  toggleToolOutputExpansion(): void;
}

/** Own the extension-owned editor-slot dialogs and terminal input listeners. */
export class InteractiveExtensionDialogs {
  private readonly host: InteractiveExtensionDialogsHost;
  private selector: ExtensionSelectorComponent | undefined;
  private input: ExtensionInputComponent | undefined;
  private editor: ExtensionEditorComponent | undefined;
  private readonly terminalInputUnsubscribers = new Set<() => void>();

  constructor(host: InteractiveExtensionDialogsHost) {
    this.host = host;
  }

  addTerminalInputListener(
    handler: (data: string) => { consume?: boolean; data?: string } | undefined,
  ): () => void {
    const unsubscribe = this.host.ui.addInputListener(handler);
    this.terminalInputUnsubscribers.add(unsubscribe);
    return () => {
      unsubscribe();
      this.terminalInputUnsubscribers.delete(unsubscribe);
    };
  }

  clearTerminalInputListeners(): void {
    for (const unsubscribe of this.terminalInputUnsubscribers) {
      unsubscribe();
    }
    this.terminalInputUnsubscribers.clear();
  }

  reset(): void {
    if (this.selector) {
      this.hideSelector();
    }
    if (this.input) {
      this.hideInput();
    }
    if (this.editor) {
      this.hideEditor();
    }
    this.clearTerminalInputListeners();
  }

  showSelector(
    title: string,
    options: string[],
    opts?: ExtensionUIDialogOptions,
  ): Promise<string | undefined> {
    return new Promise((resolve) => {
      if (opts?.signal?.aborted) {
        resolve(undefined);
        return;
      }

      const onAbort = () => {
        this.hideSelector();
        resolve(undefined);
      };
      opts?.signal?.addEventListener("abort", onAbort, { once: true });

      this.selector = new ExtensionSelectorComponent(
        title,
        options,
        (option) => {
          opts?.signal?.removeEventListener("abort", onAbort);
          this.hideSelector();
          resolve(option);
        },
        () => {
          opts?.signal?.removeEventListener("abort", onAbort);
          this.hideSelector();
          resolve(undefined);
        },
        {
          tui: this.host.ui,
          ...(opts?.timeout === undefined ? {} : { timeout: opts.timeout }),
          onToggleToolsExpanded: () => this.host.toggleToolOutputExpansion(),
        },
      );

      this.host.editorContainer.clear();
      this.host.editorContainer.addChild(this.selector);
      this.host.ui.setFocus(this.selector);
      this.host.ui.requestRender();
    });
  }

  hideSelector(): void {
    this.selector?.dispose();
    const editor = this.host.getEditor();
    this.host.editorContainer.clear();
    this.host.editorContainer.addChild(editor);
    this.selector = undefined;
    this.host.ui.setFocus(editor);
    this.host.ui.requestRender();
  }

  async showConfirm(
    title: string,
    message: string,
    opts?: ExtensionUIDialogOptions,
  ): Promise<boolean> {
    const result = await this.showSelector(`${title}\n${message}`, ["Yes", "No"], opts);
    return result === "Yes";
  }

  showInput(
    title: string,
    placeholder?: string,
    opts?: ExtensionUIDialogOptions,
  ): Promise<string | undefined> {
    return new Promise((resolve) => {
      if (opts?.signal?.aborted) {
        resolve(undefined);
        return;
      }

      const onAbort = () => {
        this.hideInput();
        resolve(undefined);
      };
      opts?.signal?.addEventListener("abort", onAbort, { once: true });

      this.input = new ExtensionInputComponent(
        title,
        placeholder,
        (value) => {
          opts?.signal?.removeEventListener("abort", onAbort);
          this.hideInput();
          resolve(value);
        },
        () => {
          opts?.signal?.removeEventListener("abort", onAbort);
          this.hideInput();
          resolve(undefined);
        },
        { tui: this.host.ui, ...(opts?.timeout === undefined ? {} : { timeout: opts.timeout }) },
      );

      this.host.editorContainer.clear();
      this.host.editorContainer.addChild(this.input);
      this.host.ui.setFocus(this.input);
      this.host.ui.requestRender();
    });
  }

  hideInput(): void {
    this.input?.dispose();
    const editor = this.host.getEditor();
    this.host.editorContainer.clear();
    this.host.editorContainer.addChild(editor);
    this.input = undefined;
    this.host.ui.setFocus(editor);
    this.host.ui.requestRender();
  }

  showEditor(title: string, prefill?: string): Promise<string | undefined> {
    return new Promise((resolve) => {
      this.editor = new ExtensionEditorComponent(
        this.host.ui,
        this.host.keybindings,
        title,
        prefill,
        (value) => {
          this.hideEditor();
          resolve(value);
        },
        () => {
          this.hideEditor();
          resolve(undefined);
        },
        undefined,
        this.host.getExternalEditorCommand(),
      );

      this.host.editorContainer.clear();
      this.host.editorContainer.addChild(this.editor);
      this.host.ui.setFocus(this.editor);
      this.host.ui.requestRender();
    });
  }

  hideEditor(): void {
    const editor = this.host.getEditor();
    this.host.editorContainer.clear();
    this.host.editorContainer.addChild(editor);
    this.editor = undefined;
    this.host.ui.setFocus(editor);
    this.host.ui.requestRender();
  }
}
