import {
  type Component,
  type RenderContext,
  SelectList,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import {
  isProfileName,
  listProfileNames,
  readProfileDocument,
  retireProfileDocument,
  setActiveProfile,
  writeProfileDocument,
} from "../../../core/profile.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";

const NEW_PROFILE = "__new_profile__";
const DELETE_PROFILE = "__delete_profile__";
const CANCEL = "__cancel__";
const PROFILE_LIST_ROWS = 10;
const INSPECTOR_COLUMNS = 80;
const SIDEBAR_COLUMNS = 28;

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
  private profileInput = "";
  private usePending = false;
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
    if (this.scene === "create" || this.scene === "edit") {
      const title =
        this.scene === "create"
          ? "profiles · new"
          : `profile · ${this.selected ?? "unknown"} · edit`;
      const hint =
        this.scene === "create"
          ? "type a name; enter create; esc back"
          : "edit JSON object; enter save; esc discard";
      return [
        theme.bold(theme.fg("accent", truncateToWidth(title, width, ""))),
        theme.fg("muted", truncateToWidth(hint, width, "")),
        theme.fg(
          "text",
          truncateToWidth(
            `> ${this.scene === "create" ? this.nameInput : this.profileInput}`,
            width,
            "",
          ),
        ),
      ];
    }
    const listLines = this.list.render(width, context?.offset(header.length, 0));
    if (width < INSPECTOR_COLUMNS || this.scene === "delete") return [...header, ...listLines];
    return this.renderWithInspector(width, header, listLines);
  }

  handleInput(data: string): void {
    if (this.scene === "create") {
      this.handleNameInput(data);
      return;
    }
    if (this.scene === "edit") {
      this.handleProfileInput(data);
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
  private renderWithInspector(width: number, header: string[], listLines: string[]): string[] {
    const sidebarWidth = Math.min(SIDEBAR_COLUMNS, Math.max(20, Math.floor(width * 0.32)));
    const inspectorWidth = Math.max(20, width - sidebarWidth - 3);
    const selected = this.scene === "picker" ? this.selectedProfileName() : this.selected;
    const inspector = this.inspectorLines(selected, inspectorWidth);
    const rows = Math.max(listLines.length, inspector.length);
    const body: string[] = [];
    for (let index = 0; index < rows; index += 1) {
      const sidebar = listLines[index] ?? "";
      const detail = inspector[index] ?? "";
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
      theme.fg("muted", "arrows choose · enter/click opens actions"),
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
      this.profileInput = JSON.stringify(body);
      this.scene = "edit";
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

  private handleProfileInput(data: string): void {
    if (data === "\u001b") {
      this.showEditor();
      return;
    }
    if (data === "\r" || data === "\n") {
      const name = this.selected;
      if (name === undefined) return;
      try {
        const document = parseProfileDocument(this.profileInput);
        writeProfileDocument(this.options.agentDir, name, document);
        this.options.onNotice(`profile: ${name} saved`, "info");
        this.showEditor();
      } catch (error: unknown) {
        this.options.onNotice(error instanceof Error ? error.message : String(error), "error");
      }
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.profileInput = [...this.profileInput].slice(0, -1).join("");
      return;
    }
    if (data.length === 1 && data >= " ") this.profileInput += data;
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
    this.list = this.makePicker();
  }

  private showEditor(): void {
    this.scene = "editor";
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
  return entries.map(([key, value]) => {
    const detail = profileFieldValue(value);
    return truncateToWidth(`${key}  ${detail}`, width, "");
  });
}

function profileFieldValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return value.length === 0 ? "empty list" : `${value.length} values`;
  if (typeof value === "object") return "configured";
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
