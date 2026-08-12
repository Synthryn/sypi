import type { TUI } from "@synthryn/sypi-tui";
import { isPlainObject } from "../../../core/profile-schema.ts";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import { ExtensionEditorComponent } from "./extension-editor.ts";

export interface SettingsDocumentEditorOptions {
  readonly tui: TUI;
  readonly keybindings: KeybindingsManager;
  readonly externalEditorCommand: string;
  readonly title: string;
  readonly value: Readonly<Record<string, unknown>>;
  readonly onSave: (value: Readonly<Record<string, unknown>>) => void;
  readonly onCancel: () => void;
  readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
}

/** JSON editor for a complete scoped settings document. */
export class SettingsDocumentEditorComponent extends ExtensionEditorComponent {
  constructor(options: SettingsDocumentEditorOptions) {
    super(
      options.tui,
      options.keybindings,
      options.title,
      JSON.stringify(options.value, null, 2),
      (text) => {
        try {
          const parsed: unknown = JSON.parse(text);
          if (!isPlainObject(parsed)) {
            throw new Error("settings document must be a JSON object");
          }
          options.onSave(parsed);
        } catch (error: unknown) {
          options.onNotice(error instanceof Error ? error.message : String(error), "error");
        }
      },
      options.onCancel,
      undefined,
      options.externalEditorCommand,
    );
  }
}
