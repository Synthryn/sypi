import {
  type Component,
  type RenderContext,
  SelectList,
  type SelectListLayoutOptions,
  type TuiInputEvent,
  type TuiInputLayer,
  type TUI,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import {
  isProfileName,
  listProfileNames,
  readProfileDocument,
  retireProfileDocument,
  setActiveProfile,
  writeProfileDocument,
} from "../../../core/profile.ts";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";
import { ExtensionEditorComponent } from "./extension-editor.ts";

const NEW_PROFILE = "__new_profile__";
const DELETE_PROFILE = "__delete_profile__";
const CANCEL = "__cancel__";
const PROFILE_LIST_ROWS = 10;
const INSPECTOR_COLUMNS = 80;
const SIDEBAR_MIN_COLUMNS = 30;
const SIDEBAR_MAX_COLUMNS = 56;

/**
 * Profile names are short; hug the value column so the sidebar's remaining
 * room shows each row's description instead of dead padding.
 */
const PROFILE_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

/**
 * TUI subset the JSON Editor needs when the host seam has not supplied a real
 * TUI yet: repaint requests and the terminal height for scroll math. Safe
 * because no autocomplete provider is ever attached to the profile editor.
 */
const EDITOR_TUI_STUB: TUI = {
  requestRender: () => {},
  terminal: { rows: process.stdout.rows ?? 40 },
} as unknown as TUI;

type ProfileScene = "picker" | "editor" | "create" | "edit" | "delete";

function parseProfileDocument(input: string): Readonly<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(input);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("profile JSON must be an object");
  }
  const document: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) document[key] = value;
  return document;
}

export interface ProfileWorkspaceOptions {
  readonly agentDir: string;
  readonly activeProfile: () => string;
  readonly onUse: (name: string) => void | Promise<void>;
  readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  readonly onClose: () => void;
  readonly now?: () => Date;
  /** Host seam for the multi-line JSON editor (Ctrl+G external editor). */
  readonly editor?: {
    readonly tui: TUI;
    readonly keybindings: KeybindingsManager;
    readonly externalEditorCommand: string;
  };
}

/**
 * Settings-owned profile picker and lifecycle editor. It deliberately keeps
 * navigation in this component: no profile action opens a second board.
 */
export class ProfileWorkspaceComponent implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  private readonly now: () => Date;
  private readonly options: ProfileWorkspaceOptions;
  private scene: ProfileScene = "picker";
  private selected: string | undefined;
  private nameInput = "";
  private usePending = false;
  private editor: ExtensionEditorComponent | undefined;
  private list: SelectList;

  constructor(options: ProfileWorkspaceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.list = this.makePicker();
  }

  invalidate(): void {
    this.list.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    const header = this.header();
    if (this.scene === "create") {
      return [
        theme.bold(theme.fg("accent", truncateToWidth("profiles · new", width, ""))),
        theme.fg("muted", truncateToWidth("type a name; enter create; esc back", width, "")),
        theme.fg("text", truncateToWidth(`> ${this.nameInput}`, width, "")),
      ];
    }
    if (this.scene === "edit") {
      if (this.editor === undefined) {
        return [theme.fg("warning", "profile editor unavailable")];
      }
      return this.editor.render(width, context);
    }
    if (width < INSPECTOR_COLUMNS || this.scene === "delete") {
      return [...header, ...this.list.render(width, context?.offset(header.length, 0))];
    }
    return this.renderWithInspector(width, header, context);
  }

  /** True while a text scene (name input or JSON editor) owns the raw keys. */
  isCapturingInput(): boolean {
    return this.scene === "create" || this.scene === "edit";
  }

  handleInput(data: string): void {
    if (this.scene === "create") {
      this.handleNameInput(data);
      return;
    }
    if (this.scene === "edit") {
      this.editor?.handleInput(data);
      return;
    }
    this.list.handleInput(data);
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private header(): string[] {
    switch (this.scene) {
      case "picker":
        return [
          theme.bold(theme.fg("accent", "profiles")),
          theme.fg("muted", "enter or click open  esc back"),
        ];
      case "editor":
        return [
          theme.bold(theme.fg("accent", `profile · ${this.selected ?? "unknown"}`)),
          theme.fg("muted", "enter or click choose  esc profiles"),
        ];
      case "delete":
        return [
          theme.bold(theme.fg("warning", `delete ${this.selected ?? "profile"}?`)),
          theme.fg("muted", "the profile is retained as a timestamped backup"),
        ];
      case "create":
      case "edit":
        return [];
    }
  }

  /** Keep profile selection stable at left while its source and policy remain visible. */
  private renderWithInspector(width: number, header: string[], context?: RenderContext): string[] {
    // The sidebar grows with the terminal so each row keeps its description
    // column where there is room, while the list is still rendered AT the
    // sidebar width (not full width) and each line is truncated again before
    // the join, so a long profile description can never push the separator
    // around or bleed into the inspector pane.
    const sidebarWidth = Math.min(
      SIDEBAR_MAX_COLUMNS,
      Math.max(SIDEBAR_MIN_COLUMNS, Math.floor(width * 0.4)),
    );
    const inspectorWidth = Math.max(20, width - sidebarWidth - 3);
    const listLines = this.list.render(sidebarWidth, context?.offset(header.length, 0));
    const selected = this.scene === "picker" ? this.selectedProfileName() : this.selected;
    const inspector = this.inspectorLines(selected, inspectorWidth);
    const rows = Math.max(listLines.length, inspector.length);
    const body: string[] = [];
    for (let index = 0; index < rows; index += 1) {
      const sidebar = truncateToWidth(listLines[index] ?? "", sidebarWidth, "…");
      const detail = truncateToWidth(inspector[index] ?? "", inspectorWidth, "…");
      body.push(`${padVisible(sidebar, sidebarWidth)} │ ${detail}`);
    }
    return [...header, ...body];
  }

  private selectedProfileName(): string | undefined {
    const item = this.list.getSelectedItem();
    return item?.value === NEW_PROFILE ? undefined : item?.value;
  }

  private inspectorLines(name: string | undefined, width: number): string[] {
    if (name === undefined) {
      return [
        theme.bold(theme.fg("accent", "new profile")),
        theme.fg("muted", "creates a global profile document"),
      ];
    }
    const body = readProfileDocument(this.options.agentDir, name);
    if (body === undefined) {
      return [
        theme.bold(theme.fg("warning", name)),
        theme.fg("warning", "profile document is unreadable"),
      ];
    }
    const entries = Object.entries(body);
    const active = name === this.options.activeProfile();
    const provenance = active
      ? "effective profile (global or trusted project pin)"
      : "stored global profile";
    const rows = [
      theme.bold(theme.fg("accent", truncateToWidth(name, width, ""))),
      theme.fg("muted", truncateToWidth(provenance, width, "")),
      theme.fg("muted", active ? "active in this session" : "select use to apply to this session"),
      "",
      ...profileFields(entries, width),
      "",
      theme.fg("muted", "↑↓ choose  enter/click open actions"),
    ];
    return rows;
  }

  private makePicker(): SelectList {
    const names = listProfileNames(this.options.agentDir);
    const active = this.options.activeProfile();
    const list = new SelectList(
      [
        ...names.map((name) => ({
          value: name,
          label: name === active ? `${name} (active)` : name,
          description: profileDescription(readProfileDocument(this.options.agentDir, name)),
        })),
        { value: NEW_PROFILE, label: "new profile", description: "create a named profile" },
      ],
      PROFILE_LIST_ROWS,
      getSelectListTheme(),
      PROFILE_LIST_LAYOUT,
    );
    const activeIndex = names.indexOf(active);
    if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
    list.onSelect = (item) => this.openPickerItem(item.value);
    list.onCancel = () => this.options.onClose();
    return list;
  }

  private makeEditor(): SelectList {
    const name = this.selected;
    const list = new SelectList(
      [
        { value: "use", label: "use this profile", description: "apply it to this session" },
        { value: "duplicate", label: "duplicate", description: "create a copy and open it" },
        { value: "delete", label: "delete", description: "move it to a timestamped backup" },
        { value: "edit", label: "edit profile", description: "change any profile setting as JSON" },
        { value: "back", label: "back to profiles", description: "leave this editor" },
      ],
      PROFILE_LIST_ROWS,
      getSelectListTheme(),
      PROFILE_LIST_LAYOUT,
    );
    list.onSelect = (item) => this.openEditorItem(item.value, name);
    list.onCancel = () => this.showPicker();
    return list;
  }

  private makeDeleteConfirmation(): SelectList {
    const list = new SelectList(
      [
        { value: DELETE_PROFILE, label: "delete profile", description: "move it to backup" },
        { value: CANCEL, label: "cancel", description: "keep this profile" },
      ],
      2,
      getSelectListTheme(),
      PROFILE_LIST_LAYOUT,
    );
    list.onSelect = (item) => {
      if (item.value === DELETE_PROFILE) void this.deleteSelected();
      else this.showEditor();
    };
    list.onCancel = () => this.showEditor();
    return list;
  }

  private openPickerItem(value: string): void {
    if (value === NEW_PROFILE) {
      this.scene = "create";
      this.nameInput = "";
      return;
    }
    this.selected = value;
    this.showEditor();
  }

  private openEditorItem(value: string, name: string | undefined): void {
    if (name === undefined) return;
    if (value === "use") {
      void this.useProfile(name);
      return;
    }
    if (value === "edit") {
      const body = readProfileDocument(this.options.agentDir, name);
      if (body === undefined) {
        this.options.onNotice(`profile: ${name} is unreadable`, "error");
        return;
      }
      this.scene = "edit";
      this.editor = this.makeProfileEditor(JSON.stringify(body, null, 2));
      this.editor.focused = true;
      return;
    }
    if (value === "duplicate") {
      const copy = nextProfileName(name, listProfileNames(this.options.agentDir));
      const body = readProfileDocument(this.options.agentDir, name);
      if (body === undefined) return;
      writeProfileDocument(this.options.agentDir, copy, body);
      this.selected = copy;
      this.options.onNotice(`profile: duplicated ${name} to ${copy}`, "info");
      this.showEditor();
      return;
    }
    if (value === "delete") {
      this.scene = "delete";
      this.list = this.makeDeleteConfirmation();
      return;
    }
    this.showPicker();
  }

  private handleNameInput(data: string): void {
    if (data === "\u001b") {
      this.showPicker();
      return;
    }
    if (data === "\r" || data === "\n") {
      const name = this.nameInput.trim();
      const existing = listProfileNames(this.options.agentDir);
      if (!isProfileName(name) || existing.includes(name)) {
        this.options.onNotice(
          "profile: use a unique name with letters, digits, dot, dash, or underscore",
          "warning",
        );
        return;
      }
      writeProfileDocument(this.options.agentDir, name, {});
      this.selected = name;
      this.options.onNotice(`profile: created ${name}`, "info");
      this.showEditor();
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.nameInput = [...this.nameInput].slice(0, -1).join("");
      return;
    }
    if (/^[A-Za-z0-9._-]$/u.test(data) && this.nameInput.length < 48) this.nameInput += data;
  }

  /**
   * Multi-line JSON editor for a profile document: pretty-printed, validated on
   * submit with the profile left untouched on parse errors, and Escape back to
   * the editor actions. Ctrl+G external editing is wired when the host seam
   * supplies one.
   */
  private makeProfileEditor(prefill: string): ExtensionEditorComponent {
    const name = this.selected ?? "profile";
    const editor = this.options.editor;
    return new ExtensionEditorComponent(
      editor?.tui ?? EDITOR_TUI_STUB,
      editor?.keybindings,
      `profile · ${name} · edit JSON object`,
      prefill,
      (value) => this.saveProfileJson(value),
      () => this.showEditor(),
      undefined,
      editor?.externalEditorCommand,
    );
  }

  private saveProfileJson(input: string): void {
    const name = this.selected;
    if (name === undefined) return;
    try {
      const document = parseProfileDocument(input);
      writeProfileDocument(this.options.agentDir, name, document);
      this.options.onNotice(`profile: ${name} saved`, "info");
      this.showEditor();
    } catch (error: unknown) {
      // The editor cleared its buffer on submit; put the draft back so a
      // parse error never discards the user's edits.
      this.editor?.setText(input);
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
    }
  }

  private async deleteSelected(): Promise<void> {
    const name = this.selected;
    if (name === undefined) return;
    const names = listProfileNames(this.options.agentDir);
    if (names.length <= 1) {
      this.options.onNotice("profile: cannot delete the last profile", "warning");
      this.showEditor();
      return;
    }
    try {
      const wasActive = name === this.options.activeProfile();
      const successor = names.find((candidate) => candidate !== name);
      if (successor === undefined) {
        this.options.onNotice("profile: cannot choose a successor profile", "error");
        this.showEditor();
        return;
      }
      const backup = retireProfileDocument(
        this.options.agentDir,
        name,
        this.now().toISOString().replaceAll(/[:.]/gu, "-"),
      );
      if (wasActive) {
        setActiveProfile(this.options.agentDir, successor);
        await this.options.onUse(successor);
      }
      this.options.onNotice(`profile: deleted ${name} - backed up to ${backup}`, "info");
      if (wasActive && this.options.activeProfile() === name) {
        this.options.onNotice(
          `profile: this project still pins ${name}; edit .sypi/profile to choose a different profile`,
          "warning",
        );
      }
      this.selected = undefined;
      this.showPicker();
    } catch (error: unknown) {
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
    }
  }

  private showPicker(): void {
    this.scene = "picker";
    if (this.editor !== undefined) this.editor.focused = false;
    this.editor = undefined;
    this.list = this.makePicker();
  }

  private showEditor(): void {
    this.scene = "editor";
    if (this.editor !== undefined) this.editor.focused = false;
    this.editor = undefined;
    this.list = this.makeEditor();
  }

  private async useProfile(name: string): Promise<void> {
    if (this.usePending) return;
    this.usePending = true;
    try {
      setActiveProfile(this.options.agentDir, name);
      await this.options.onUse(name);
      const effective = this.options.activeProfile();
      if (effective === name) {
        this.options.onNotice(`profile: ${name}`, "info");
      } else {
        this.options.onNotice(
          `profile: ${name} saved; effective profile remains ${effective} due to project profile pin`,
          "warning",
        );
      }
    } catch (error: unknown) {
      this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
    } finally {
      this.usePending = false;
    }
  }
}

function profileDescription(body: Readonly<Record<string, unknown>> | undefined): string {
  if (body === undefined) return "unreadable";
  const description = body["description"];
  if (typeof description === "string" && description !== "") return description;
  const model = body["model"];
  return typeof model === "string" && model !== "" ? model : "profile settings";
}

function profileFields(entries: readonly [string, unknown][], width: number): string[] {
  if (entries.length === 0) return [theme.fg("muted", "inherits all code defaults")];
  const keyWidth = Math.min(18, Math.max(...entries.map(([key]) => visibleWidth(key))));
  const valueWidth = Math.max(10, width - keyWidth - 3);
  const lines: string[] = [];
  for (const [key, value] of entries) {
    const label = `${key}${" ".repeat(Math.max(0, keyWidth - visibleWidth(key)))}`;
    const wrapped = wrapTextWithAnsi(profileFieldValue(value), valueWidth);
    wrapped.forEach((segment, index) => {
      const prefix = index === 0 ? `${theme.fg("accent", label)}  ` : " ".repeat(keyWidth + 2);
      lines.push(`${prefix}${theme.fg("muted", segment)}`);
    });
  }
  return lines;
}

function compactValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.length === 0 ? "[]" : `[${value.length} items]`;
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function profileFieldValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "empty list";
    return value.map(compactValue).join(", ");
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "empty object";
    return entries.map(([innerKey, inner]) => `${innerKey}: ${compactValue(inner)}`).join(", ");
  }
  return String(value);
}

function padVisible(value: string, width: number): string {
  return `${value}${" ".repeat(Math.max(0, width - visibleWidth(value)))}`;
}

function nextProfileName(base: string, names: readonly string[]): string {
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${base}-${index}`;
    if (!names.includes(candidate) && isProfileName(candidate)) return candidate;
  }
  throw new Error(`could not find an available duplicate name for ${base}`);
}
