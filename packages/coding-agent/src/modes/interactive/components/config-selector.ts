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
  Input,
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
import { canonicalizePath, isLocalPath, resolvePath } from "../../../utils/paths.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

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

  constructor(writeScope: ConfigWriteScope, projectModeAvailable: boolean) {
    this.writeScope = writeScope;
    this.projectModeAvailable = projectModeAvailable;
  }

  setWriteScope(writeScope: ConfigWriteScope): void {
    this.writeScope = writeScope;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const title = theme.bold(
      this.writeScope === "project" ? "project local resources" : "global resources",
    );
    const sep = theme.fg("muted", " · ");
    const switchHint = this.projectModeAvailable ? keyHint("tui.input.tab", "switch") + sep : "";
    const navHint = rawKeyHint("↑↓/wheel/pgup/pgdn", "move") + sep;
    const actionHint =
      this.writeScope === "project"
        ? rawKeyHint("space/enter", "cycle inherit/+/-")
        : rawKeyHint("space/enter", "toggle");
    const hint = switchHint + navHint + actionHint + sep + rawKeyHint("esc", "close");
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
  private selectedIndex = 0;
  private searchInput: Input;
  private maxVisible: number;
  private settingsManager: SettingsManager;
  private cwd: string;
  private agentDir: string;
  private writeScope: ConfigWriteScope;
  private inheritedEnabledByKey: Map<string, boolean>;

  public onCancel?: () => void;
  public onToggle?: (item: ResourceItem, newEnabled: boolean) => void;
  public onSwitchMode?: () => void;

  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.searchInput.focused = value;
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
    this.searchInput = new Input();
    // 11 lines of chrome: top spacer + top border + spacer + header (2 lines) +
    // spacer + search input + blank line + scroll indicator + bottom spacer +
    // bottom border
    const chrome = 11;
    this.maxVisible = Math.max(5, (terminalHeight ?? 24) - chrome);
    this.buildFlatList();
    this.filteredItems = [...this.flatItems];
  }

  setWriteScope(writeScope: ConfigWriteScope): void {
    this.writeScope = writeScope;
    this.buildFlatList();
    this.filterItems(this.searchInput.getValue());
  }

  private get groups(): ResourceGroup[] {
    return this.groupsByScope[this.writeScope];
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
    // Start selection on first item (not header)
    this.selectedIndex = this.flatItems.findIndex((e) => e.type === "item");
    if (this.selectedIndex < 0) this.selectedIndex = 0;
  }

  private findNextItem(fromIndex: number, direction: 1 | -1): number {
    let idx = fromIndex + direction;
    while (idx >= 0 && idx < this.filteredItems.length) {
      const entry = this.filteredItems[idx];
      if (entry?.type === "item") {
        return idx;
      }
      idx += direction;
    }
    return fromIndex; // Stay at current if no item found
  }

  private filterItems(query: string): void {
    if (!query.trim()) {
      this.filteredItems = [...this.flatItems];
      this.selectFirstItem();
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

    this.selectFirstItem();
  }

  private selectFirstItem(): void {
    const firstItemIndex = this.filteredItems.findIndex((e) => e.type === "item");
    this.selectedIndex = firstItemIndex >= 0 ? firstItemIndex : 0;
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

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const lines: string[] = [];

    // Search input
    lines.push(...this.searchInput.render(width));
    lines.push("");

    if (this.filteredItems.length === 0) {
      const query = this.searchInput.getValue();
      const empty =
        query === "" ? "no resources" : `no resources matching "${query}" — backspace to clear`;
      lines.push(theme.fg("muted", `  ${empty}`));
      return lines;
    }

    // Calculate visible range
    const startIndex = Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(this.maxVisible / 2),
        this.filteredItems.length - this.maxVisible,
      ),
    );
    const endIndex = Math.min(startIndex + this.maxVisible, this.filteredItems.length);

    for (const [offset, entry] of this.filteredItems.slice(startIndex, endIndex).entries()) {
      const isSelected = startIndex + offset === this.selectedIndex;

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
          handlePointer: (intent) => this.handleResourcePointer(index, intent),
        });
      }
    }

    // Scroll indicator
    if (startIndex > 0 || endIndex < this.filteredItems.length) {
      const itemCount = this.filteredItems.filter((e) => e.type === "item").length;
      const currentItemIndex =
        this.filteredItems.slice(0, this.selectedIndex).filter((e) => e.type === "item").length + 1;
      lines.push(theme.fg("dim", `  (${currentItemIndex}/${itemCount})`));
    }

    return lines;
  }

  handleInput(data: string): void {
    const kb = getKeybindings();

    if (kb.matches(data, "tui.select.up")) {
      this.selectedIndex = this.findNextItem(this.selectedIndex, -1);
      return;
    }
    if (kb.matches(data, "tui.select.down")) {
      this.selectedIndex = this.findNextItem(this.selectedIndex, 1);
      return;
    }
    if (kb.matches(data, "tui.select.pageUp")) {
      // Jump up by maxVisible, then find nearest item
      let target = Math.max(0, this.selectedIndex - this.maxVisible);
      while (target < this.filteredItems.length && this.filteredItems[target]?.type !== "item") {
        target++;
      }
      if (target < this.filteredItems.length) {
        this.selectedIndex = target;
      }
      return;
    }
    if (kb.matches(data, "tui.select.pageDown")) {
      // Jump down by maxVisible, then find nearest item
      let target = Math.min(this.filteredItems.length - 1, this.selectedIndex + this.maxVisible);
      while (target >= 0 && this.filteredItems[target]?.type !== "item") {
        target--;
      }
      if (target >= 0) {
        this.selectedIndex = target;
      }
      return;
    }
    if (kb.matches(data, "tui.select.cancel")) {
      this.onCancel?.();
      return;
    }
    if (kb.matches(data, "tui.input.tab")) {
      this.onSwitchMode?.();
      return;
    }
    if (data === " " || kb.matches(data, "tui.select.confirm")) {
      this.toggleSelectedResource();
      return;
    }

    // Pass to search input; unbound keys leave the query as-is, and
    // re-filtering an unchanged query would reset the selection to the top
    const before = this.searchInput.getValue();
    this.searchInput.handleInput(data);
    const query = this.searchInput.getValue();
    if (query !== before) this.filterItems(query);
  }

  private handleResourcePointer(index: number, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.onCancel?.();
      return;
    }
    if (intent.kind === "scroll") {
      this.selectedIndex = this.findNextItem(this.selectedIndex, intent.delta > 0 ? 1 : -1);
      return;
    }
    if (this.filteredItems[index]?.type !== "item") return;
    this.selectedIndex = index;
    if (intent.kind === "activate") this.toggleSelectedResource();
  }

  private toggleSelectedResource(): void {
    const entry = this.filteredItems[this.selectedIndex];
    if (
      entry?.type !== "item" ||
      (this.writeScope !== "project" && this.getItemScope(entry.item) !== "user")
    ) {
      return;
    }
    const newEnabled = this.toggleResource(entry.item);
    if (newEnabled === undefined) return;
    this.updateItem(entry.item, newEnabled);
    this.onToggle?.(entry.item, newEnabled);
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
    this.header = new ConfigSelectorHeader(this.writeScope, projectModeAvailable);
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
