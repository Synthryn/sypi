/**
 * TUI component for managing package resources (enable/disable)
 */

import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import {
  type Component,
  Container,
  type Focusable,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  Spacer,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import type {
  PathMetadata,
  ResolvedPaths,
  ResolvedResource,
} from "../../../core/package-manager.ts";
import type { PackageSource, SettingsManager } from "../../../core/settings-manager.ts";
import type { Binding } from "../../../core/tui/list-surface-event.ts";
import { legendLine } from "../../../core/tui/legend.ts";
import type { PickerItem } from "../../../core/tui/picker.ts";
import { SearchablePicker } from "../../../core/tui/searchable-picker.ts";
import { TextPrompt } from "../../../core/tui/text-prompt.ts";
import { canonicalizePath, isLocalPath, resolvePath } from "../../../utils/paths.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

type ResourceType = "extensions" | "skills" | "prompts" | "themes";
type TopLevelResourceType = Exclude<ResourceType, "extensions">;
type ConfigWriteScope = "global" | "project";
type SettingsScope = "user" | "project";
type ProjectOverrideState = "inherit" | "load" | "unload";
export type ScopedResolvedPaths = Record<ConfigWriteScope, ResolvedPaths>;

const RESOURCE_TYPES = [
  "extensions",
  "skills",
  "prompts",
  "themes",
] as const satisfies readonly ResourceType[];

const RESOURCE_TYPE_LABELS: Record<ResourceType, string> = {
  extensions: "extensions",
  skills: "skills",
  prompts: "prompts",
  themes: "themes",
};

const CONFIG_SWITCH_BINDING: Binding = {
  kind: "point",
  capability: "type",
  keys: [["\t", 0]],
  keyHint: "tab",
  pointers: [],
  pointerHint: "",
  action: "switch",
};

const CONFIG_MOVE_BINDING: Binding = {
  kind: "move",
  capability: "cursor",
  keys: [
    ["\x1b[A", -1],
    ["\x1b[B", 1],
    ["\x1b[5~", -1],
    ["\x1b[6~", 1],
  ],
  keyHint: "↑↓/pgup/pgdn",
  pointers: ["wheel"],
  pointerHint: "wheel",
  action: "move",
};

const CONFIG_DISMISS_BINDING: Binding = {
  kind: "cancel",
  capability: "dismiss",
  keys: [["\x1b", 0]],
  keyHint: "esc",
  pointers: [],
  pointerHint: "",
  action: "close",
};

function configBindings(
  writeScope: ConfigWriteScope,
  projectModeAvailable: boolean,
): readonly Binding[] {
  const action: Binding = {
    kind: "activate",
    capability: "commit",
    keys: [
      [" ", 0],
      ["\r", 0],
    ],
    keyHint: "space/enter",
    pointers: ["click"],
    pointerHint: "click",
    action: writeScope === "project" ? "cycle inherit/+/-" : "toggle",
  };
  return [
    ...(projectModeAvailable ? [CONFIG_SWITCH_BINDING] : []),
    CONFIG_MOVE_BINDING,
    action,
    CONFIG_DISMISS_BINDING,
  ];
}

interface ResourceItem {
  path: string;
  enabled: boolean;
  metadata: PathMetadata;
  resourceType: ResourceType;
  displayName: string;
}

interface ResourceSubgroup {
  type: ResourceType;
  label: string;
  items: ResourceItem[];
}

interface ResourceGroup {
  key: string;
  label: string;
  scope: "user" | "project" | "temporary";
  origin: "package" | "top-level";
  source: string;
  subgroups: ResourceSubgroup[];
}

function formatBaseDir(baseDir: string): string {
  const homeDir = homedir();
  let displayPath: string;

  if (baseDir === homeDir) {
    displayPath = "~";
  } else if (baseDir.startsWith(homeDir)) {
    // Replace home prefix with ~, normalize separators for display
    const rest = baseDir.slice(homeDir.length);
    displayPath = `~${rest.replace(/\\/g, "/")}`;
  } else {
    displayPath = baseDir.replace(/\\/g, "/");
  }

  return displayPath.endsWith("/") ? displayPath : `${displayPath}/`;
}

function getGroupLabel(metadata: PathMetadata, agentDir: string): string {
  if (metadata.origin === "package") {
    return `${metadata.source} (${metadata.scope})`;
  }
  // Top-level resources
  if (metadata.source === "auto") {
    if (metadata.baseDir) {
      return metadata.scope === "user"
        ? `user (${formatBaseDir(metadata.baseDir)})`
        : `project (${formatBaseDir(metadata.baseDir)})`;
    }
    return metadata.scope === "user"
      ? `user (${formatBaseDir(agentDir)})`
      : `project (${CONFIG_DIR_NAME}/)`;
  }
  return metadata.scope === "user" ? "user settings" : "project settings";
}

function buildGroups(resolved: ResolvedPaths, agentDir: string): ResourceGroup[] {
  const groupMap = new Map<string, ResourceGroup>();

  const addToGroup = (resources: ResolvedResource[], resourceType: ResourceType) => {
    for (const res of resources) {
      const { path, enabled, metadata } = res;
      const groupKey = `${metadata.origin}:${metadata.scope}:${metadata.source}:${metadata.baseDir ?? ""}`;

      let group = groupMap.get(groupKey);
      if (!group) {
        group = {
          key: groupKey,
          label: getGroupLabel(metadata, agentDir),
          scope: metadata.scope,
          origin: metadata.origin,
          source: metadata.source,
          subgroups: [],
        };
        groupMap.set(groupKey, group);
      }

      let subgroup = group.subgroups.find((sg) => sg.type === resourceType);
      if (!subgroup) {
        subgroup = {
          type: resourceType,
          label: RESOURCE_TYPE_LABELS[resourceType],
          items: [],
        };
        group.subgroups.push(subgroup);
      }

      const fileName = basename(path);
      const parentFolder = basename(dirname(path));
      let displayName: string;
      if (resourceType === "extensions" && parentFolder !== "extensions") {
        displayName = `${parentFolder}/${fileName}`;
      } else if (resourceType === "skills" && fileName === "SKILL.md") {
        displayName = parentFolder;
      } else {
        displayName = fileName;
      }
      subgroup.items.push({
        path,
        enabled,
        metadata,
        resourceType,
        displayName,
      });
    }
  };

  addToGroup(resolved.extensions, "extensions");
  addToGroup(resolved.skills, "skills");
  addToGroup(resolved.prompts, "prompts");
  addToGroup(resolved.themes, "themes");

  // Sort groups: packages first, then top-level; user before project
  const groups = Array.from(groupMap.values());
  groups.sort((a, b) => {
    if (a.origin !== b.origin) {
      return a.origin === "package" ? -1 : 1;
    }
    if (a.scope !== b.scope) {
      return a.scope === "user" ? -1 : 1;
    }
    return a.source.localeCompare(b.source);
  });

  // Sort subgroups within each group by type order, and items by name
  const typeOrder: Record<ResourceType, number> = {
    extensions: 0,
    skills: 1,
    prompts: 2,
    themes: 3,
  };
  for (const group of groups) {
    group.subgroups.sort((a, b) => typeOrder[a.type] - typeOrder[b.type]);
    for (const subgroup of group.subgroups) {
      subgroup.items.sort((a, b) => a.displayName.localeCompare(b.displayName));
    }
  }

  return groups;
}

type FlatEntry =
  | { type: "group"; group: ResourceGroup }
  | { type: "subgroup"; subgroup: ResourceSubgroup; group: ResourceGroup }
  | { type: "item"; item: ResourceItem };

class ConfigSelectorHeader implements Component {
  private writeScope: ConfigWriteScope;
  private projectModeAvailable: boolean;
  private readonly onSwitchMode: () => void;

  constructor(
    writeScope: ConfigWriteScope,
    projectModeAvailable: boolean,
    onSwitchMode: () => void,
  ) {
    this.writeScope = writeScope;
    this.projectModeAvailable = projectModeAvailable;
    this.onSwitchMode = onSwitchMode;
  }

  setWriteScope(writeScope: ConfigWriteScope): void {
    this.writeScope = writeScope;
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const title = theme.bold(
      this.writeScope === "project" ? "project local resources" : "global resources",
    );
    if (this.projectModeAvailable) {
      context?.publish({
        id: "config-scope-toggle",
        column: 0,
        row: 0,
        width: Math.max(1, Math.min(width, visibleWidth(title))),
        height: 1,
        clickOnly: true,
        handlePointer: (intent): void => {
          if (intent.kind === "activate") this.onSwitchMode();
        },
      });
    }
    const hintWidth = Math.max(1, width - visibleWidth(title) - 1);
    const hint = theme.fg(
      "muted",
      legendLine(configBindings(this.writeScope, this.projectModeAvailable), hintWidth),
    );
    const spacing = Math.max(1, width - visibleWidth(title) - visibleWidth(hint));
    const scopeHint =
      this.writeScope === "project"
        ? theme.fg(
            "muted",
            `${CONFIG_DIR_NAME}/settings.json · inherited global resources are dimmed`,
          )
        : theme.fg("muted", `~/${CONFIG_DIR_NAME}/agent/settings.json`);

    return [
      truncateToWidth(`${title}${" ".repeat(spacing)}${hint}`, width, ""),
      truncateToWidth(scopeHint, width, ""),
    ];
  }
}

class ResourceList implements Component, Focusable {
  readonly pointerPolicy = "full" as const;
  private groupsByScope: Record<ConfigWriteScope, ResourceGroup[]>;
  private flatItems: FlatEntry[] = [];
  private filteredItems: FlatEntry[] = [];
  private picker: SearchablePicker<ResourceItem>;
  private maxVisible: number;
  private settingsManager: SettingsManager;
  private cwd: string;
  private agentDir: string;
  private writeScope: ConfigWriteScope;
  private inheritedEnabledByKey: Map<string, boolean>;
  private readonly searchPrompt: TextPrompt;

  public onCancel?: () => void;
  public onToggle?: (item: ResourceItem, newEnabled: boolean) => void;
  public onSwitchMode?: () => void;

  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.searchPrompt.focused = value;
  }

  constructor(
    groupsByScope: Record<ConfigWriteScope, ResourceGroup[]>,
    settingsManager: SettingsManager,
    cwd: string,
    agentDir: string,
    terminalHeight?: number,
    writeScope: ConfigWriteScope = "global",
  ) {
    this.groupsByScope = groupsByScope;
    this.settingsManager = settingsManager;
    this.cwd = cwd;
    this.agentDir = agentDir;
    this.writeScope = writeScope;
    this.inheritedEnabledByKey = this.buildInheritedEnabledMap(groupsByScope.global);
    // 11 lines of chrome: top spacer + top border + spacer + header (2 lines) +
    // spacer + search input + blank line + scroll indicator + bottom spacer +
    // bottom border
    const chrome = 11;
    this.maxVisible = Math.max(5, (terminalHeight ?? 24) - chrome);
    this.buildFlatList();
    this.filterItems("");
    this.picker = this.createPicker();
    this.searchPrompt = new TextPrompt({
      theme,
      onSubmit: (): void => this.toggleSelectedResource(),
      onCancel: (): void => this.onCancel?.(),
    });
  }

  setWriteScope(writeScope: ConfigWriteScope): void {
    const query = this.picker.getQuery();
    const selectedKey = this.selectedResourceKey();
    this.writeScope = writeScope;
    this.buildFlatList();
    this.filterItems(query);
    const previous = this.picker;
    this.picker = this.createPicker(query, selectedKey);
    previous.dispose();
  }

  private get groups(): ResourceGroup[] {
    return this.groupsByScope[this.writeScope];
  }

  private createPicker(initialQuery = "", selectedKey?: string): SearchablePicker<ResourceItem> {
    const items = this.flatItems.flatMap((entry) =>
      entry.type === "item"
        ? [
            {
              value: entry.item,
              label: entry.item.displayName,
              description: entry.item.path,
            },
          ]
        : [],
    );
    const selectedValue = items.find(
      (entry) => this.getResourceItemKey(entry.value) === selectedKey,
    )?.value;
    const options = {
      items,
      initialQuery,
      noMatches: "no resources",
      maxVisibleRows: this.maxVisible,
      legend: false as const,
      searchText: (entry: PickerItem<ResourceItem>): string => {
        const item = entry.value;
        return `${item.displayName}\n${item.resourceType}\n${item.path}`;
      },
      onSelect: ({ value }: { readonly value: ResourceItem }): void => {
        this.toggleResourceItem(value);
      },
      onCancel: (): void => this.onCancel?.(),
    };
    return selectedValue === undefined
      ? new SearchablePicker({ ...options, selectedIndex: 0 })
      : new SearchablePicker({ ...options, selectedValue });
  }

  private selectedResourceKey(): string | undefined {
    const selected = this.picker.getSelection()?.value;
    return selected === undefined ? undefined : this.getResourceItemKey(selected);
  }

  private buildInheritedEnabledMap(groups: ResourceGroup[]): Map<string, boolean> {
    const result = new Map<string, boolean>();
    for (const group of groups) {
      for (const subgroup of group.subgroups) {
        for (const item of subgroup.items) {
          result.set(this.getResourceItemKey(item), item.enabled);
        }
      }
    }
    return result;
  }

  private buildFlatList(): void {
    this.flatItems = [];
    for (const group of this.groups) {
      this.flatItems.push({ type: "group", group });
      for (const subgroup of group.subgroups) {
        this.flatItems.push({ type: "subgroup", subgroup, group });
        for (const item of subgroup.items) {
          this.flatItems.push({ type: "item", item });
        }
      }
    }
  }

  private filterItems(query: string): void {
    if (!query.trim()) {
      this.filteredItems = [...this.flatItems];
      return;
    }

    const lowerQuery = query.toLowerCase();
    const matchingItems = new Set<ResourceItem>();
    const matchingSubgroups = new Set<ResourceSubgroup>();
    const matchingGroups = new Set<ResourceGroup>();

    for (const entry of this.flatItems) {
      if (entry.type === "item") {
        const item = entry.item;
        if (
          item.displayName.toLowerCase().includes(lowerQuery) ||
          item.resourceType.toLowerCase().includes(lowerQuery) ||
          item.path.toLowerCase().includes(lowerQuery)
        ) {
          matchingItems.add(item);
        }
      }
    }

    // Find which subgroups and groups contain matching items
    for (const group of this.groups) {
      for (const subgroup of group.subgroups) {
        for (const item of subgroup.items) {
          if (matchingItems.has(item)) {
            matchingSubgroups.add(subgroup);
            matchingGroups.add(group);
          }
        }
      }
    }

    this.filteredItems = [];
    for (const entry of this.flatItems) {
      if (entry.type === "group" && matchingGroups.has(entry.group)) {
        this.filteredItems.push(entry);
      } else if (entry.type === "subgroup" && matchingSubgroups.has(entry.subgroup)) {
        this.filteredItems.push(entry);
      } else if (entry.type === "item" && matchingItems.has(entry.item)) {
        this.filteredItems.push(entry);
      }
    }
  }

  updateItem(item: ResourceItem, enabled: boolean): void {
    item.enabled = enabled;
    if (this.writeScope === "global") {
      // A global toggle changes what the project scope inherits: sync the
      // sibling copy and the inherited baseline so project-mode checkboxes and
      // the inherit/load/unload cycle see the new state.
      this.inheritedEnabledByKey.set(this.getResourceItemKey(item), enabled);
      this.setEnabledInGroups(this.groupsByScope.global, item, enabled);
      this.setEnabledInGroups(this.groupsByScope.project, item, enabled);
      return;
    }
    this.setEnabledInGroups(this.groups, item, enabled);
  }

  private setEnabledInGroups(groups: ResourceGroup[], item: ResourceItem, enabled: boolean): void {
    for (const group of groups) {
      for (const subgroup of group.subgroups) {
        const found = subgroup.items.find(
          (i) => i.path === item.path && i.resourceType === item.resourceType,
        );
        if (found) {
          found.enabled = enabled;
          return;
        }
      }
    }
  }

  invalidate(): void {
    this.picker.invalidate();
    this.searchPrompt.invalidate();
  }

  dispose(): void {
    this.picker.dispose();
    this.searchPrompt.dispose();
  }

  render(width: number, context?: RenderContext): string[] {
    const lines: string[] = [];

    lines.push(this.renderSearchInput(width));
    lines.push("");

    if (this.filteredItems.length === 0) {
      const query = this.picker.getQuery();
      const empty =
        query === "" ? "no resources" : `no resources matching "${query}" — backspace to clear`;
      lines.push(theme.fg("muted", `  ${empty}`));
      return lines;
    }

    const selection = this.picker.getSelection()?.value;
    const selectedIndex = this.filteredItems.findIndex(
      (entry) => entry.type === "item" && entry.item === selection,
    );
    const startIndex = Math.max(
      0,
      Math.min(
        selectedIndex - Math.floor(this.maxVisible / 2),
        this.filteredItems.length - this.maxVisible,
      ),
    );
    const endIndex = Math.min(startIndex + this.maxVisible, this.filteredItems.length);

    for (const [offset, entry] of this.filteredItems.slice(startIndex, endIndex).entries()) {
      const isSelected = startIndex + offset === selectedIndex;

      if (entry.type === "group") {
        // Main group header (no cursor)
        const inherited = this.writeScope === "project" && entry.group.scope === "user";
        const label = theme.bold(`${entry.group.label}${inherited ? " · inherited global" : ""}`);
        const groupLine = theme.fg(inherited ? "dim" : "accent", label);
        lines.push(truncateToWidth(`  ${groupLine}`, width, ""));
      } else if (entry.type === "subgroup") {
        // Subgroup header (indented, no cursor)
        const color =
          this.writeScope === "project" && entry.group.scope === "user" ? "dim" : "muted";
        const subgroupLine = theme.fg(color, entry.subgroup.label);
        lines.push(truncateToWidth(`    ${subgroupLine}`, width, ""));
      } else {
        // Resource item (cursor only on items)
        const item = entry.item;
        const index = startIndex + offset;
        const cursor = isSelected ? "> " : "  ";
        const dimmed = this.isDimmedItem(item);
        const nameText = isSelected && !dimmed ? theme.bold(item.displayName) : item.displayName;
        const name = dimmed ? theme.fg("dim", nameText) : nameText;
        lines.push(
          truncateToWidth(
            `${cursor}    ${this.renderCheckbox(item)} ${name}${this.getItemSuffix(item)}`,
            width,
            "...",
          ),
        );
        context?.publish({
          id: `resource:${item.resourceType}:${item.path}`,
          column: 0,
          row: lines.length - 1,
          width: Math.max(1, width),
          height: 1,
          activateOnRelease: true,
          handlePointer: (intent) => this.handleResourcePointer(index, intent),
        });
      }
    }

    // Scroll indicator
    if (startIndex > 0 || endIndex < this.filteredItems.length) {
      const itemCount = this.filteredItems.filter((e) => e.type === "item").length;
      const currentItemIndex =
        this.filteredItems.slice(0, selectedIndex).filter((e) => e.type === "item").length + 1;
      lines.push(theme.fg("dim", `  (${currentItemIndex}/${itemCount})`));
    }

    return lines;
  }

  handleInput(data: string): void {
    const kb = getKeybindings();

    if (kb.matches(data, "tui.select.pageUp")) {
      let target = Math.max(0, this.selectedFlatIndex() - this.maxVisible);
      while (target < this.filteredItems.length && this.filteredItems[target]?.type !== "item") {
        target++;
      }
      const entry = this.filteredItems[target];
      if (entry?.type === "item") this.movePickerSelection(entry.item);
      return;
    }
    if (kb.matches(data, "tui.select.pageDown")) {
      let target = Math.min(
        this.filteredItems.length - 1,
        this.selectedFlatIndex() + this.maxVisible,
      );
      while (target >= 0 && this.filteredItems[target]?.type !== "item") {
        target--;
      }
      const entry = this.filteredItems[target];
      if (entry?.type === "item") this.movePickerSelection(entry.item);
      return;
    }
    if (kb.matches(data, "tui.input.tab")) {
      this.onSwitchMode?.();
      return;
    }
    if (data === " ") {
      this.toggleSelectedResource();
      return;
    }

    const before = this.picker.getQuery();
    this.picker.handleInput(data);
    const query = this.picker.getQuery();
    if (query !== before) this.filterItems(query);
  }

  private handleResourcePointer(index: number, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.onCancel?.();
      return;
    }
    if (intent.kind === "scroll") {
      this.movePickerBy(intent.delta > 0 ? 1 : -1);
      return;
    }
    const entry = this.filteredItems[index];
    if (entry?.type !== "item") return;
    this.movePickerSelection(entry.item);
    if (intent.kind === "activate") this.toggleSelectedResource();
  }

  private toggleSelectedResource(): void {
    const item = this.picker.getSelection()?.value;
    if (item !== undefined) this.toggleResourceItem(item);
  }

  private toggleResourceItem(item: ResourceItem): void {
    if (this.writeScope !== "project" && this.getItemScope(item) !== "user") return;
    const newEnabled = this.toggleResource(item);
    if (newEnabled === undefined) return;
    this.updateItem(item, newEnabled);
    this.onToggle?.(item, newEnabled);
  }

  private selectedFlatIndex(): number {
    const selection = this.picker.getSelection()?.value;
    const selected = this.filteredItems.findIndex(
      (entry) => entry.type === "item" && entry.item === selection,
    );
    if (selected >= 0) return selected;
    const first = this.filteredItems.findIndex((entry) => entry.type === "item");
    return Math.max(0, first);
  }

  private movePickerSelection(item: ResourceItem): void {
    const previous = this.picker;
    this.picker = this.createPicker(previous.getQuery(), this.getResourceItemKey(item));
    previous.dispose();
  }

  private movePickerBy(delta: -1 | 1): void {
    const resources = this.filteredItems.flatMap((entry) =>
      entry.type === "item" ? [entry.item] : [],
    );
    const current = this.picker.getSelection()?.value;
    const currentIndex = Math.max(0, resources.indexOf(current ?? resources[0]));
    const target = resources[Math.min(Math.max(0, currentIndex + delta), resources.length - 1)];
    if (target !== undefined) this.movePickerSelection(target);
  }

  private renderSearchInput(width: number): string {
    const query = this.picker.getQuery();
    if (this.searchPrompt.getValue() !== query) this.searchPrompt.setValue(query);
    this.searchPrompt.focused = this.focused;
    return this.searchPrompt.renderViewport(width, 1)[0] ?? "";
  }

  private toggleResource(item: ResourceItem): boolean | undefined {
    if (this.writeScope === "project") {
      const state = this.getNextOverrideState(item);
      if (!this.setProjectResourceOverride(item, state)) return undefined;
      return state === "inherit" ? this.getInheritedEnabled(item) : state === "load";
    }

    const enabled = !item.enabled;
    if (item.metadata.origin === "top-level") {
      this.toggleTopLevelResource(item, enabled);
    } else {
      this.togglePackageResource(item, enabled);
    }
    return enabled;
  }

  private toggleTopLevelResource(item: ResourceItem, enabled: boolean): void {
    if (item.resourceType === "extensions") return;
    const scope = this.getItemScope(item);
    const settings =
      scope === "project"
        ? this.settingsManager.getProjectSettings()
        : this.settingsManager.getGlobalSettings();

    const arrayKey = item.resourceType;
    const current = (settings[arrayKey] ?? []) as string[];

    // Generate pattern for this resource
    const pattern = this.getResourcePattern(item);
    const disablePattern = `-${pattern}`;
    const enablePattern = `+${pattern}`;

    // Filter out existing patterns for this resource
    const updated = current.filter((p) => {
      const stripped = p.startsWith("!") || p.startsWith("+") || p.startsWith("-") ? p.slice(1) : p;
      return stripped !== pattern;
    });

    if (enabled) {
      updated.push(enablePattern);
    } else {
      updated.push(disablePattern);
    }

    if (scope === "project") {
      if (arrayKey === "skills") {
        this.settingsManager.setProjectSkillPaths(updated);
      } else if (arrayKey === "prompts") {
        this.settingsManager.setProjectPromptTemplatePaths(updated);
      } else if (arrayKey === "themes") {
        this.settingsManager.setProjectThemePaths(updated);
      }
    } else {
      if (arrayKey === "skills") {
        this.settingsManager.setSkillPaths(updated);
      } else if (arrayKey === "prompts") {
        this.settingsManager.setPromptTemplatePaths(updated);
      } else if (arrayKey === "themes") {
        this.settingsManager.setThemePaths(updated);
      }
    }
  }

  private togglePackageResource(item: ResourceItem, enabled: boolean): void {
    const scope = this.getItemScope(item);
    const settings =
      scope === "project"
        ? this.settingsManager.getProjectSettings()
        : this.settingsManager.getGlobalSettings();

    const packages = [...(settings.packages ?? [])] as PackageSource[];
    const pkgIndex = packages.findIndex((pkg) => {
      const source = typeof pkg === "string" ? pkg : pkg.source;
      return source === item.metadata.source;
    });

    if (pkgIndex === -1) return;

    const configuredPackage = packages[pkgIndex];
    if (configuredPackage === undefined) return;
    let pkg = configuredPackage;

    // Convert string to object form if needed
    if (typeof pkg === "string") {
      pkg = { source: pkg };
      packages[pkgIndex] = pkg;
    }

    // Get the resource array for this type
    const arrayKey = item.resourceType as "extensions" | "skills" | "prompts" | "themes";
    const current = (pkg[arrayKey] ?? []) as string[];

    // Generate pattern relative to package root
    const pattern = this.getPackageResourcePattern(item);
    const disablePattern = `-${pattern}`;
    const enablePattern = `+${pattern}`;

    // Filter out existing patterns for this resource
    const updated = current.filter((p) => {
      const stripped = p.startsWith("!") || p.startsWith("+") || p.startsWith("-") ? p.slice(1) : p;
      return stripped !== pattern;
    });

    if (enabled) {
      updated.push(enablePattern);
    } else {
      updated.push(disablePattern);
    }

    (pkg as Record<string, unknown>)[arrayKey] = updated.length > 0 ? updated : undefined;

    // Clean up empty filter object
    const hasFilters = ["extensions", "skills", "prompts", "themes"].some(
      (k) => (pkg as Record<string, unknown>)[k] !== undefined,
    );
    if (!hasFilters) {
      packages[pkgIndex] = (pkg as { source: string }).source;
    }

    if (scope === "project") {
      this.settingsManager.setProjectPackages(packages);
    } else {
      this.settingsManager.setPackages(packages);
    }
  }

  private renderCheckbox(item: ResourceItem): string {
    if (this.writeScope === "project") {
      const state = this.getProjectOverrideState(item);
      if (state === "load") return theme.fg("success", "[+]");
      if (state === "unload") return theme.fg("warning", "[-]");
      return theme.fg("dim", item.enabled ? "[x]" : "[ ]");
    }
    return item.enabled ? theme.fg("success", "[x]") : theme.fg("dim", "[ ]");
  }

  private getItemSuffix(item: ResourceItem): string {
    if (this.writeScope !== "project") return "";
    const state = this.getProjectOverrideState(item);
    if (state === "load") return theme.fg("muted", "  project load");
    if (state === "unload") return theme.fg("muted", "  project unload");
    return this.isInheritedGlobalItem(item) ? theme.fg("dim", "  inherited global") : "";
  }

  private isDimmedItem(item: ResourceItem): boolean {
    return (
      this.writeScope === "project" &&
      this.isInheritedGlobalItem(item) &&
      this.getProjectOverrideState(item) === "inherit"
    );
  }

  private setProjectResourceOverride(item: ResourceItem, state: ProjectOverrideState): boolean {
    return item.metadata.origin === "top-level"
      ? this.setProjectTopLevelOverride(item, state)
      : this.setProjectPackageOverride(item, state);
  }

  private setProjectTopLevelOverride(item: ResourceItem, state: ProjectOverrideState): boolean {
    if (item.resourceType === "extensions") return false;
    const current = (this.settingsManager.getProjectSettings()[item.resourceType] ??
      []) as string[];
    const pattern = this.isInheritedGlobalItem(item)
      ? item.path
      : this.getResourcePatternForScope(item, "project");
    const patterns = this.getTopLevelOverridePatterns(item, "project");
    const updated = current.filter((entry) => {
      const target = this.getPatternEntryTarget(entry);
      if (
        (entry.startsWith("!") || entry.startsWith("+") || entry.startsWith("-")) &&
        patterns.has(target)
      )
        return false;
      return !(state === "inherit" && this.isInheritedGlobalItem(item) && target === pattern);
    });
    if (state !== "inherit") {
      if (this.isInheritedGlobalItem(item) && !updated.includes(pattern)) updated.push(pattern);
      updated.push(`${state === "load" ? "+" : "-"}${pattern}`);
    }
    this.setProjectTopLevelPaths(item.resourceType, updated);
    return true;
  }

  private setProjectTopLevelPaths(key: TopLevelResourceType, paths: string[]): void {
    if (key === "skills") this.settingsManager.setProjectSkillPaths(paths);
    else if (key === "prompts") this.settingsManager.setProjectPromptTemplatePaths(paths);
    else this.settingsManager.setProjectThemePaths(paths);
  }

  private setProjectPackageOverride(item: ResourceItem, state: ProjectOverrideState): boolean {
    const packages = [
      ...(this.settingsManager.getProjectSettings().packages ?? []),
    ] as PackageSource[];
    let pkgIndex = packages.findIndex((pkg) =>
      this.packageSourceStringMatches(
        item.metadata.source,
        this.getItemScope(item),
        typeof pkg === "string" ? pkg : pkg.source,
        "project",
      ),
    );
    if (pkgIndex === -1) {
      if (state === "inherit") return false;
      packages.push(this.createPackageOverrideSource(item));
      pkgIndex = packages.length - 1;
    }
    let pkg = packages[pkgIndex];
    if (pkg === undefined) return false;
    if (typeof pkg === "string") {
      pkg = { source: pkg };
      packages[pkgIndex] = pkg;
    }
    const pattern = this.getPackageResourcePattern(item);
    const updated = ((pkg[item.resourceType] ?? []) as string[]).filter(
      (entry) => this.getPatternEntryTarget(entry) !== pattern,
    );
    if (state !== "inherit") updated.push(`${state === "load" ? "+" : "-"}${pattern}`);
    (pkg as Record<string, unknown>)[item.resourceType] = updated.length > 0 ? updated : undefined;
    if (!RESOURCE_TYPES.some((key) => (pkg as Record<string, unknown>)[key] !== undefined)) {
      if (pkg.autoload === false) packages.splice(pkgIndex, 1);
      else packages[pkgIndex] = pkg.source;
    }
    this.settingsManager.setProjectPackages(packages);
    return true;
  }

  private getNextOverrideState(item: ResourceItem): ProjectOverrideState {
    const state = this.getProjectOverrideState(item);
    const inheritedEnabled = this.getInheritedEnabled(item);
    if (state === "inherit") return inheritedEnabled ? "unload" : "load";
    if (state === "unload") return inheritedEnabled ? "load" : "inherit";
    return inheritedEnabled ? "inherit" : "unload";
  }

  private getProjectOverrideState(item: ResourceItem): ProjectOverrideState {
    if (this.writeScope !== "project") return "inherit";
    if (item.metadata.origin === "top-level") {
      if (item.resourceType === "extensions") return "inherit";
      return this.getOverrideStateFromEntries(
        (this.settingsManager.getProjectSettings()[item.resourceType] ?? []) as string[],
        this.getTopLevelOverridePatterns(item, "project"),
        false,
      );
    }
    const pkg = this.findMatchingPackageSource(item, "project");
    if (typeof pkg !== "object") return "inherit";
    const entries = pkg[item.resourceType];
    if (entries === undefined) return "inherit";
    return this.getOverrideStateFromEntries(
      entries,
      new Set([this.getPackageResourcePattern(item)]),
      pkg.autoload !== false,
    );
  }

  private getOverrideStateFromEntries(
    entries: string[],
    patterns: Set<string>,
    emptyArrayIsUnload: boolean,
  ): ProjectOverrideState {
    if (entries.length === 0 && emptyArrayIsUnload) return "unload";
    let state: ProjectOverrideState = "inherit";
    for (const entry of entries) {
      if (!patterns.has(this.getPatternEntryTarget(entry))) continue;
      if (entry.startsWith("!") || entry.startsWith("-")) state = "unload";
      else state = "load";
    }
    return state;
  }

  private getInheritedEnabled(item: ResourceItem): boolean {
    return (
      this.inheritedEnabledByKey.get(this.getResourceItemKey(item)) ??
      (this.getItemScope(item) === "user" ? item.enabled : true)
    );
  }

  private isInheritedGlobalItem(item: ResourceItem): boolean {
    return (
      this.getItemScope(item) === "user" ||
      this.inheritedEnabledByKey.has(this.getResourceItemKey(item))
    );
  }

  private getTopLevelOverridePatterns(item: ResourceItem, scope: SettingsScope): Set<string> {
    const baseDir = this.getTopLevelBaseDir(scope);
    const patterns = new Set<string>([
      this.getResourcePatternForScope(item, scope),
      item.path,
      relative(baseDir, item.path),
    ]);
    if (item.metadata.baseDir) patterns.add(relative(item.metadata.baseDir, item.path));
    return patterns;
  }

  private getResourcePatternForScope(item: ResourceItem, scope: SettingsScope): string {
    const sourceScope = this.getItemScope(item);
    if (scope !== sourceScope) return item.path;
    const baseDir = item.metadata.baseDir ?? this.getTopLevelBaseDir(sourceScope);
    return relative(baseDir, item.path);
  }

  private createPackageOverrideSource(item: ResourceItem): PackageSource {
    const source = item.metadata.source;
    if (!isLocalPath(source)) return { source, autoload: false };
    const sourcePath = resolvePath(source, this.getTopLevelBaseDir(this.getItemScope(item)), {
      trim: true,
    });
    return {
      source: relative(this.getTopLevelBaseDir("project"), sourcePath) || ".",
      autoload: false,
    };
  }

  private packageSourceStringMatches(
    leftSource: string,
    leftScope: SettingsScope,
    rightSource: string,
    rightScope: SettingsScope,
  ): boolean {
    if (leftSource === rightSource) return true;
    if (!isLocalPath(leftSource) || !isLocalPath(rightSource)) return false;
    const left = resolvePath(leftSource, this.getTopLevelBaseDir(leftScope), { trim: true });
    const right = resolvePath(rightSource, this.getTopLevelBaseDir(rightScope), { trim: true });
    return left === right;
  }

  private findMatchingPackageSource(
    item: ResourceItem,
    targetScope: SettingsScope,
  ): PackageSource | undefined {
    const settings =
      targetScope === "project"
        ? this.settingsManager.getProjectSettings()
        : this.settingsManager.getGlobalSettings();
    return (settings.packages ?? []).find((pkg) =>
      this.packageSourceStringMatches(
        item.metadata.source,
        this.getItemScope(item),
        typeof pkg === "string" ? pkg : pkg.source,
        targetScope,
      ),
    );
  }

  private getPatternEntryTarget(entry: string): string {
    return entry.startsWith("!") || entry.startsWith("+") || entry.startsWith("-")
      ? entry.slice(1)
      : entry;
  }

  private getResourceItemKey(item: ResourceItem): string {
    return `${item.resourceType}:${canonicalizePath(item.path)}`;
  }

  private getItemScope(item: ResourceItem): SettingsScope {
    return item.metadata.scope === "project" ? "project" : "user";
  }

  private getTopLevelBaseDir(scope: "user" | "project"): string {
    return scope === "project" ? join(this.cwd, CONFIG_DIR_NAME) : this.agentDir;
  }

  private getResourcePattern(item: ResourceItem): string {
    const scope = this.getItemScope(item);
    const baseDir = item.metadata.baseDir ?? this.getTopLevelBaseDir(scope);
    return relative(baseDir, item.path);
  }

  private getPackageResourcePattern(item: ResourceItem): string {
    const baseDir = item.metadata.baseDir ?? dirname(item.path);
    return relative(baseDir, item.path);
  }
}

export class ConfigSelectorComponent extends Container implements Focusable {
  readonly pointerPolicy = "full" as const;
  private header: ConfigSelectorHeader;
  private resourceList: ResourceList;
  private writeScope: ConfigWriteScope;

  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.resourceList.focused = value;
  }

  constructor(
    resolvedPaths: ScopedResolvedPaths,
    settingsManager: SettingsManager,
    cwd: string,
    agentDir: string,
    onClose: () => void,
    requestRender: () => void,
    terminalHeight?: number,
    writeScope: ConfigWriteScope = "global",
    projectModeAvailable = true,
  ) {
    super();

    this.writeScope = writeScope;
    const groupsByScope = {
      global: buildGroups(resolvedPaths.global, agentDir),
      project: buildGroups(resolvedPaths.project, agentDir),
    };

    // Add header
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder());
    this.addChild(new Spacer(1));
    this.header = new ConfigSelectorHeader(this.writeScope, projectModeAvailable, () => {
      this.switchWriteScope();
      requestRender();
    });
    this.addChild(this.header);
    this.addChild(new Spacer(1));

    // Resource list
    this.resourceList = new ResourceList(
      groupsByScope,
      settingsManager,
      cwd,
      agentDir,
      terminalHeight,
      this.writeScope,
    );
    this.resourceList.onCancel = onClose;
    this.resourceList.onToggle = () => requestRender();
    if (projectModeAvailable) {
      this.resourceList.onSwitchMode = () => {
        this.switchWriteScope();
        requestRender();
      };
    }
    this.addChild(this.resourceList);

    // Bottom border
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder());
  }

  private switchWriteScope(): void {
    this.writeScope = this.writeScope === "global" ? "project" : "global";
    this.header.setWriteScope(this.writeScope);
    this.resourceList.setWriteScope(this.writeScope);
  }

  getResourceList(): ResourceList {
    return this.resourceList;
  }
}
