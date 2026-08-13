import {
  type Component,
  type RenderContext,
  type SelectListLayoutOptions,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { Picker, type PickerItem, type PickerSelection } from "../../../core/tui/picker.ts";
import type { Binding } from "../../../core/tui/list-surface-event.ts";
import { legendLine } from "../../../core/tui/legend.ts";
import {
  padVisible,
  profileDescription,
  profileFacetLines,
  profileFacets,
  profilePurpose,
} from "./profile-inspector.ts";
import { type ProfileSettingsComponent, type ProfileRepairComponent } from "./profile-settings.ts";
import { starterProfileDisplayName } from "../../../core/starter-profiles.ts";
import { theme } from "../theme/theme.ts";
import { cloneProfile } from "../../../core/profile-clone.ts";
import {
  isProfileName,
  readProfileDocument,
  renameProfileDocument,
  writeProfileDocument,
} from "../../../core/profile.ts";

export type ProfileWorkspaceScene = "browse" | "fields" | "name" | "source" | "delete";
export type ProfileWorkspaceFocus = "profiles" | "actions" | "fields";
export type ProfileWorkspaceNameMode = "create" | "duplicate" | "rename";
export type ProfileWorkspaceFields = ProfileSettingsComponent | ProfileRepairComponent;

export const PROFILE_LIST_ROWS = 10;
const PROFILE_SPLIT_COLUMNS = 60;
const PROFILE_MIN_COLUMNS = 20;
const SIDEBAR_MIN_COLUMNS = 24;
const SIDEBAR_MAX_COLUMNS = 48;
export const PROFILE_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 22,
};
const CANCEL = "__cancel__";

const PROFILE_PREVIEW_BINDING: Binding = {
  kind: "move",
  capability: "cursor",
  keys: [
    ["\x1b[A", -1],
    ["\x1b[B", 1],
  ],
  keyHint: "↑↓",
  pointers: ["wheel"],
  pointerHint: "wheel",
  action: "preview",
};
const PROFILE_USE_BINDING: Binding = {
  kind: "activate",
  capability: "commit",
  keys: [["\r", 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "use",
};
const PROFILE_ACTIONS_BINDING: Binding = {
  kind: "point",
  capability: "pin",
  keys: [["\t", 0]],
  keyHint: "tab",
  pointers: ["click"],
  pointerHint: "click",
  action: "actions",
};
const PROFILE_SEARCH_BINDING: Binding = {
  kind: "text",
  capability: "type",
  keys: [["/", 0]],
  keyHint: "/",
  pointers: [],
  pointerHint: "",
  action: "search",
};
const PROFILE_EDIT_BINDING: Binding = {
  kind: "activate",
  capability: "commit",
  keys: [["e", 0]],
  keyHint: "e",
  pointers: [],
  pointerHint: "",
  action: "edit",
};
const PROFILE_NEW_BINDING: Binding = {
  kind: "activate",
  capability: "commit",
  keys: [["n", 0]],
  keyHint: "n",
  pointers: [],
  pointerHint: "",
  action: "new",
};
const PROFILE_BACK_BINDING: Binding = {
  kind: "cancel",
  capability: "dismiss",
  keys: [["\x1b", 0]],
  keyHint: "esc",
  pointers: [],
  pointerHint: "",
  action: "back",
};

function profileCommitBinding(action: string): Binding {
  return {
    kind: "activate",
    capability: "commit",
    keys: [["\r", 0]],
    keyHint: "enter",
    pointers: ["click"],
    pointerHint: "click",
    action,
  };
}

function profileLegend(bindings: readonly Binding[], width: number): string {
  return theme.fg("muted", legendLine(bindings, width));
}

export interface ProfileWorkspaceListOptions {
  readonly names: readonly string[];
  readonly selected: string | undefined;
  readonly activeProfile: string;
  readonly readProfile: (name: string) => Readonly<Record<string, unknown>> | undefined;
  readonly isStored: (name: string) => boolean;
  readonly profileStatus: (name: string) => string;
  readonly onSelectionChange: (name: string) => void;
  readonly onUse: (name: string) => void | Promise<void>;
  readonly onClose: () => void;
}

interface SharedProfilePickerOptions {
  readonly items: readonly PickerItem<string>[];
  readonly selected?: string;
  readonly maxVisibleRows: number;
  readonly layout: SelectListLayoutOptions;
  readonly emptyState?: string;
  readonly onSelectionChange?: (selection: PickerSelection<string>) => void;
  readonly onSelect: (selection: PickerSelection<string>) => void;
  readonly onCancel: () => void;
}

export interface ProfileWorkspacePicker extends Component {
  getSelection(): PickerSelection<string> | undefined;
  handleInput(data: string): void;
  setMaxVisible(rows: number): void;
}

class SharedProfilePicker implements ProfileWorkspacePicker {
  private readonly options: SharedProfilePickerOptions;
  private picker: Picker<string>;
  private selected: string | undefined;
  private maxVisibleRows: number;

  constructor(options: SharedProfilePickerOptions) {
    this.options = options;
    this.selected = options.selected;
    this.maxVisibleRows = options.maxVisibleRows;
    this.picker = this.createPicker();
  }

  getSelection(): PickerSelection<string> | undefined {
    return this.picker.getSelection();
  }

  setMaxVisible(rows: number): void {
    const next = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 1;
    if (next === this.maxVisibleRows) return;
    this.selected = this.picker.getSelection()?.value;
    this.maxVisibleRows = next;
    this.picker = this.createPicker();
  }

  handleInput(data: string): void {
    this.picker.handleInput(data);
  }

  invalidate(): void {
    this.picker.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.picker.render(width, context);
  }

  private createPicker(): Picker<string> {
    const common = {
      items: this.options.items,
      maxVisibleRows: this.maxVisibleRows,
      layout: this.options.layout,
      legend: false as const,
      ...(this.options.emptyState === undefined ? {} : { emptyState: this.options.emptyState }),
      onSelectionChange: (selection: PickerSelection<string>): void => {
        this.selected = selection.value;
        this.options.onSelectionChange?.(selection);
      },
      onSelect: (selection: PickerSelection<string>): void => {
        this.selected = selection.value;
        this.options.onSelect(selection);
      },
      onCancel: this.options.onCancel,
    };
    return this.selected === undefined
      ? new Picker({ ...common, selectedIndex: 0 })
      : new Picker({ ...common, selectedValue: this.selected });
  }
}

export function makeProfilePicker(options: ProfileWorkspaceListOptions): ProfileWorkspacePicker {
  const items = options.names.map((name) => {
    const body = options.readProfile(name);
    const stored = options.isStored(name);
    const status = options.profileStatus(name);
    return {
      value: name,
      label: `${starterProfileDisplayName(name)}${status === "" ? "" : ` · ${status}`}`,
      description:
        body === undefined
          ? stored
            ? "profile file is unreadable; repair or retire it"
            : "project pin references a missing profile file"
          : profileDescription(body),
      ...(stored ? {} : { disabled: true }),
    };
  });
  const selected = options.selected ?? options.activeProfile;
  return new SharedProfilePicker({
    items,
    ...(options.names.includes(selected) ? { selected } : {}),
    maxVisibleRows: PROFILE_LIST_ROWS,
    layout: { ...PROFILE_LIST_LAYOUT, regionIdPrefix: "select-item" },
    emptyState: "no profiles yet",
    onSelectionChange: (selection) => options.onSelectionChange(selection.value),
    onSelect: (selection) => {
      if (selection.item.disabled !== true) void options.onUse(selection.value);
    },
    onCancel: options.onClose,
  });
}

export function makeProfileActionList(options: {
  readonly selected: string | undefined;
  readonly names: readonly string[];
  readonly activeProfile: string;
  readonly readProfile: (name: string) => Readonly<Record<string, unknown>> | undefined;
  readonly isStored: (name: string) => boolean;
  readonly onAction: (action: string) => void;
  readonly onCancel: () => void;
}): ProfileWorkspacePicker | undefined {
  const name = options.selected;
  if (name === undefined || !options.names.includes(name)) return undefined;
  const body = options.readProfile(name);
  const stored = options.isStored(name);
  const items = [
    {
      value: "use",
      label: "use profile",
      description:
        name === options.activeProfile ? "already active here" : "activate in this session",
      disabled: body === undefined,
    },
    {
      value: "edit",
      label: "edit settings",
      description: "browse every typed profile control",
      disabled: body === undefined,
    },
    {
      value: "repair",
      label: "repair profile",
      description: "replace the unreadable document; keep the original as a backup",
      disabled: !stored || body !== undefined,
    },
    {
      value: "prompt",
      label: "edit system prompt",
      description: "write this profile's instructions in one multiline editor",
      disabled: body === undefined,
    },
    {
      value: "duplicate",
      label: "duplicate",
      description: "create a sanitized copy and open its settings",
      disabled: body === undefined,
    },
    {
      value: "new",
      label: "new profile",
      description: "name a profile, then choose a starting point",
    },
    {
      value: "rename",
      label: "rename",
      description: "change the profile name without changing its document",
      disabled: !stored,
    },
    {
      value: "delete",
      label: "delete",
      description: "retire it to a timestamped backup",
      disabled: options.names.filter(options.isStored).length <= 1,
    },
    {
      value: "global",
      label: "set global default",
      description: "change only the global profile selection",
      disabled: body === undefined,
    },
  ];
  return new SharedProfilePicker({
    items,
    maxVisibleRows: items.length,
    layout: { ...PROFILE_LIST_LAYOUT, regionIdPrefix: "profile-action-item" },
    onSelect: (selection) => options.onAction(selection.value),
    onCancel: options.onCancel,
  });
}

export function makeProfileStartingPointList(options: {
  readonly agentDir: string;
  readonly name: string;
  readonly selected: string | undefined;
  readonly activeProfile: string;
  readonly globalProfile: string | undefined;
  readonly onSelect: (source: string | undefined) => void;
  readonly onCancel: () => void;
}): ProfileWorkspacePicker {
  const choices = [
    {
      value: "blank",
      label: "blank",
      description: "start empty; every unset field inherits the default",
    },
  ];
  const seen = new Set<string>();
  const addSource = (value: string | undefined, label: string, description: string): void => {
    if (
      value === undefined ||
      value === options.name ||
      seen.has(value) ||
      readProfileDocument(options.agentDir, value) === undefined
    )
      return;
    seen.add(value);
    choices.push({
      value,
      label,
      description: `${description} · credentials and live state are omitted`,
    });
  };
  addSource(options.selected, "selected profile", "copy the profile currently previewed");
  addSource(options.activeProfile, "active here", "copy the profile this session is using");
  addSource(options.globalProfile, "global default", "copy the profile in state.json");
  return new SharedProfilePicker({
    items: choices,
    maxVisibleRows: choices.length,
    layout: { ...PROFILE_LIST_LAYOUT, regionIdPrefix: "profile-source-item" },
    onSelect: (selection) =>
      options.onSelect(selection.value === "blank" ? undefined : selection.value),
    onCancel: options.onCancel,
  });
}

export function makeProfileDeleteList(options: {
  readonly name: string;
  readonly storedNames: readonly string[];
  readonly activeProfile: string;
  readonly globalProfile: string | undefined;
  readonly projectPinnedProfile: string | undefined;
  readonly onDelete: (successor?: string) => void;
  readonly onCancel: () => void;
}): ProfileWorkspacePicker {
  const needsSuccessor =
    options.name === options.activeProfile ||
    options.name === options.globalProfile ||
    options.name === options.projectPinnedProfile;
  const items = [
    { value: CANCEL, label: "cancel", description: "keep this profile" },
    ...(needsSuccessor
      ? options.storedNames
          .filter((candidate) => candidate !== options.name)
          .map((candidate) => ({
            value: `successor:${candidate}`,
            label: `delete and use ${starterProfileDisplayName(candidate)}`,
            description: `make ${candidate} the replacement profile`,
          }))
      : [{ value: "delete", label: "delete profile", description: "move it to backup" }]),
  ];
  return new SharedProfilePicker({
    items,
    maxVisibleRows: Math.min(items.length, PROFILE_LIST_ROWS),
    layout: { ...PROFILE_LIST_LAYOUT, regionIdPrefix: "profile-delete-item" },
    onSelect: (selection) => {
      if (selection.value === CANCEL) options.onCancel();
      else if (selection.value === "delete") options.onDelete();
      else options.onDelete(selection.value.slice("successor:".length));
    },
    onCancel: options.onCancel,
  });
}

type ProfileNotice = (message: string, level: "info" | "warning" | "error") => void;

export function commitProfileName(options: {
  readonly agentDir: string;
  readonly name: string;
  readonly source: string | undefined;
  readonly mode: ProfileWorkspaceNameMode;
  readonly existingNames: readonly string[];
  readonly projectPinnedProfile: string | undefined;
  readonly setProjectProfile: (name: string) => void;
  readonly onNotice: ProfileNotice;
  readonly onRename: (name: string) => void;
  readonly onDuplicate: (name: string) => void;
  readonly onCreate: (name: string) => void;
}): void {
  const { name, source } = options;
  if (
    !isProfileName(name) ||
    options.existingNames.some((candidate) => candidate !== source && candidate === name)
  ) {
    options.onNotice(
      "profile: use a unique name with letters, digits, dot, dash, or underscore",
      "warning",
    );
    return;
  }
  try {
    if (options.mode === "rename") {
      if (source === undefined) return;
      const pinned = source === options.projectPinnedProfile;
      renameProfileDocument(options.agentDir, source, name);
      if (pinned) {
        try {
          options.setProjectProfile(name);
        } catch (error: unknown) {
          renameProfileDocument(options.agentDir, name, source);
          throw error;
        }
      }
      options.onNotice(
        `profile: renamed ${source} to ${name}; other project pins are not discoverable here`,
        "warning",
      );
      options.onRename(name);
      return;
    }
    if (options.mode === "duplicate") {
      if (source === undefined) return;
      const result = cloneProfile(options.agentDir, source, name);
      const suffix =
        result.omittedKeys.length === 0
          ? ""
          : `; omitted ${result.omittedKeys.length} credential or live runtime fields`;
      options.onNotice(`profile: duplicated ${source} to ${name}${suffix}`, "info");
      options.onDuplicate(name);
      return;
    }
    options.onCreate(name);
  } catch (error: unknown) {
    options.onNotice(error instanceof Error ? error.message : String(error), "error");
  }
}

export function createProfileFromSource(options: {
  readonly agentDir: string;
  readonly name: string;
  readonly source: string | undefined;
  readonly onNotice: ProfileNotice;
  readonly onDone: (name: string) => void;
}): void {
  try {
    if (options.source === undefined) {
      writeProfileDocument(options.agentDir, options.name, {});
      options.onNotice(`profile: created ${options.name}`, "info");
    } else {
      const result = cloneProfile(options.agentDir, options.source, options.name);
      const suffix =
        result.omittedKeys.length === 0
          ? ""
          : `; omitted ${result.omittedKeys.length} credential or live runtime fields`;
      options.onNotice(`profile: created ${options.name} from ${options.source}${suffix}`, "info");
    }
    options.onDone(options.name);
  } catch (error: unknown) {
    options.onNotice(error instanceof Error ? error.message : String(error), "error");
  }
}

export interface ProfileWorkspaceRenderState {
  readonly scene: ProfileWorkspaceScene;
  readonly focus: ProfileWorkspaceFocus;
  readonly selected: string | undefined;
  readonly nameInput: string;
  readonly nameMode: ProfileWorkspaceNameMode;
  readonly creationSource: string | undefined;
  readonly activeProfile: string;
  readonly globalProfile: string | undefined;
  readonly projectPinnedProfile: string | undefined;
  readonly agentDir: string;
  readonly list: ProfileWorkspacePicker;
  readonly actionList: ProfileWorkspacePicker | undefined;
  readonly sourceList: ProfileWorkspacePicker | undefined;
  readonly deleteList: ProfileWorkspacePicker | undefined;
  readonly fields: Component | undefined;
  readonly profileNames: readonly string[];
  readonly isStored: (name: string) => boolean;
  readonly profileStatus: (name: string) => string;
  readonly onPointerFocus: (focus: ProfileWorkspaceFocus) => void;
}

function focusContext(
  state: ProfileWorkspaceRenderState,
  context: RenderContext | undefined,
  focus: ProfileWorkspaceFocus,
): RenderContext | undefined {
  if (context === undefined) return undefined;
  const wrap = (current: RenderContext): RenderContext => ({
    publish: (region) =>
      current.publish({
        ...region,
        handlePointer: (intent) => {
          state.onPointerFocus(focus);
          region.handlePointer(intent);
        },
      }),
    offset: (rows, columns = 0) => wrap(current.offset(rows, columns)),
  });
  return wrap(context);
}

export function renderProfileWorkspace(
  state: ProfileWorkspaceRenderState,
  width: number,
  context?: RenderContext,
): string[] {
  if (width <= PROFILE_MIN_COLUMNS)
    return [
      theme.fg("warning", truncateToWidth("profiles: widen terminal to 20 columns", width, "…")),
      theme.fg("muted", truncateToWidth("esc back", width, "…")),
    ];
  if (state.scene === "name") return renderName(state, width);
  if (state.scene === "source") return renderSource(state, width, context);
  if (state.scene === "delete") return renderDelete(state, width, context);
  if (state.scene === "fields") {
    if (width < PROFILE_SPLIT_COLUMNS)
      return (
        state.fields?.render(width, focusContext(state, context, "fields")) ?? [
          theme.fg("warning", "profile: editor unavailable"),
        ]
      );
    return renderFieldsSplit(state, width, context);
  }
  return width < PROFILE_SPLIT_COLUMNS
    ? renderBrowseNarrow(state, width, context)
    : renderBrowseSplit(state, width, context);
}

function renderBrowseSplit(
  state: ProfileWorkspaceRenderState,
  width: number,
  context?: RenderContext,
): string[] {
  const header = [
    theme.bold(theme.fg("accent", "profiles")),
    profileLegend(
      [
        PROFILE_PREVIEW_BINDING,
        PROFILE_USE_BINDING,
        PROFILE_ACTIONS_BINDING,
        PROFILE_SEARCH_BINDING,
        PROFILE_BACK_BINDING,
      ],
      width,
    ),
  ];
  const sidebarWidth = Math.min(
    SIDEBAR_MAX_COLUMNS,
    Math.max(SIDEBAR_MIN_COLUMNS, Math.floor(width * 0.4)),
  );
  const detailWidth = Math.max(24, width - sidebarWidth - 3);
  const listLines = state.list.render(
    sidebarWidth,
    focusContext(state, context?.offset(header.length, 0), "profiles"),
  );
  const detail = renderDetail(
    state,
    state.list.getSelection()?.value,
    detailWidth,
    context?.offset(header.length, sidebarWidth + 3),
  );
  return [...header, ...joinColumns(listLines, detail, sidebarWidth, detailWidth)];
}

function renderBrowseNarrow(
  state: ProfileWorkspaceRenderState,
  width: number,
  context?: RenderContext,
): string[] {
  const header = [
    theme.bold(theme.fg("accent", "profiles")),
    profileLegend(
      [
        PROFILE_PREVIEW_BINDING,
        PROFILE_USE_BINDING,
        PROFILE_EDIT_BINDING,
        PROFILE_NEW_BINDING,
        PROFILE_BACK_BINDING,
      ],
      width,
    ),
  ];
  if (state.profileNames.length === 0)
    return [
      ...header,
      "",
      theme.fg("muted", "no profiles yet"),
      theme.fg("dim", "n create profile"),
    ];
  const listLines = state.list.render(
    width,
    focusContext(state, context?.offset(header.length, 0), "profiles"),
  );
  const detail = renderDetail(
    state,
    state.list.getSelection()?.value,
    width,
    context?.offset(header.length + listLines.length + 2, 0),
  );
  return [...header, ...listLines, "", ...detail];
}

function renderFieldsSplit(
  state: ProfileWorkspaceRenderState,
  width: number,
  context?: RenderContext,
): string[] {
  const header = [
    theme.bold(theme.fg("accent", "profiles")),
    theme.fg(
      "muted",
      truncateToWidth(
        `editing ${state.selected ?? "profile"} · list stays visible · ${legendLine([PROFILE_BACK_BINDING], width)}`,
        width,
        "…",
      ),
    ),
  ];
  const sidebarWidth = Math.min(
    SIDEBAR_MAX_COLUMNS,
    Math.max(SIDEBAR_MIN_COLUMNS, Math.floor(width * 0.4)),
  );
  const detailWidth = Math.max(24, width - sidebarWidth - 3);
  const listLines = state.list.render(
    sidebarWidth,
    focusContext(state, context?.offset(header.length, 0), "profiles"),
  );
  const fields = state.fields?.render(
    detailWidth,
    focusContext(state, context?.offset(header.length, sidebarWidth + 3), "fields"),
  ) ?? [theme.fg("warning", "profile: editor unavailable")];
  return [...header, ...joinColumns(listLines, fields, sidebarWidth, detailWidth)];
}

function joinColumns(
  left: readonly string[],
  right: readonly string[],
  leftWidth: number,
  rightWidth: number,
): string[] {
  const rows = Math.max(left.length, right.length);
  return Array.from({ length: rows }, (_, index) => {
    const leftLine = padVisible(truncateToWidth(left[index] ?? "", leftWidth, "…"), leftWidth);
    const rightLine = truncateToWidth(right[index] ?? "", rightWidth, "…");
    return `${leftLine} │ ${rightLine}`;
  });
}

function renderDetail(
  state: ProfileWorkspaceRenderState,
  selection: string | undefined,
  width: number,
  context?: RenderContext,
): string[] {
  if (selection === undefined) return [theme.fg("muted", "n create a profile")];
  const body = readProfile(state.agentDir, selection);
  const status = state.profileStatus(selection);
  const detail =
    body === undefined
      ? [
          theme.bold(theme.fg("warning", truncateToWidth(selection, width, "…"))),
          theme.fg(
            "warning",
            state.isStored(selection)
              ? "profile document is unreadable"
              : "profile file is missing",
          ),
          theme.fg("muted", "choose repair, rename, or delete from actions"),
        ]
      : [
          theme.bold(theme.fg("accent", truncateToWidth(selection, width, "…"))),
          ...wrapTextWithAnsi(profilePurpose(body), width).map((line) => theme.fg("text", line)),
          theme.fg("muted", status === "" ? "available profile" : status),
          "",
          ...profileFacetLines(profileFacets(body), width),
          "",
          theme.fg(
            "dim",
            legendLine(
              [
                PROFILE_USE_BINDING,
                PROFILE_EDIT_BINDING,
                { ...PROFILE_SEARCH_BINDING, action: "search all profile fields" },
              ],
              width,
            ),
          ),
        ];
  if (state.actionList === undefined) return detail;
  const prefix = [
    "",
    theme.bold(theme.fg("accent", "actions")),
    theme.fg("dim", "click an action or use its keyboard shortcut"),
  ];
  return [
    ...detail,
    ...prefix,
    ...state.actionList.render(
      width,
      focusContext(state, context?.offset(detail.length + prefix.length, 0), "actions"),
    ),
  ];
}

function renderName(state: ProfileWorkspaceRenderState, width: number): string[] {
  const title =
    state.nameMode === "rename"
      ? `profiles · rename ${state.creationSource ?? "profile"}`
      : state.nameMode === "duplicate"
        ? "profiles · duplicate profile"
        : "profiles · create profile";
  const source =
    state.nameMode === "duplicate"
      ? `starting point: ${state.creationSource ?? "selected profile"} · credentials and live state are omitted`
      : "starting point: choose blank, selected, active here, or global default next";
  return [
    theme.bold(theme.fg("accent", truncateToWidth(title, width, "…"))),
    theme.fg(
      "muted",
      truncateToWidth(
        `name the profile; ${legendLine([profileCommitBinding("create and edit"), PROFILE_BACK_BINDING], width)}`,
        width,
        "…",
      ),
    ),
    "",
    theme.fg("dim", "name"),
    theme.fg("text", truncateToWidth(`> ${state.nameInput}`, width, "…")),
    "",
    theme.fg("muted", truncateToWidth(source, width, "…")),
    theme.fg(
      "dim",
      truncateToWidth("letters, digits, dot, dash, underscore · 48 characters max", width, "…"),
    ),
  ];
}

function renderSource(
  state: ProfileWorkspaceRenderState,
  width: number,
  context?: RenderContext,
): string[] {
  return [
    theme.bold(
      theme.fg(
        "accent",
        truncateToWidth(`profiles · starting point for ${state.nameInput}`, width, "…"),
      ),
    ),
    theme.fg(
      "muted",
      truncateToWidth(
        `choose a starting point · ${legendLine([profileCommitBinding("continue"), PROFILE_BACK_BINDING], width)}`,
        width,
        "…",
      ),
    ),
    "",
    ...(state.sourceList?.render(width, focusContext(state, context?.offset(3, 0), "fields")) ??
      []),
  ];
}

function renderDelete(
  state: ProfileWorkspaceRenderState,
  width: number,
  context?: RenderContext,
): string[] {
  const name = state.selected ?? "profile";
  const needsSuccessor =
    name === state.activeProfile ||
    name === state.projectPinnedProfile ||
    name === state.globalProfile;
  const reason = needsSuccessor
    ? "choose a successor before this profile is retired"
    : "choose delete or cancel; the original becomes a timestamped backup";
  return [
    theme.bold(theme.fg("warning", truncateToWidth(`profiles · delete ${name}?`, width, "…"))),
    theme.fg("muted", truncateToWidth(reason, width, "…")),
    "",
    ...(state.deleteList?.render(width, focusContext(state, context?.offset(3, 0), "fields")) ??
      []),
  ];
}

function readProfile(
  agentDir: string,
  name: string,
): Readonly<Record<string, unknown>> | undefined {
  return readProfileDocument(agentDir, name);
}
