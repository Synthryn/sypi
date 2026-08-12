import {
  Container,
  type Component,
  type RenderContext,
  SettingsList,
  type TUI,
  type SettingItem,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { THINKING_LEVELS } from "../../../core/effort.ts";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import {
  getProfileField,
  profileFieldCatalog,
  setProfileField,
  type ProfileField,
} from "../../../core/profile-catalog.ts";
import { readProfileDocument, writeProfileDocument } from "../../../core/profile.ts";
import { PROFILE_DOC_SCHEMA } from "../../../core/profile-schema.ts";
import { Errors } from "typebox/value";
import { getSettingsListTheme, theme } from "../theme/theme.ts";
import { ExtensionEditorComponent } from "./extension-editor.ts";
import { SelectSubmenu, TextSettingSubmenu } from "./settings-submenus.ts";

interface ProfileSettingsEditorOptions {
  readonly tui: TUI;
  readonly keybindings: KeybindingsManager;
  readonly externalEditorCommand: string;
}

export interface ProfileSettingsOptions {
  readonly agentDir: string;
  readonly name: string;
  readonly editor?: ProfileSettingsEditorOptions;
  readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  readonly onClose: () => void;
}

const PROFILE_EDITOR_TUI_STUB: TUI = {
  requestRender: () => {},
  start: () => {},
  stop: () => {},
  terminal: { rows: process.stdout.rows ?? 40 },
} as unknown as TUI;

const INHERIT_CHOICE = "__profile_inherit__";
const CUSTOM_CHOICE = "__profile_custom__";

const PROFILE_UI_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  effort: THINKING_LEVELS,
  "catalog.source": ["bundled", "index", "models-dev"],
  "verify.testOnNonzeroMode": ["every-dirty-turn", "done-claim"],
  "approval.posture": ["suggest", "copilot", "autopilot"],
  "sandbox.mode": ["off", "shadow", "enforce"],
  "sandbox.approval": ["never", "on-request", "untrusted"],
  "ui.motion": ["full", "reduced", "none"],
  "ui.density": ["carded", "compact", "dense"],
  "ui.abortReach": ["session", "foreground"],
  "budget.announceCache": ["changes", "always", "never"],
  "web.fetchBackend": ["plain", "crawl4ai"],
};

export function formatProfileFieldValue(field: ProfileField, value: unknown): string {
  if (value === undefined) return "inherit";
  if (field.kind === "stringList") {
    return Array.isArray(value) ? `${value.length} configured` : "configured";
  }
  if (field.kind === "opaque") return "configured";
  if (typeof value === "string" && value === "") return "empty";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value.toString();
  }
  return "configured";
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && entry.trim().length > 0)
  );
}

function profileValueError(field: ProfileField, value: unknown): string | undefined {
  const body =
    field.block === field.leaf
      ? { [field.block]: value }
      : { [field.block]: { [field.leaf]: value } };
  const targetPath =
    field.block === field.leaf ? `/${field.block}` : `/${field.block}/${field.leaf}`;
  const errors = [...Errors(PROFILE_DOC_SCHEMA, body)];
  const error =
    errors.find((entry) => entry.instancePath === targetPath && entry.keyword === "anyOf") ??
    errors.find((entry) => entry.instancePath === targetPath) ??
    errors[0];
  return error?.message;
}

export function humanizeProfileField(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replaceAll(/[_-]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

export class ProfileJsonValueSubmenu extends Container {
  private readonly editor: ExtensionEditorComponent;

  constructor(
    field: ProfileField,
    value: unknown,
    options: ProfileSettingsOptions,
    onSave: (value: unknown) => void,
    onCancel: () => void,
  ) {
    super();
    const editorOptions = options.editor;
    this.editor = new ExtensionEditorComponent(
      editorOptions?.tui ?? PROFILE_EDITOR_TUI_STUB,
      editorOptions?.keybindings,
      `profile · ${field.path} · JSON`,
      JSON.stringify(value ?? (field.kind === "stringList" ? [] : {}), null, 2),
      (text) => {
        try {
          const parsed: unknown = JSON.parse(text);
          if (field.kind === "stringList" && !isStringArray(parsed)) {
            throw new Error("expected a JSON array of non-empty strings");
          }
          const validationError = profileValueError(field, parsed);
          if (validationError !== undefined) throw new Error(validationError);
          onSave(parsed);
        } catch (error: unknown) {
          options.onNotice(error instanceof Error ? error.message : String(error), "error");
        }
      },
      onCancel,
      undefined,
      editorOptions?.externalEditorCommand,
    );
    this.addChild(this.editor);
  }

  handleInput(data: string): void {
    this.editor.handleInput(data);
  }
}

interface ProfileScalarSubmenuOptions {
  readonly field: ProfileField;
  readonly currentValue: string;
  readonly onNotice: ProfileSettingsOptions["onNotice"];
  readonly onDone: (value: string) => void;
  readonly onCancel: () => void;
}

/** Presents safe choices first; free-form input is an explicit secondary action. */
class ProfileScalarSubmenu extends Container {
  private readonly options: ProfileScalarSubmenuOptions;
  private active: Component;

  constructor(options: ProfileScalarSubmenuOptions) {
    super();
    this.options = options;
    this.active = this.createPicker();
    this.addChild(this.active);
  }

  handleInput(data: string): void {
    this.active.handleInput?.(data);
  }

  private createPicker(): Component {
    const { field, currentValue } = this.options;
    const configuredOptions =
      field.kind === "boolean"
        ? ["true", "false"]
        : (field.options ?? PROFILE_UI_OPTIONS[field.path]);
    const available = configuredOptions === undefined ? [] : [...configuredOptions];
    const currentIsAvailable = currentValue === "inherit" || available.includes(currentValue);
    const choices = [
      {
        value: INHERIT_CHOICE,
        label: "inherit",
        description: "remove this profile override and use the default",
      },
      ...available.map((value) => ({
        value,
        label:
          field.kind === "boolean"
            ? value === "true"
              ? "on"
              : "off"
            : humanizeProfileField(value),
        description: `set ${value}`,
      })),
    ];
    const needsCustomChoice = field.kind !== "boolean" && configuredOptions === undefined;
    if (needsCustomChoice) {
      choices.push({
        value: CUSTOM_CHOICE,
        label: "custom value…",
        description: "enter a value not covered by the listed choices",
      });
    }
    const selectedValue =
      currentValue === "inherit"
        ? INHERIT_CHOICE
        : currentIsAvailable
          ? currentValue
          : INHERIT_CHOICE;
    return new SelectSubmenu(
      `profile · ${field.path}`,
      field.description,
      choices,
      selectedValue,
      (value) => {
        if (value === INHERIT_CHOICE) {
          this.options.onDone("inherit");
        } else if (value === CUSTOM_CHOICE) {
          this.openCustomEditor();
        } else {
          this.options.onDone(value);
        }
      },
      this.options.onCancel,
    );
  }

  private openCustomEditor(): void {
    const { field, currentValue } = this.options;
    const editor = new TextSettingSubmenu(
      `profile · ${field.path} · custom value`,
      field.kind === "number"
        ? "enter a finite number; empty restores inherit"
        : "enter a custom value; empty restores inherit",
      currentValue === "inherit" ? "" : currentValue,
      (text) => {
        const trimmed = text.trim();
        if (trimmed === "") {
          this.options.onDone("inherit");
          return;
        }
        if (field.kind === "number" && !Number.isFinite(Number(trimmed))) {
          this.options.onNotice(`profile: ${field.path} must be a finite number`, "warning");
          return;
        }
        this.options.onDone(trimmed);
      },
      () => this.replaceWithPicker(),
    );
    this.replaceActive(editor);
  }

  private replaceWithPicker(): void {
    this.replaceActive(this.createPicker());
  }

  private replaceActive(next: Component): void {
    this.removeChild(this.active);
    this.active = next;
    this.addChild(this.active);
  }
}

interface ProfileStructuredSubmenuOptions {
  readonly field: ProfileField;
  readonly value: unknown;
  readonly settings: ProfileSettingsOptions;
  readonly onSave: (value: unknown) => void;
  readonly onReset: () => void;
  readonly onCancel: () => void;
}

/** Makes the destructive/reset action explicit before opening the JSON editor. */
class ProfileStructuredSubmenu extends Container {
  private readonly options: ProfileStructuredSubmenuOptions;
  private active: Component;

  constructor(options: ProfileStructuredSubmenuOptions) {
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
    return new SelectSubmenu(
      `profile · ${field.path}`,
      field.description || "structured value; choose inherit or edit JSON",
      [
        {
          value: INHERIT_CHOICE,
          label: "inherit",
          description: "remove this profile override and use the default",
        },
        {
          value: CUSTOM_CHOICE,
          label: "edit JSON…",
          description:
            value === undefined
              ? "add this structured setting"
              : "edit the current structured value",
        },
      ],
      value === undefined ? INHERIT_CHOICE : CUSTOM_CHOICE,
      (selected) => {
        if (selected === INHERIT_CHOICE) {
          this.options.onReset();
          return;
        }
        this.openJsonEditor();
      },
      this.options.onCancel,
    );
  }

  private openJsonEditor(): void {
    const { field, settings, value } = this.options;
    const editor = new ProfileJsonValueSubmenu(field, value, settings, this.options.onSave, () =>
      this.replaceWithPicker(),
    );
    this.replaceActive(editor);
  }

  private replaceWithPicker(): void {
    this.replaceActive(this.createPicker());
  }

  private replaceActive(next: Component): void {
    this.removeChild(this.active);
    this.active = next;
    this.addChild(this.active);
  }
}

export class ProfileSettingsComponent extends Container {
  private readonly options: ProfileSettingsOptions;
  private readonly fields = profileFieldCatalog();
  private body: Record<string, unknown>;
  private readonly list: SettingsList;

  constructor(options: ProfileSettingsOptions) {
    super();
    this.options = options;
    this.body = { ...readProfileDocument(options.agentDir, options.name) };
    this.list = new SettingsList(
      this.fields.map((field) => this.makeItem(field)),
      14,
      getSettingsListTheme(),
      () => {},
      options.onClose,
      { enableSearch: true, showDescription: true, showHint: false },
    );
    this.addChild(this.list);
  }

  render(width: number, context?: RenderContext): string[] {
    return [
      theme.bold(
        theme.fg(
          "accent",
          truncateToWidth(`profile · ${this.options.name} · settings`, width, "…"),
        ),
      ),
      theme.fg(
        "muted",
        truncateToWidth(
          "choose a field · enter open choices · inherit clears this profile override · esc back",
          width,
          "…",
        ),
      ),
      ...this.list.render(width, context),
    ];
  }

  handleInput(data: string): void {
    this.list.handleInput(data);
  }

  setMaxVisible(rows: number): void {
    this.list.setMaxVisible(rows);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  private makeItem(field: ProfileField): SettingItem {
    const value = getProfileField(this.body, field.path);
    const label = humanizeProfileField(field.leaf);
    const group = field.block === field.leaf ? "general" : humanizeProfileField(field.block);
    const searchTerms = `${field.path} ${field.description}`;
    if (field.kind === "boolean") {
      return {
        id: field.path,
        label,
        description: field.description,
        group,
        searchTerms,
        currentValue: formatProfileFieldValue(field, value),
        submenu: (currentValue, done) =>
          new ProfileScalarSubmenu({
            field,
            currentValue,
            onNotice: this.options.onNotice,
            onDone: done,
            onCancel: () => done(),
          }),
        onChange: (next) => this.saveField(field, next === "inherit" ? undefined : next === "true"),
      };
    }

    if (field.kind === "string" || field.kind === "number") {
      return {
        id: field.path,
        label,
        description: field.description,
        group,
        searchTerms,
        currentValue: formatProfileFieldValue(field, value),
        submenu: (currentValue, done) =>
          new ProfileScalarSubmenu({
            field,
            currentValue,
            onNotice: this.options.onNotice,
            onDone: done,
            onCancel: () => done(),
          }),
        onChange: (next) =>
          this.saveField(
            field,
            next === "inherit" ? undefined : field.kind === "number" ? Number(next) : next,
          ),
      };
    }

    return {
      id: field.path,
      label,
      description: field.description || "structured profile value; edit as JSON",
      group,
      searchTerms,
      currentValue: formatProfileFieldValue(field, value),
      submenu: (_currentValue, done) =>
        new ProfileStructuredSubmenu({
          field,
          value: getProfileField(this.body, field.path),
          settings: this.options,
          onSave: (next) => {
            this.saveField(field, next);
            done(formatProfileFieldValue(field, next));
          },
          onReset: () => {
            this.saveField(field, undefined);
            done("inherit");
          },
          onCancel: () => done(),
        }),
    };
  }

  private saveField(field: ProfileField, value: unknown): void {
    this.body = setProfileField(this.body, field.path, value);
    writeProfileDocument(this.options.agentDir, this.options.name, this.body);
    this.list.updateValue(field.path, formatProfileFieldValue(field, value));
    this.options.onNotice(`profile: saved ${field.path}`, "info");
  }
}
