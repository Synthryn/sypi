import { Container, type Component, type TUI, truncateToWidth } from "@synthryn/sypi-tui";
import type { ProfileField } from "../../../core/profile-catalog.ts";
import type { ProfileSettingsEditorOptions } from "./profile-settings.ts";
import { ExtensionEditorComponent } from "./extension-editor.ts";
import { SelectSubmenu, TextSettingSubmenu } from "./settings-submenus.ts";

const INHERIT = "__profile_inherit__";
const CUSTOM = "__profile_custom__";
const EDIT_JSON = "__profile_edit_json__";

const PROFILE_EDITOR_TUI_STUB: TUI = {
  requestRender: () => {},
  start: () => {},
  stop: () => {},
  terminal: { rows: process.stdout.rows ?? 40 },
} as unknown as TUI;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : undefined;
}

function profileValueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

export function formatProfileFieldValue(field: ProfileField, value: unknown): string {
  if (value === undefined) return "inherit";
  if (field.path === "prompt.custom" || field.path === "prompt.append") {
    return typeof value === "string" && value.trim() === "" ? "empty" : "custom text";
  }
  if (field.kind === "boolean") return value === true ? "on" : "off";
  if (field.kind === "stringList")
    return Array.isArray(value) ? `${value.length} entries` : "configured";
  if (typeof value === "string" && value === "") return "empty";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return `${value.length} entries`;
  const object = asRecord(value);
  return object === undefined ? "configured" : `${Object.keys(object).length} keys`;
}

export function humanizeProfileField(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replaceAll(/[_-]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

export function profileFieldLabel(field: ProfileField): string {
  if (field.path === "prompt.custom") return "system prompt";
  if (field.path === "prompt.append") return "prompt append";
  if (field.path === "style.terseOutput") return "direct output";
  if (field.path === "style.minimalSolution") return "minimum correct change";
  return humanizeProfileField(field.leaf);
}

type ProfileNotice = (message: string, level: "info" | "warning" | "error") => void;

interface ProfileValueOptions {
  readonly field: ProfileField;
  readonly value: unknown;
  readonly editor?: ProfileSettingsEditorOptions;
  readonly onNotice: ProfileNotice;
  readonly onSave: (value: unknown) => boolean | void;
  readonly onDone: (value?: string) => void;
  readonly onCancel: () => void;
}

class ProfileValueSubmenu extends Container {
  private readonly options: ProfileValueOptions;
  private active: Component;

  constructor(options: ProfileValueOptions) {
    super();
    this.options = options;
    this.active = this.createPicker();
    this.addChild(this.active);
  }

  handleInput(data: string): void {
    this.active.handleInput?.(data);
  }

  private createPicker(): Component {
    const { field, value } = this.options;
    if (field.path === "prompt.custom" || field.path === "prompt.append") {
      return this.createPromptEditor();
    }
    if (field.kind !== "boolean" && field.kind !== "number" && field.kind !== "string") {
      return new SelectSubmenu(
        `profile · ${field.path}`,
        `${field.description} · edit this structured value as JSON`,
        [
          { value: INHERIT, label: "inherit", description: "remove this profile override" },
          {
            value: EDIT_JSON,
            label: "edit JSON…",
            description: "change this field without losing its shape",
          },
        ],
        value === undefined ? INHERIT : EDIT_JSON,
        (choice) => {
          if (choice === INHERIT) {
            if (this.options.onSave(undefined) !== false) this.options.onDone("inherit");
          } else this.openJsonEditor();
        },
        this.options.onCancel,
      );
    }
    const configured = field.kind === "boolean" ? ["true", "false"] : [...(field.options ?? [])];
    const current = value === undefined ? INHERIT : profileValueText(value);
    const currentChoice =
      current !== INHERIT && !configured.includes(current)
        ? [
            {
              value: current,
              label: `current · ${truncateToWidth(current, 28, "…")}`,
              description: "keep the value already stored",
            },
          ]
        : [];
    const choices = [
      { value: INHERIT, label: "inherit", description: "remove this profile override" },
      ...configured.map((choice) => ({
        value: choice,
        label:
          field.kind === "boolean"
            ? choice === "true"
              ? "on"
              : "off"
            : humanizeProfileField(choice),
        description: `set ${choice}`,
      })),
      ...currentChoice,
      ...(field.kind !== "boolean" && field.options === undefined
        ? [{ value: CUSTOM, label: "custom value…", description: "enter a value not listed here" }]
        : []),
    ];
    return new SelectSubmenu(
      `profile · ${field.path}`,
      field.description,
      choices,
      current,
      (choice) => this.chooseScalar(choice),
      this.options.onCancel,
    );
  }

  private createPromptEditor(): Component {
    const { field, value, editor } = this.options;
    const title =
      field.path === "prompt.custom" ? "profile · system prompt" : "profile · prompt append";
    const promptEditor = new ExtensionEditorComponent(
      editor?.tui ?? PROFILE_EDITOR_TUI_STUB,
      editor?.keybindings,
      title,
      value === undefined ? undefined : profileValueText(value),
      (text) => {
        const next = text.trim() === "" ? undefined : text;
        if (this.options.onSave(next) !== false)
          this.options.onDone(next === undefined ? "inherit" : "custom text");
      },
      this.options.onCancel,
      undefined,
      editor?.externalEditorCommand,
    );
    promptEditor.focused = true;
    return promptEditor;
  }

  private chooseScalar(choice: string): void {
    const { field, value } = this.options;
    if (choice === INHERIT) {
      if (this.options.onSave(undefined) !== false) this.options.onDone("inherit");
      return;
    }
    if (choice === CUSTOM) {
      this.replace(
        new TextSettingSubmenu(
          `profile · ${field.path} · custom value`,
          field.kind === "number"
            ? "enter a finite number; empty restores inherit"
            : "enter custom text; empty restores inherit",
          value === undefined ? "" : profileValueText(value),
          (text) => {
            const trimmed = text.trim();
            if (trimmed === "") {
              if (this.options.onSave(undefined) !== false) this.options.onDone("inherit");
              return;
            }
            if (field.kind === "number") {
              const number = Number(trimmed);
              if (!Number.isFinite(number)) {
                this.options.onNotice(`profile: ${field.path} must be a finite number`, "warning");
                return;
              }
              if (this.options.onSave(number) !== false) this.options.onDone(String(number));
              return;
            }
            if (this.options.onSave(trimmed) !== false) this.options.onDone(trimmed);
          },
          () => this.replace(this.createPicker()),
        ),
      );
      return;
    }
    const next =
      field.kind === "number"
        ? Number(choice)
        : field.kind === "boolean"
          ? choice === "true"
          : choice;
    if (this.options.onSave(next) !== false)
      this.options.onDone(formatProfileFieldValue(field, next));
  }

  private openJsonEditor(): void {
    const { field, editor, value } = this.options;
    this.replace(
      new JsonFieldEditor(
        editor,
        `profile · ${field.path} · JSON`,
        JSON.stringify(value ?? null, null, 2),
        (parsed) => {
          if (
            field.kind === "stringList" &&
            (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string"))
          )
            throw new Error(`profile ${field.path} must be a JSON array of strings`);
          if (this.options.onSave(parsed) !== false)
            this.options.onDone(formatProfileFieldValue(field, parsed));
        },
        () => this.replace(this.createPicker()),
        this.options.onNotice,
      ),
    );
  }

  private replace(next: Component): void {
    this.removeChild(this.active);
    this.active = next;
    this.addChild(next);
  }
}

class JsonFieldEditor extends Container {
  private readonly editor: Component;

  constructor(
    options: ProfileSettingsEditorOptions | undefined,
    title: string,
    initial: string,
    onSave: (value: unknown) => void,
    onCancel: () => void,
    onNotice: ProfileNotice,
  ) {
    super();
    this.editor = new JsonExtensionEditor(options, title, initial, onSave, onCancel, onNotice);
    this.addChild(this.editor);
  }

  handleInput(data: string): void {
    this.editor.handleInput?.(data);
  }
}

class JsonExtensionEditor extends Container {
  private readonly editor: Component;

  constructor(
    options: ProfileSettingsEditorOptions | undefined,
    title: string,
    initial: string,
    onSave: (value: unknown) => void,
    onCancel: () => void,
    onNotice: ProfileNotice,
  ) {
    super();
    this.editor = new (class extends Container {
      private readonly inner: Component;

      constructor() {
        super();
        this.inner = new ExtensionEditorComponent(
          options?.tui ?? PROFILE_EDITOR_TUI_STUB,
          options?.keybindings,
          title,
          initial,
          (text) => {
            try {
              onSave(JSON.parse(text));
            } catch (error: unknown) {
              onNotice(error instanceof Error ? error.message : String(error), "error");
            }
          },
          onCancel,
          undefined,
          options?.externalEditorCommand,
        );
        this.addChild(this.inner);
      }

      handleInput(data: string): void {
        this.inner.handleInput?.(data);
      }
    })();
    this.addChild(this.editor);
  }

  handleInput(data: string): void {
    this.editor.handleInput?.(data);
  }
}

export interface ProfileFieldEditorOptions {
  readonly field: ProfileField;
  readonly value: unknown;
  readonly settings?: ProfileSettingsEditorOptions;
  readonly onNotice: ProfileNotice;
  readonly onSave: (value: unknown) => boolean | void;
  readonly onDone: (value?: string) => void;
  readonly onCancel: () => void;
}

export function createProfileFieldEditor(options: ProfileFieldEditorOptions): Component {
  return new ProfileValueSubmenu({
    field: options.field,
    value: options.value,
    editor: options.settings,
    onNotice: options.onNotice,
    onSave: options.onSave,
    onDone: options.onDone,
    onCancel: options.onCancel,
  });
}
