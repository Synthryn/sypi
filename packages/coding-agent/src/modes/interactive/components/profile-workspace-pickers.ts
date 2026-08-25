import type { RenderContext, SelectListLayoutOptions } from "@synthryn/sypi-tui";
import { Picker, type PickerItem, type PickerSelection } from "../../../core/tui/picker.ts";
import { starterProfileDisplayName } from "../../../core/starter-profiles.ts";
import { readProfileDocument } from "../../../core/profile.ts";
import { profileDescription } from "./profile-inspector.ts";
import {
  CANCEL,
  PROFILE_LIST_LAYOUT,
  PROFILE_LIST_ROWS,
  type ProfileWorkspaceListOptions,
  type ProfileWorkspacePicker,
} from "./profile-workspace-shared.ts";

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
