import {
  Container,
  type RenderContext,
  SettingsList,
  type SettingItem,
  type TUI,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { Errors } from "typebox/value";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import {
  getProfileField,
  profileFieldCatalog,
  setProfileField,
  type ProfileField,
} from "../../../core/profile-catalog.ts";
import {
  readProfileDocument,
  repairProfileDocument,
  writeProfileDocument,
} from "../../../core/profile.ts";
import { PROFILE_DOC_SCHEMA } from "../../../core/profile-schema.ts";
import { getSettingsListTheme, theme } from "../theme/theme.ts";
import { ExtensionEditorComponent } from "./extension-editor.ts";
import {
  createProfileFieldEditor,
  formatProfileFieldValue,
  humanizeProfileField,
  profileFieldLabel,
} from "./profile-field-editor.ts";
import { SelectSubmenu } from "./settings-submenus.ts";

export {
  createProfileFieldEditor,
  formatProfileFieldValue,
  humanizeProfileField,
  profileFieldLabel,
} from "./profile-field-editor.ts";

export interface ProfileSettingsEditorOptions {
  readonly tui: TUI;
  readonly keybindings: KeybindingsManager;
  readonly externalEditorCommand: string;
}

export interface ProfileSettingsOptions {
  readonly agentDir: string;
  readonly name: string;
  readonly initialFieldPath?: string;
  readonly editor?: ProfileSettingsEditorOptions;
  readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  readonly onClose: () => void;
  readonly onSaved?: (name: string) => void | Promise<void>;
}

const PROFILE_EDITOR_TUI_STUB: TUI = {
  requestRender: () => {},
  start: () => {},
  stop: () => {},
  terminal: { rows: process.stdout.rows ?? 40 },
} as unknown as TUI;

function profileGroup(block: string): string {
  if (["description", "model", "catalog", "theme", "subagentPreset", "effort"].includes(block))
    return "identity & model";
  if (["prompt", "promptGuidelines", "promptDocs"].includes(block)) return "system prompt";
  if (["compaction", "memory", "budget", "usageLedger"].includes(block)) return "context & memory";
  if (["permissions", "approval", "sandbox", "verify"].includes(block))
    return "safety & verification";
  if (["ui", "statusline", "style"].includes(block)) return "interface & output";
  return humanizeProfileField(block);
}

export interface ProfileRepairOptions {
  readonly agentDir: string;
  readonly name: string;
  readonly onNotice: ProfileSettingsOptions["onNotice"];
  readonly onClose: () => void;
  readonly now?: () => Date;
}

export class ProfileRepairComponent extends Container {
  private readonly options: ProfileRepairOptions;
  private readonly list: SettingsList;

  constructor(options: ProfileRepairOptions) {
    super();
    this.options = options;
    this.list = new SettingsList(
      [
        {
          id: "restore",
          label: "restore blank profile",
          description: "back up the unreadable file, then start with inherited defaults",
          currentValue: "restore",
          submenu: (_current, done) =>
            new SelectSubmenu(
              "restore profile",
              "the unreadable file is kept as a timestamped backup",
              [
                {
                  value: "restore",
                  label: "restore blank profile",
                  description: "back up and replace it",
                },
                { value: "cancel", label: "cancel", description: "leave the file unchanged" },
              ],
              "cancel",
              (value) => {
                done();
                if (value === "restore") this.restoreBlank();
              },
              () => done(),
            ),
        },
      ],
      1,
      getSettingsListTheme(),
      () => {},
      options.onClose,
      { showDescription: true, showHint: false },
    );
    this.addChild(this.list);
  }

  handleInput(data: string): void {
    this.list.handleInput(data);
  }

  override render(width: number, context?: RenderContext): string[] {
    return [
      theme.bold(
        theme.fg(
          "warning",
          truncateToWidth(`profile · ${this.options.name} · recovery`, width, "…"),
        ),
      ),
      theme.fg(
        "muted",
        truncateToWidth("the stored document cannot be read; choose a safe recovery", width, "…"),
      ),
      ...this.list.render(width, context?.offset(2)),
    ];
  }

  setMaxVisible(rows: number): void {
    this.list.setMaxVisible(rows);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  private restoreBlank(): void {
    try {
      const stamp = (this.options.now ?? (() => new Date()))()
        .toISOString()
        .replaceAll(/[:.]/gu, "-");
      const backup = repairProfileDocument(this.options.agentDir, this.options.name, {}, stamp);
      this.options.onNotice(
        `profile: restored ${this.options.name}; backed up to ${backup}`,
        "info",
      );
      this.options.onClose();
    } catch (error: unknown) {
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
    }
  }
}

class ProfileDocumentSubmenu extends Container {
  private readonly editor: ExtensionEditorComponent;

  constructor(options: {
    readonly name: string;
    readonly body: Readonly<Record<string, unknown>>;
    readonly settings: ProfileSettingsOptions;
    readonly onSave: (body: Readonly<Record<string, unknown>>) => boolean;
    readonly onDone: () => void;
    readonly onCancel: () => void;
  }) {
    super();
    const editorOptions = options.settings.editor;
    this.editor = new ExtensionEditorComponent(
      editorOptions?.tui ?? PROFILE_EDITOR_TUI_STUB,
      editorOptions?.keybindings,
      `profile · ${options.name} · JSON`,
      JSON.stringify(options.body, null, 2),
      (text) => {
        try {
          const parsed: unknown = JSON.parse(text);
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
            throw new Error("profile JSON must be an object");
          const document = parsed as Record<string, unknown>;
          const errors = [...Errors(PROFILE_DOC_SCHEMA, document)];
          if (errors.length > 0)
            throw new Error(`profile JSON ${errors[0]?.message ?? "is invalid"}`);
          if (options.onSave(document)) options.onDone();
        } catch (error: unknown) {
          options.settings.onNotice(
            error instanceof Error ? error.message : String(error),
            "error",
          );
        }
      },
      options.onCancel,
      undefined,
      editorOptions?.externalEditorCommand,
    );
    this.addChild(this.editor);
  }

  handleInput(data: string): void {
    this.editor.handleInput(data);
  }
}

function stableProfileValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableProfileValue).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${stableProfileValue(object[key])}`)
    .join(",")}}`;
}

export class ProfileSettingsComponent extends Container {
  private readonly options: ProfileSettingsOptions;
  private readonly fields = profileFieldCatalog();
  private body: Record<string, unknown>;
  private readonly readable: boolean;
  private readonly list: SettingsList;

  constructor(options: ProfileSettingsOptions) {
    super();
    this.options = options;
    const stored = readProfileDocument(options.agentDir, options.name);
    this.readable = stored !== undefined;
    this.body = stored === undefined ? {} : { ...stored };
    this.list = new SettingsList(
      [...this.fields.map((field) => this.makeFieldItem(field)), this.makeDocumentItem()],
      Math.min(16, Math.max(1, this.fields.length + 1)),
      getSettingsListTheme(),
      () => {},
      options.onClose,
      {
        enableSearch: true,
        explicitSearch: true,
        showDescription: true,
        showHint: false,
        groupSpacing: 1,
      },
    );
    this.addChild(this.list);
    if (options.initialFieldPath !== undefined) this.list.openItem(options.initialFieldPath);
  }

  render(width: number, context?: RenderContext): string[] {
    if (!this.readable)
      return [
        theme.bold(
          theme.fg("warning", truncateToWidth(`profile · ${this.options.name}`, width, "…")),
        ),
        theme.fg("warning", "profile document is unreadable; repair or delete it"),
        theme.fg("muted", "esc back"),
      ];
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
          "enter/click edit · / search fields · a advanced JSON · esc back",
          width,
          "…",
        ),
      ),
      theme.fg("dim", truncateToWidth("changes save immediately", width, "…")),
      ...this.list.render(width, context?.offset(3)),
    ];
  }

  handleInput(data: string): void {
    if (!this.readable) {
      if (data === "\u001b") this.options.onClose();
      return;
    }
    if (!this.list.isSubmenuOpen()) {
      if (data === "/") {
        this.list.beginSearch();
        return;
      }
      if (data === "a") {
        this.list.openItem("profile-document");
        return;
      }
    }
    this.list.handleInput(data);
  }

  setMaxVisible(rows: number): void {
    this.list.setMaxVisible(rows);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  private makeFieldItem(field: ProfileField): SettingItem {
    return {
      id: field.path,
      label: profileFieldLabel(field),
      description: field.description,
      group: profileGroup(field.block),
      searchTerms: `${field.path} ${field.block} ${field.description}`,
      currentValue: formatProfileFieldValue(field, getProfileField(this.body, field.path)),
      submenu: (_current, done) =>
        createProfileFieldEditor({
          field,
          value: getProfileField(this.body, field.path),
          settings: this.options.editor,
          onNotice: this.options.onNotice,
          onSave: (next) => {
            const saved = this.saveField(field, next);
            if (saved) this.list.updateValue(field.path, formatProfileFieldValue(field, next));
            return saved;
          },
          onDone: done,
          onCancel: () => done(),
        }),
    };
  }

  private makeDocumentItem(): SettingItem {
    return {
      id: "profile-document",
      label: "advanced JSON",
      description: "edit every stored key while preserving settings from newer builds",
      group: "advanced",
      currentValue: `${Object.keys(this.body).length} keys`,
      searchTerms: "json raw document unknown keys advanced repair",
      submenu: (_current, done) =>
        new ProfileDocumentSubmenu({
          name: this.options.name,
          body: this.body,
          settings: this.options,
          onSave: (body) => this.saveDocument(body),
          onDone: done,
          onCancel: done,
        }),
    };
  }

  private saveField(field: ProfileField, value: unknown): boolean {
    const stored = readProfileDocument(this.options.agentDir, this.options.name);
    if (stored === undefined) {
      this.options.onNotice(`profile: cannot save ${field.path}; document is unreadable`, "error");
      return false;
    }
    if (stableProfileValue(stored) !== stableProfileValue(this.body)) {
      this.body = { ...stored };
      this.options.onNotice(
        `profile: ${this.options.name} changed outside Settings; reopen before saving`,
        "warning",
      );
      return false;
    }
    const next = setProfileField(this.body, field.path, value);
    try {
      writeProfileDocument(this.options.agentDir, this.options.name, next);
      this.body = { ...next };
      this.options.onNotice(`profile: saved ${field.path}`, "info");
      this.applySaved(field.path);
      return true;
    } catch (error: unknown) {
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
      return false;
    }
  }

  private saveDocument(body: Readonly<Record<string, unknown>>): boolean {
    const stored = readProfileDocument(this.options.agentDir, this.options.name);
    if (stored === undefined) {
      this.options.onNotice("profile: cannot save advanced JSON; document is unreadable", "error");
      return false;
    }
    if (stableProfileValue(stored) !== stableProfileValue(this.body)) {
      this.body = { ...stored };
      this.options.onNotice(
        `profile: ${this.options.name} changed outside Settings; reopen before saving`,
        "warning",
      );
      return false;
    }
    try {
      writeProfileDocument(this.options.agentDir, this.options.name, body);
      this.body = { ...body };
      this.list.updateValue("profile-document", `${Object.keys(body).length} keys`);
      this.options.onNotice("profile: saved advanced JSON", "info");
      this.applySaved("advanced JSON");
      return true;
    } catch (error: unknown) {
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
      return false;
    }
  }

  private applySaved(label: string): void {
    if (this.options.onSaved === undefined) return;
    this.options.onNotice("profile: applying saved settings", "info");
    void Promise.resolve(this.options.onSaved(this.options.name)).then(
      () => this.options.onNotice(`profile: applied ${label}`, "info"),
      (error: unknown) =>
        this.options.onNotice(
          `profile: saved ${label}, but reload failed: ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        ),
    );
  }
}
