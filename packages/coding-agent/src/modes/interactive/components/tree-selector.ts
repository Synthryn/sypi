import {
  type Component,
  Container,
  type Focusable,
  getKeybindings,
  Input,
  type Keybinding,
  type RenderContext,
  Spacer,
  Text,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import type { SessionTreeNode } from "../../../core/session-manager.ts";
import {
  Tree,
  type TreeNode,
  type TreeSelection,
  type TreeViewportRenderState,
} from "../../../core/tui/tree.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { formatKeyText, keyHint } from "./keybinding-hints.ts";
import {
  renderTreeList,
  type FilterMode,
  type FlatNode,
  type ToolCallInfo,
} from "./tree-selector-render.ts";
import { flattenTree, recalculateVisualStructure } from "./tree-selector-structure.ts";

export type { FilterMode } from "./tree-selector-render.ts";

/** Component that displays the current search query */
class SearchLine implements Component {
  private treeList: SessionTreeAdapter;

  constructor(treeList: SessionTreeAdapter) {
    this.treeList = treeList;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const query = this.treeList.getSearchQuery();
    if (query) {
      return [
        truncateToWidth(
          `  ${theme.fg("muted", "type to search:")} ${theme.fg("accent", query)}`,
          width,
        ),
      ];
    }
    return [truncateToWidth(`  ${theme.fg("muted", "type to search:")}`, width)];
  }

  handleInput(_keyData: string): void {}
}

class SessionTreeAdapter implements Component {
  private readonly tree: Tree<FlatNode>;
  private readonly currentLeafId: string | null;
  private readonly maxVisibleLines: number;
  private readonly flatNodes: FlatNode[];
  private readonly toolCallMap = new Map<string, ToolCallInfo>();
  private readonly activePathIds = new Set<string>();
  private filteredNodes: FlatNode[] = [];
  private filterMode: FilterMode;
  private searchQuery = "";
  private showLabelTimestamps = false;
  private lastSelectedId: string | null = null;

  public onSelect?: (entryId: string) => void | Promise<void>;
  public onCancel?: () => void;
  public onCopy?: (text: string | undefined) => void | Promise<void>;
  public onLabelEdit?: (entryId: string, currentLabel: string | undefined) => void;
  public onError?: (error: unknown) => void;

  constructor(
    nodes: SessionTreeNode[],
    currentLeafId: string | null,
    maxVisibleLines: number,
    initialSelectedId?: string,
    initialFilterMode?: FilterMode,
  ) {
    this.currentLeafId = currentLeafId;
    this.maxVisibleLines = maxVisibleLines;
    this.filterMode = initialFilterMode ?? "default";
    this.flatNodes = flattenTree(nodes, currentLeafId, this.toolCallMap);
    this.buildActivePath();
    this.filteredNodes = this.filterNodes();
    const targetId = this.findNearestVisibleId(initialSelectedId ?? currentLeafId);
    this.lastSelectedId = targetId;
    this.tree = new Tree({
      nodes: this.toTreeNodes(),
      hierarchy: "parent",
      initialId: targetId ?? undefined,
      defaultExpanded: true,
      pageRows: maxVisibleLines,
      viewportAlignment: "center",
      wrapNavigation: true,
      renderViewport: (state, width) => this.renderTreeViewport(state, width),
      pointerRegionId: (selection) => `tree-entry:${selection.node.id}`,
      onSelect: (selection) => this.select(selection),
      onCopy: (selection) => this.copy(selection),
      onEdit: (selection) => this.editLabel(selection),
      onDismiss: () => this.clearSearchOrCancel(),
      onCancel: () => this.clearSearchOrCancel(),
      onError: (error) => this.onError?.(error),
    });
  }

  getSearchQuery(): string {
    return this.searchQuery;
  }

  getSelectedNode(): SessionTreeNode | undefined {
    return this.tree.getSelection()?.value?.node;
  }

  copySelected(): void {
    if (this.tree.getSelection() === undefined) {
      this.runCallback(() => this.onCopy?.(undefined));
      return;
    }
    this.tree.copySelected();
  }

  updateNodeLabel(entryId: string, label: string | undefined, labelTimestamp?: string): void {
    const flatNode = this.flatNodes.find((candidate) => candidate.node.entry.id === entryId);
    if (flatNode === undefined) return;
    if (label === undefined) delete flatNode.node.label;
    else flatNode.node.label = label;
    if (label === undefined) delete flatNode.node.labelTimestamp;
    else flatNode.node.labelTimestamp = labelTimestamp ?? new Date().toISOString();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.tree.render(width, context);
  }

  invalidate(): void {
    this.tree.invalidate();
  }

  dispose(): void {
    this.tree.dispose();
  }

  handleInput(keyData: string): void {
    const bindings = getKeybindings();
    if (bindings.matches(keyData, "tui.select.up")) {
      this.tree.moveSelection(-1);
    } else if (bindings.matches(keyData, "tui.select.down")) {
      this.tree.moveSelection(1);
    } else if (bindings.matches(keyData, "app.tree.foldOrUp")) {
      this.tree.foldOrMoveBranch("up");
    } else if (bindings.matches(keyData, "app.tree.unfoldOrDown")) {
      this.tree.foldOrMoveBranch("down");
    } else if (
      bindings.matches(keyData, "tui.editor.cursorLeft") ||
      bindings.matches(keyData, "tui.select.pageUp")
    ) {
      this.tree.moveSelection(-this.maxVisibleLines, false);
    } else if (
      bindings.matches(keyData, "tui.editor.cursorRight") ||
      bindings.matches(keyData, "tui.select.pageDown")
    ) {
      this.tree.moveSelection(this.maxVisibleLines, false);
    } else if (bindings.matches(keyData, "tui.select.confirm")) {
      this.tree.selectSelected();
    } else if (bindings.matches(keyData, "app.message.copy")) {
      this.copySelected();
    } else if (bindings.matches(keyData, "tui.select.cancel")) {
      this.clearSearchOrCancel();
    } else if (bindings.matches(keyData, "app.tree.filter.default")) {
      this.setFilterMode("default");
    } else if (bindings.matches(keyData, "app.tree.filter.noTools")) {
      this.toggleFilterMode("no-tools");
    } else if (bindings.matches(keyData, "app.tree.filter.userOnly")) {
      this.toggleFilterMode("user-only");
    } else if (bindings.matches(keyData, "app.tree.filter.labeledOnly")) {
      this.toggleFilterMode("labeled-only");
    } else if (bindings.matches(keyData, "app.tree.filter.all")) {
      this.toggleFilterMode("all");
    } else if (bindings.matches(keyData, "app.tree.filter.cycleBackward")) {
      this.cycleFilter(-1);
    } else if (bindings.matches(keyData, "app.tree.filter.cycleForward")) {
      this.cycleFilter(1);
    } else if (bindings.matches(keyData, "tui.editor.deleteCharBackward")) {
      if (this.searchQuery !== "") {
        this.searchQuery = this.searchQuery.slice(0, -1);
        this.rebuildTree();
      }
    } else if (bindings.matches(keyData, "app.tree.editLabel")) {
      this.tree.editSelected();
    } else if (bindings.matches(keyData, "app.tree.toggleLabelTimestamp")) {
      this.showLabelTimestamps = !this.showLabelTimestamps;
    } else if (this.isPrintable(keyData)) {
      this.searchQuery += keyData;
      this.rebuildTree();
    }
  }

  private renderTreeViewport(state: TreeViewportRenderState<FlatNode>, width: number): string[] {
    const visibleNodes = state.items.flatMap((item) =>
      item.value === undefined ? [] : [item.value],
    );
    const structure = recalculateVisualStructure(this.flatNodes, visibleNodes);
    return renderTreeList(
      {
        filteredNodes: visibleNodes,
        selectedIndex: state.selectedIndex,
        maxVisibleLines: state.viewportRows,
        searchQuery: this.searchQuery,
        filterMode: this.filterMode,
        showLabelTimestamps: this.showLabelTimestamps,
        activePathIds: this.activePathIds,
        foldedNodes: state.collapsedIds,
        multipleRoots: structure.multipleRoots,
        toolCallMap: this.toolCallMap,
        extractContent: (content) => this.extractContent(content),
        isFoldable: state.isFoldable,
      },
      width,
    );
  }

  private rebuildTree(): void {
    const selectedId = this.getSelectedNode()?.entry.id;
    if (selectedId !== undefined) this.lastSelectedId = selectedId;
    this.filteredNodes = this.filterNodes();
    const nextId = this.findNearestVisibleId(this.lastSelectedId);
    const nodes = this.toTreeNodes();
    if (nextId === null) this.tree.setNodes(nodes);
    else this.tree.setNodes(nodes, { selectedId: nextId });
    this.tree.resetExpanded();
    if (nextId !== null) this.lastSelectedId = nextId;
  }

  private filterNodes(): FlatNode[] {
    const searchTokens = this.searchQuery.toLowerCase().split(/\s+/).filter(Boolean);
    return this.flatNodes.filter((flatNode) => {
      const entry = flatNode.node.entry;
      const isCurrentLeaf = entry.id === this.currentLeafId;
      if (entry.type === "message" && entry.message.role === "assistant" && !isCurrentLeaf) {
        const message = entry.message as { stopReason?: string; content?: unknown };
        const hasText = this.hasTextContent(message.content);
        const isError =
          message.stopReason !== undefined &&
          message.stopReason !== "stop" &&
          message.stopReason !== "toolUse";
        if (!hasText && !isError) return false;
      }
      const isSettingsEntry =
        entry.type === "label" ||
        entry.type === "custom" ||
        entry.type === "model_change" ||
        entry.type === "thinking_level_change" ||
        entry.type === "session_info";
      const passesFilter = (() => {
        switch (this.filterMode) {
          case "user-only":
            return entry.type === "message" && entry.message.role === "user";
          case "no-tools":
            return (
              !isSettingsEntry && !(entry.type === "message" && entry.message.role === "toolResult")
            );
          case "labeled-only":
            return flatNode.node.label !== undefined;
          case "all":
            return true;
          default:
            return !isSettingsEntry;
        }
      })();
      if (!passesFilter || searchTokens.length === 0) return passesFilter;
      const searchable = this.getSearchableText(flatNode.node).toLowerCase();
      return searchTokens.every((token) => searchable.includes(token));
    });
  }

  private toTreeNodes(): TreeNode<FlatNode>[] {
    const structure = recalculateVisualStructure(this.flatNodes, this.filteredNodes);
    return this.filteredNodes.map((flatNode) => {
      const id = flatNode.node.entry.id;
      return {
        id,
        label: "",
        value: flatNode,
        parentId: structure.visibleParentMap.get(id) ?? null,
      };
    });
  }

  private findNearestVisibleId(entryId: string | null | undefined): string | null {
    if (this.filteredNodes.length === 0) return null;
    const visibleIds = new Set(this.filteredNodes.map((node) => node.node.entry.id));
    const entries = new Map(this.flatNodes.map((node) => [node.node.entry.id, node]));
    let currentId = entryId ?? null;
    while (currentId !== null) {
      if (visibleIds.has(currentId)) return currentId;
      currentId = entries.get(currentId)?.node.entry.parentId ?? null;
    }
    return this.filteredNodes.at(-1)?.node.entry.id ?? null;
  }

  private buildActivePath(): void {
    const entries = new Map(this.flatNodes.map((node) => [node.node.entry.id, node]));
    let currentId = this.currentLeafId;
    while (currentId !== null) {
      this.activePathIds.add(currentId);
      currentId = entries.get(currentId)?.node.entry.parentId ?? null;
    }
  }

  private setFilterMode(mode: FilterMode): void {
    this.filterMode = mode;
    this.rebuildTree();
  }

  private toggleFilterMode(mode: FilterMode): void {
    this.setFilterMode(this.filterMode === mode ? "default" : mode);
  }

  private cycleFilter(direction: -1 | 1): void {
    const modes: readonly FilterMode[] = [
      "default",
      "no-tools",
      "user-only",
      "labeled-only",
      "all",
    ];
    const current = modes.indexOf(this.filterMode);
    const next = (current + direction + modes.length) % modes.length;
    const mode = modes[next];
    if (mode !== undefined) this.setFilterMode(mode);
  }

  private clearSearchOrCancel(): void {
    if (this.searchQuery === "") {
      this.onCancel?.();
      return;
    }
    this.searchQuery = "";
    this.rebuildTree();
  }

  private select(selection: TreeSelection<FlatNode>): void | Promise<void> | undefined {
    const entryId = selection.value?.node.entry.id;
    return entryId === undefined ? undefined : this.onSelect?.(entryId);
  }

  private copy(selection: TreeSelection<FlatNode>): void | Promise<void> | undefined {
    const text =
      selection.value === undefined ? undefined : this.getEntryCopyText(selection.value.node);
    return this.onCopy?.(text);
  }

  private editLabel(selection: TreeSelection<FlatNode>): void {
    const node = selection.value?.node;
    if (node !== undefined) this.onLabelEdit?.(node.entry.id, node.label);
  }

  private getSearchableText(node: SessionTreeNode): string {
    const entry = node.entry;
    const parts = node.label === undefined ? [] : [node.label];
    switch (entry.type) {
      case "message":
        parts.push(entry.message.role);
        if ("content" in entry.message && entry.message.content) {
          parts.push(this.extractContent(entry.message.content));
        }
        if (entry.message.role === "bashExecution") parts.push(entry.message.command);
        break;
      case "custom_message":
        parts.push(entry.customType, this.extractContent(entry.content));
        break;
      case "compaction":
        parts.push("compaction");
        break;
      case "branch_summary":
        parts.push("branch summary", entry.summary);
        break;
      case "session_info":
        parts.push("title", entry.name ?? "");
        break;
      case "model_change":
        parts.push("model", entry.modelId);
        break;
      case "thinking_level_change":
        parts.push("thinking", entry.thinkingLevel);
        break;
      case "custom":
        parts.push("custom", entry.customType);
        break;
      case "label":
        parts.push("label", entry.label ?? "");
        break;
    }
    return parts.join(" ");
  }

  private extractContent(content: unknown): string {
    return this.extractFullContent(content).slice(0, 200);
  }

  private extractFullContent(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
      .filter(
        (block): block is { type: "text"; text: string } =>
          typeof block === "object" &&
          block !== null &&
          "type" in block &&
          block.type === "text" &&
          "text" in block &&
          typeof block.text === "string",
      )
      .map((block) => block.text)
      .join("");
  }

  private getEntryCopyText(node: SessionTreeNode): string | undefined {
    const entry = node.entry;
    let text: string | undefined;
    switch (entry.type) {
      case "message":
        if (entry.message.role === "bashExecution") text = entry.message.command;
        else if ("content" in entry.message) {
          text = this.extractFullContent(entry.message.content);
          if (!text && entry.message.role === "assistant") text = entry.message.errorMessage;
        }
        break;
      case "custom_message":
        text = this.extractFullContent(entry.content);
        break;
      case "compaction":
      case "branch_summary":
        text = entry.summary;
        break;
    }
    return text?.trim() ? text : undefined;
  }

  private hasTextContent(content: unknown): boolean {
    return this.extractFullContent(content).trim().length > 0;
  }

  private isPrintable(keyData: string): boolean {
    return (
      keyData.length > 0 &&
      !Array.from(keyData).some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
      })
    );
  }

  private runCallback(callback: () => void | Promise<void> | undefined): void {
    try {
      void Promise.resolve(callback()).catch((error: unknown) => this.onError?.(error));
    } catch (error: unknown) {
      this.onError?.(error);
    }
  }
}

/** Component that renders tree help as semantic rows with chunk-aware wrapping */
class TreeHelp implements Component {
  invalidate(): void {}

  render(width: number): string[] {
    const items = TREE_HELP_ITEMS.map(({ keys, extraKeys, label, labelFirst }) => {
      const boundKeys = formatHelpKeys(keys);
      const text = extraKeys === undefined ? boundKeys : `${boundKeys}/${extraKeys}`;
      if (!text) return label;
      return labelFirst ? `${label} ${text}` : `${text} ${label}`;
    });

    const availableWidth = Math.max(1, width);
    const indent = "  ";
    const separator = " · ";
    const lines: string[] = [];
    let currentLine = "";

    for (const item of items) {
      const candidate = currentLine
        ? `${currentLine}${separator}${item}`
        : visibleWidth(`${indent}${item}`) <= availableWidth
          ? `${indent}${item}`
          : item;
      if (!currentLine || visibleWidth(candidate) <= availableWidth) {
        currentLine = candidate;
        continue;
      }

      lines.push(...wrapTextWithAnsi(currentLine.trimEnd(), availableWidth));
      currentLine = visibleWidth(`${indent}${item}`) <= availableWidth ? `${indent}${item}` : item;
    }

    if (currentLine) {
      lines.push(...wrapTextWithAnsi(currentLine.trimEnd(), availableWidth));
    }

    return lines.map((line) => theme.fg("muted", line));
  }
}

const TREE_HELP_ITEMS: Array<{
  keys: Keybinding[];
  extraKeys?: string;
  label: string;
  labelFirst?: boolean;
}> = [
  { keys: ["tui.select.up", "tui.select.down"], extraKeys: "wheel", label: "move" },
  { keys: ["tui.editor.cursorLeft", "tui.editor.cursorRight"], label: "page" },
  { keys: ["app.tree.foldOrUp", "app.tree.unfoldOrDown"], label: "branch" },
  { keys: ["app.message.copy"], label: "copy" },
  { keys: ["app.tree.editLabel"], label: "label" },
  { keys: ["app.tree.toggleLabelTimestamp"], label: "label time" },
  {
    keys: [
      "app.tree.filter.default",
      "app.tree.filter.noTools",
      "app.tree.filter.userOnly",
      "app.tree.filter.labeledOnly",
      "app.tree.filter.all",
    ],
    label: "filters",
    labelFirst: true,
  },
  {
    keys: ["app.tree.filter.cycleForward", "app.tree.filter.cycleBackward"],
    label: "cycle",
    labelFirst: true,
  },
];

function formatHelpKeys(keybindings: Keybinding[]): string {
  const keys: string[] = [];
  for (const keybinding of keybindings) {
    const key = getKeybindings().getKeys(keybinding)[0];
    if (key !== undefined) keys.push(key);
  }
  if (keys.length === 0) return "";

  return formatKeyText(compactRawKeys(keys))
    .replace(/\bpageUp\b/g, "pgup")
    .replace(/\bpageDown\b/g, "pgdn")
    .replace(/\bup\b/g, "↑")
    .replace(/\bdown\b/g, "↓")
    .replace(/\bleft\b/g, "←")
    .replace(/\bright\b/g, "→");
}

function compactRawKeys(keys: string[]): string {
  if (keys.length === 1) return keys[0];

  const parts = keys.map((key) => {
    const separatorIndex = key.lastIndexOf("+");
    return separatorIndex === -1
      ? { prefix: "", suffix: key }
      : { prefix: key.slice(0, separatorIndex + 1), suffix: key.slice(separatorIndex + 1) };
  });
  const prefix = parts[0].prefix;
  return prefix && parts.every((part) => part.prefix === prefix)
    ? `${prefix}${parts.map((part) => part.suffix).join("/")}`
    : keys.join("/");
}

/** Label input component shown when editing a label */
class LabelInput implements Component, Focusable {
  private input: Input;
  private entryId: string;
  public onSubmit?: (entryId: string, label: string | undefined) => void;
  public onCancel?: () => void;

  // Focusable implementation - propagate to input for IME cursor positioning
  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.input.focused = value;
  }

  constructor(entryId: string, currentLabel: string | undefined) {
    this.entryId = entryId;
    this.input = new Input();
    if (currentLabel) {
      this.input.setValue(currentLabel);
    }
  }

  invalidate(): void {}

  render(width: number): string[] {
    const lines: string[] = [];
    const indent = "  ";
    const availableWidth = width - indent.length;
    lines.push(truncateToWidth(`${indent}${theme.fg("muted", "label (empty to remove):")}`, width));
    lines.push(
      ...this.input
        .render(availableWidth)
        .map((line) => truncateToWidth(`${indent}${line}`, width)),
    );
    lines.push(
      truncateToWidth(
        `${indent}${keyHint("tui.select.confirm", "save")}  ${keyHint("tui.select.cancel", "close")}`,
        width,
      ),
    );
    return lines;
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    if (kb.matches(keyData, "tui.select.confirm")) {
      const value = this.input.getValue().trim();
      this.onSubmit?.(this.entryId, value || undefined);
    } else if (kb.matches(keyData, "tui.select.cancel")) {
      this.onCancel?.();
    } else {
      this.input.handleInput(keyData);
    }
  }
}

/**
 * Component that renders a session tree selector for navigation
 */
export class TreeSelectorComponent extends Container implements Focusable {
  get pointerPolicy(): "full" | "none" {
    return this.labelInput === null ? "full" : "none";
  }

  private treeList: SessionTreeAdapter;
  private labelInput: LabelInput | null = null;
  private labelInputContainer: Container;
  private treeContainer: Container;
  private onLabelChangeCallback: ((entryId: string, label: string | undefined) => void) | undefined;
  public onCopy?: (text: string | undefined) => void | Promise<void>;
  public onError?: (error: unknown) => void;

  // Focusable implementation - propagate to labelInput when active for IME cursor positioning
  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    // Propagate to labelInput when it's active
    if (this.labelInput) {
      this.labelInput.focused = value;
    }
  }

  constructor(
    tree: SessionTreeNode[],
    currentLeafId: string | null,
    terminalHeight: number,
    onSelect: (entryId: string) => void | Promise<void>,
    onCancel: () => void,
    onLabelChange?: (entryId: string, label: string | undefined) => void,
    initialSelectedId?: string,
    initialFilterMode?: FilterMode,
  ) {
    super();

    this.onLabelChangeCallback = onLabelChange;
    const maxVisibleLines = Math.max(5, Math.floor(terminalHeight / 2));

    this.treeList = new SessionTreeAdapter(
      tree,
      currentLeafId,
      maxVisibleLines,
      initialSelectedId,
      initialFilterMode,
    );
    this.treeList.onSelect = onSelect;
    this.treeList.onCancel = onCancel;
    this.treeList.onCopy = (text) => this.onCopy?.(text);
    this.treeList.onError = (error) => this.onError?.(error);
    this.treeList.onLabelEdit = (entryId, currentLabel) =>
      this.showLabelInput(entryId, currentLabel);

    this.treeContainer = new Container();
    this.treeContainer.addChild(this.treeList);

    this.labelInputContainer = new Container();

    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder());
    this.addChild(new Text(theme.bold("  Session Tree"), 1, 0));
    this.addChild(new TreeHelp());
    this.addChild(new SearchLine(this.treeList));
    this.addChild(new DynamicBorder());
    this.addChild(new Spacer(1));
    this.addChild(this.treeContainer);
    this.addChild(this.labelInputContainer);
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder());

    if (tree.length === 0) {
      setTimeout(() => onCancel(), 100);
    }
  }

  private showLabelInput(entryId: string, currentLabel: string | undefined): void {
    this.labelInput = new LabelInput(entryId, currentLabel);
    this.labelInput.onSubmit = (id, label) => {
      this.treeList.updateNodeLabel(id, label);
      this.onLabelChangeCallback?.(id, label);
      this.hideLabelInput();
    };
    this.labelInput.onCancel = () => this.hideLabelInput();

    // Propagate current focused state to the new labelInput
    this.labelInput.focused = this.isFocused;

    this.treeContainer.clear();
    this.labelInputContainer.clear();
    this.labelInputContainer.addChild(this.labelInput);
  }

  private hideLabelInput(): void {
    this.labelInput = null;
    this.labelInputContainer.clear();
    this.treeContainer.clear();
    this.treeContainer.addChild(this.treeList);
  }

  handleInput(keyData: string): void {
    if (this.labelInput) {
      this.labelInput.handleInput(keyData);
    } else {
      this.treeList.handleInput(keyData);
    }
  }

  getTreeList(): SessionTreeAdapter {
    return this.treeList;
  }
}
