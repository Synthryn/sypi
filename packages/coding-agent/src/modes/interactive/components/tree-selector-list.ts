import {
  type Component,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
} from "@synthryn/sypi-tui";
import type { SessionTreeNode } from "../../../core/session-manager.ts";
import {
  renderTreeList,
  type FilterMode,
  type FlatNode,
  type ToolCallInfo,
} from "./tree-selector-render.ts";
import { flattenTree, recalculateVisualStructure } from "./tree-selector-structure.ts";

export class TreeList implements Component {
  private flatNodes: FlatNode[] = [];
  private filteredNodes: FlatNode[] = [];
  private selectedIndex = 0;
  private currentLeafId: string | null;
  private maxVisibleLines: number;
  private filterMode: FilterMode = "default";
  private searchQuery = "";
  private toolCallMap: Map<string, ToolCallInfo> = new Map();
  private multipleRoots = false;
  private showLabelTimestamps = false;
  private activePathIds: Set<string> = new Set();
  private visibleParentMap: Map<string, string | null> = new Map();
  private visibleChildrenMap: Map<string | null, string[]> = new Map();
  private lastSelectedId: string | null = null;
  private foldedNodes: Set<string> = new Set();

  public onSelect?: (entryId: string) => void | Promise<void>;
  public onCancel?: () => void;
  public onCopy?: (text: string | undefined) => void | Promise<void>;
  public onLabelEdit?: (entryId: string, currentLabel: string | undefined) => void;
  public onError?: (error: unknown) => void;

  constructor(
    tree: SessionTreeNode[],
    currentLeafId: string | null,
    maxVisibleLines: number,
    initialSelectedId?: string,
    initialFilterMode?: FilterMode,
  ) {
    this.currentLeafId = currentLeafId;
    this.maxVisibleLines = maxVisibleLines;
    this.filterMode = initialFilterMode ?? "default";
    this.multipleRoots = tree.length > 1;
    this.flatNodes = flattenTree(tree, this.currentLeafId, this.toolCallMap);
    this.buildActivePath();
    this.applyFilter();

    // Start with initialSelectedId if provided, otherwise current leaf
    const targetId = initialSelectedId ?? currentLeafId;
    this.selectedIndex = this.findNearestVisibleIndex(targetId);
    this.lastSelectedId = this.filteredNodes[this.selectedIndex]?.node.entry.id ?? null;
  }

  /**
   * Find the index of the nearest visible entry, walking up the parent chain if needed.
   * Returns the index in filteredNodes, or the last index as fallback. An empty
   * list has no valid index; it returns 0 so selectedIndex rests at the same
   * clamped value applyFilter produces, and every consumer reads
   * filteredNodes[selectedIndex] behind optional chaining.
   */
  private findNearestVisibleIndex(entryId: string | null): number {
    if (this.filteredNodes.length === 0) return 0;

    // Build a map for parent lookup
    const entryMap = new Map<string, FlatNode>();
    for (const flatNode of this.flatNodes) {
      entryMap.set(flatNode.node.entry.id, flatNode);
    }

    // Build a map of visible entry IDs to their indices in filteredNodes
    const visibleIdToIndex = new Map<string, number>(
      this.filteredNodes.map((node, i) => [node.node.entry.id, i]),
    );

    // Walk from entryId up to root, looking for a visible entry
    let currentId = entryId;
    while (currentId !== null) {
      const index = visibleIdToIndex.get(currentId);
      if (index !== undefined) return index;
      const node = entryMap.get(currentId);
      if (!node) break;
      currentId = node.node.entry.parentId ?? null;
    }

    // Fallback: last visible entry
    return this.filteredNodes.length - 1;
  }

  /** Build the set of entry IDs on the path from root to current leaf */
  private buildActivePath(): void {
    this.activePathIds.clear();
    if (!this.currentLeafId) return;

    // Build a map of id -> entry for parent lookup
    const entryMap = new Map<string, FlatNode>();
    for (const flatNode of this.flatNodes) {
      entryMap.set(flatNode.node.entry.id, flatNode);
    }

    // Walk from leaf to root
    let currentId: string | null = this.currentLeafId;
    while (currentId) {
      this.activePathIds.add(currentId);
      const node = entryMap.get(currentId);
      if (!node) break;
      currentId = node.node.entry.parentId ?? null;
    }
  }

  private applyFilter(): void {
    // Update lastSelectedId only when we have a valid selection (non-empty list)
    // This preserves the selection when switching through empty filter results
    if (this.filteredNodes.length > 0) {
      this.lastSelectedId =
        this.filteredNodes[this.selectedIndex]?.node.entry.id ?? this.lastSelectedId;
    }

    const searchTokens = this.searchQuery.toLowerCase().split(/\s+/).filter(Boolean);

    this.filteredNodes = this.flatNodes.filter((flatNode) => {
      const entry = flatNode.node.entry;
      const isCurrentLeaf = entry.id === this.currentLeafId;

      // Skip assistant messages with only tool calls (no text) unless error/aborted
      // Always show current leaf so active position is visible
      if (entry.type === "message" && entry.message.role === "assistant" && !isCurrentLeaf) {
        const msg = entry.message as { stopReason?: string; content?: unknown };
        const hasText = this.hasTextContent(msg.content);
        const isErrorOrAborted =
          msg.stopReason && msg.stopReason !== "stop" && msg.stopReason !== "toolUse";
        // Only hide if no text AND not an error/aborted message
        if (!hasText && !isErrorOrAborted) {
          return false;
        }
      }

      // Apply filter mode
      let passesFilter = true;
      // Entry types hidden in default view (settings/bookkeeping)
      const isSettingsEntry =
        entry.type === "label" ||
        entry.type === "custom" ||
        entry.type === "model_change" ||
        entry.type === "thinking_level_change" ||
        entry.type === "session_info";

      switch (this.filterMode) {
        case "user-only":
          // Just user messages
          passesFilter = entry.type === "message" && entry.message.role === "user";
          break;
        case "no-tools":
          // Default minus tool results
          passesFilter =
            !isSettingsEntry && !(entry.type === "message" && entry.message.role === "toolResult");
          break;
        case "labeled-only":
          // Just labeled entries
          passesFilter = flatNode.node.label !== undefined;
          break;
        case "all":
          // Show everything
          passesFilter = true;
          break;
        default:
          // Default mode: hide settings/bookkeeping entries
          passesFilter = !isSettingsEntry;
          break;
      }

      if (!passesFilter) return false;

      // Apply search filter
      if (searchTokens.length > 0) {
        const nodeText = this.getSearchableText(flatNode.node).toLowerCase();
        return searchTokens.every((token) => nodeText.includes(token));
      }

      return true;
    });

    // Filter out descendants of folded nodes.
    if (this.foldedNodes.size > 0) {
      const skipSet = new Set<string>();
      for (const flatNode of this.flatNodes) {
        const { id, parentId } = flatNode.node.entry;
        if (
          parentId !== null &&
          parentId !== undefined &&
          (this.foldedNodes.has(parentId) || skipSet.has(parentId))
        ) {
          skipSet.add(id);
        }
      }
      this.filteredNodes = this.filteredNodes.filter(
        (flatNode) => !skipSet.has(flatNode.node.entry.id),
      );
    }

    // Recalculate visual structure (indent, connectors, gutters) based on visible tree
    const structure = recalculateVisualStructure(this.flatNodes, this.filteredNodes);
    this.multipleRoots = structure.multipleRoots;
    this.visibleParentMap = structure.visibleParentMap;
    this.visibleChildrenMap = structure.visibleChildrenMap;

    // Try to preserve cursor on the same node, or find nearest visible ancestor
    if (this.lastSelectedId) {
      this.selectedIndex = this.findNearestVisibleIndex(this.lastSelectedId);
    } else if (this.selectedIndex >= this.filteredNodes.length) {
      // Clamp index if out of bounds
      this.selectedIndex = Math.max(0, this.filteredNodes.length - 1);
    }

    // Update lastSelectedId to the actual selection (may have changed due to parent walk)
    if (this.filteredNodes.length > 0) {
      this.lastSelectedId =
        this.filteredNodes[this.selectedIndex]?.node.entry.id ?? this.lastSelectedId;
    }
  }

  /** Get searchable text content from a node */
  private getSearchableText(node: SessionTreeNode): string {
    const entry = node.entry;
    const parts: string[] = [];

    if (node.label) {
      parts.push(node.label);
    }

    switch (entry.type) {
      case "message": {
        const msg = entry.message;
        parts.push(msg.role);
        if ("content" in msg && msg.content) {
          parts.push(this.extractContent(msg.content));
        }
        if (msg.role === "bashExecution") {
          const bashMsg = msg as { command?: string };
          if (bashMsg.command) parts.push(bashMsg.command);
        }
        break;
      }
      case "custom_message": {
        parts.push(entry.customType);
        if (typeof entry.content === "string") {
          parts.push(entry.content);
        } else {
          parts.push(this.extractContent(entry.content));
        }
        break;
      }
      case "compaction":
        parts.push("compaction");
        break;
      case "branch_summary":
        parts.push("branch summary", entry.summary);
        break;
      case "session_info":
        parts.push("title");
        if (entry.name) parts.push(entry.name);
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

  invalidate(): void {}

  getSearchQuery(): string {
    return this.searchQuery;
  }

  getSelectedNode(): SessionTreeNode | undefined {
    return this.filteredNodes[this.selectedIndex]?.node;
  }

  copySelected(): void {
    const node = this.getSelectedNode();
    this.runCallback(() => this.onCopy?.(node ? this.getEntryCopyText(node) : undefined));
  }

  updateNodeLabel(entryId: string, label: string | undefined, labelTimestamp?: string): void {
    for (const flatNode of this.flatNodes) {
      if (flatNode.node.entry.id === entryId) {
        if (label === undefined) {
          delete flatNode.node.label;
        } else {
          flatNode.node.label = label;
        }
        if (label) {
          flatNode.node.labelTimestamp = labelTimestamp ?? new Date().toISOString();
        } else {
          delete flatNode.node.labelTimestamp;
        }
        break;
      }
    }
  }

  render(width: number, context?: RenderContext): string[] {
    const lines = renderTreeList(
      {
        filteredNodes: this.filteredNodes,
        selectedIndex: this.selectedIndex,
        maxVisibleLines: this.maxVisibleLines,
        searchQuery: this.searchQuery,
        filterMode: this.filterMode,
        showLabelTimestamps: this.showLabelTimestamps,
        activePathIds: this.activePathIds,
        foldedNodes: this.foldedNodes,
        multipleRoots: this.multipleRoots,
        toolCallMap: this.toolCallMap,
        extractContent: (content) => this.extractContent(content),
        isFoldable: (entryId) => this.isFoldable(entryId),
      },
      width,
    );
    const startIndex = Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(this.maxVisibleLines / 2),
        this.filteredNodes.length - this.maxVisibleLines,
      ),
    );
    const endIndex = Math.min(startIndex + this.maxVisibleLines, this.filteredNodes.length);
    for (let index = startIndex; index < endIndex; index += 1) {
      const entry = this.filteredNodes[index]?.node.entry;
      if (entry === undefined) continue;
      context?.publish({
        id: `tree-entry:${entry.id}`,
        column: 0,
        row: index - startIndex,
        width: Math.max(1, width),
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent) => this.handleNodePointer(index, intent),
      });
    }
    return lines;
  }

  private moveSelection(delta: number, wrap = true): void {
    if (this.filteredNodes.length === 0) return;
    const next = this.selectedIndex + delta;
    this.selectedIndex = wrap
      ? (next + this.filteredNodes.length) % this.filteredNodes.length
      : Math.max(0, Math.min(this.filteredNodes.length - 1, next));
  }

  private handleNodePointer(index: number, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      if (this.searchQuery !== "") {
        this.searchQuery = "";
        this.foldedNodes.clear();
        this.applyFilter();
      } else {
        this.onCancel?.();
      }
      return;
    }
    if (intent.kind === "scroll") {
      this.moveSelection(intent.delta, false);
      return;
    }
    if (this.filteredNodes[index] === undefined) return;
    this.selectedIndex = index;
    if (intent.kind !== "activate") return;
    const selected = this.filteredNodes[index];
    if (selected !== undefined) {
      this.runCallback(() => this.onSelect?.(selected.node.entry.id));
    }
  }

  private extractContent(content: unknown): string {
    return this.extractFullContent(content).slice(0, 200);
  }

  private extractFullContent(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";

    let result = "";
    for (const block of content) {
      if (typeof block === "object" && block !== null && "type" in block && block.type === "text") {
        result += (block as { text: string }).text;
      }
    }
    return result;
  }

  private getEntryCopyText(node: SessionTreeNode): string | undefined {
    const entry = node.entry;
    let text: string | undefined;

    switch (entry.type) {
      case "message":
        if (entry.message.role === "bashExecution") {
          text = entry.message.command;
        } else if ("content" in entry.message) {
          text = this.extractFullContent(entry.message.content);
          if (!text && entry.message.role === "assistant") {
            text = entry.message.errorMessage;
          }
        }
        break;
      case "custom_message":
        text = this.extractFullContent(entry.content);
        break;
      case "compaction":
        text = entry.summary;
        break;
      case "branch_summary":
        text = entry.summary;
        break;
    }

    return text?.trim() ? text : undefined;
  }

  private hasTextContent(content: unknown): boolean {
    if (typeof content === "string") return content.trim().length > 0;
    if (Array.isArray(content)) {
      for (const c of content) {
        if (typeof c === "object" && c !== null && "type" in c && c.type === "text") {
          const text = (c as { text?: string }).text;
          if (text && text.trim().length > 0) return true;
        }
      }
    }
    return false;
  }

  private runCallback(callback: () => void | Promise<void>): void {
    try {
      void Promise.resolve(callback()).catch((error: unknown) => this.onError?.(error));
    } catch (error: unknown) {
      this.onError?.(error);
    }
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    if (kb.matches(keyData, "tui.select.up")) {
      this.moveSelection(-1);
    } else if (kb.matches(keyData, "tui.select.down")) {
      this.moveSelection(1);
    } else if (kb.matches(keyData, "app.tree.foldOrUp")) {
      const currentId = this.filteredNodes[this.selectedIndex]?.node.entry.id;
      if (currentId && this.isFoldable(currentId) && !this.foldedNodes.has(currentId)) {
        this.foldedNodes.add(currentId);
        this.applyFilter();
      } else {
        this.selectedIndex = this.findBranchSegmentStart("up");
      }
    } else if (kb.matches(keyData, "app.tree.unfoldOrDown")) {
      const currentId = this.filteredNodes[this.selectedIndex]?.node.entry.id;
      if (currentId && this.foldedNodes.has(currentId)) {
        this.foldedNodes.delete(currentId);
        this.applyFilter();
      } else {
        this.selectedIndex = this.findBranchSegmentStart("down");
      }
    } else if (
      kb.matches(keyData, "tui.editor.cursorLeft") ||
      kb.matches(keyData, "tui.select.pageUp")
    ) {
      // Page up
      this.selectedIndex = Math.max(0, this.selectedIndex - this.maxVisibleLines);
    } else if (
      kb.matches(keyData, "tui.editor.cursorRight") ||
      kb.matches(keyData, "tui.select.pageDown")
    ) {
      // Page down
      this.selectedIndex = Math.min(
        this.filteredNodes.length - 1,
        this.selectedIndex + this.maxVisibleLines,
      );
    } else if (kb.matches(keyData, "tui.select.confirm")) {
      const selected = this.filteredNodes[this.selectedIndex];
      if (selected && this.onSelect) {
        this.runCallback(() => this.onSelect?.(selected.node.entry.id));
      }
    } else if (kb.matches(keyData, "app.message.copy")) {
      this.copySelected();
    } else if (kb.matches(keyData, "tui.select.cancel")) {
      if (this.searchQuery) {
        this.searchQuery = "";
        this.foldedNodes.clear();
        this.applyFilter();
      } else {
        this.onCancel?.();
      }
    } else if (kb.matches(keyData, "app.tree.filter.default")) {
      // Direct filter: default
      this.filterMode = "default";
      this.foldedNodes.clear();
      this.applyFilter();
    } else if (kb.matches(keyData, "app.tree.filter.noTools")) {
      // Toggle filter: no-tools ↔ default
      this.filterMode = this.filterMode === "no-tools" ? "default" : "no-tools";
      this.foldedNodes.clear();
      this.applyFilter();
    } else if (kb.matches(keyData, "app.tree.filter.userOnly")) {
      // Toggle filter: user-only ↔ default
      this.filterMode = this.filterMode === "user-only" ? "default" : "user-only";
      this.foldedNodes.clear();
      this.applyFilter();
    } else if (kb.matches(keyData, "app.tree.filter.labeledOnly")) {
      // Toggle filter: labeled-only ↔ default
      this.filterMode = this.filterMode === "labeled-only" ? "default" : "labeled-only";
      this.foldedNodes.clear();
      this.applyFilter();
    } else if (kb.matches(keyData, "app.tree.filter.all")) {
      // Toggle filter: all ↔ default
      this.filterMode = this.filterMode === "all" ? "default" : "all";
      this.foldedNodes.clear();
      this.applyFilter();
    } else if (kb.matches(keyData, "app.tree.filter.cycleBackward")) {
      // Cycle filter backwards
      const modes: FilterMode[] = ["default", "no-tools", "user-only", "labeled-only", "all"];
      const currentIndex = modes.indexOf(this.filterMode);
      const previousMode = modes[(currentIndex - 1 + modes.length) % modes.length];
      if (previousMode !== undefined) this.filterMode = previousMode;
      this.foldedNodes.clear();
      this.applyFilter();
    } else if (kb.matches(keyData, "app.tree.filter.cycleForward")) {
      // Cycle filter forwards: default → no-tools → user-only → labeled-only → all → default
      const modes: FilterMode[] = ["default", "no-tools", "user-only", "labeled-only", "all"];
      const currentIndex = modes.indexOf(this.filterMode);
      const nextMode = modes[(currentIndex + 1) % modes.length];
      if (nextMode !== undefined) this.filterMode = nextMode;
      this.foldedNodes.clear();
      this.applyFilter();
    } else if (kb.matches(keyData, "tui.editor.deleteCharBackward")) {
      if (this.searchQuery.length > 0) {
        this.searchQuery = this.searchQuery.slice(0, -1);
        this.foldedNodes.clear();
        this.applyFilter();
      }
    } else if (kb.matches(keyData, "app.tree.editLabel")) {
      const selected = this.filteredNodes[this.selectedIndex];
      if (selected && this.onLabelEdit) {
        this.onLabelEdit(selected.node.entry.id, selected.node.label);
      }
    } else if (kb.matches(keyData, "app.tree.toggleLabelTimestamp")) {
      this.showLabelTimestamps = !this.showLabelTimestamps;
    } else {
      const hasControlChars = Array.from(keyData).some((ch) => {
        const code = ch.charCodeAt(0);
        return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
      });
      if (!hasControlChars && keyData.length > 0) {
        this.searchQuery += keyData;
        this.foldedNodes.clear();
        this.applyFilter();
      }
    }
  }

  /**
   * Whether a node can be folded. A node is foldable if it has visible children
   * and is either a root (no visible parent) or a segment start (visible parent
   * has multiple visible children).
   */
  private isFoldable(entryId: string): boolean {
    const children = this.visibleChildrenMap.get(entryId);
    if (!children || children.length === 0) return false;
    const parentId = this.visibleParentMap.get(entryId);
    if (parentId === null || parentId === undefined) return true;
    const siblings = this.visibleChildrenMap.get(parentId);
    return siblings !== undefined && siblings.length > 1;
  }

  /**
   * Find the index of the next branch segment start in the given direction.
   * A segment start is the first child of a branch point.
   *
   * "up" walks the visible parent chain; "down" walks visible children
   * (always following the first child).
   */
  private findBranchSegmentStart(direction: "up" | "down"): number {
    const selectedId = this.filteredNodes[this.selectedIndex]?.node.entry.id;
    if (!selectedId) return this.selectedIndex;

    const indexByEntryId = new Map(this.filteredNodes.map((node, i) => [node.node.entry.id, i]));
    let currentId: string = selectedId;
    if (direction === "down") {
      while (true) {
        const children: string[] = this.visibleChildrenMap.get(currentId) ?? [];
        const firstChild = children[0];
        if (firstChild === undefined) return indexByEntryId.get(currentId) ?? this.selectedIndex;
        if (children.length > 1) return indexByEntryId.get(firstChild) ?? this.selectedIndex;
        currentId = firstChild;
      }
    }

    // direction === "up"
    while (true) {
      const parentId: string | null = this.visibleParentMap.get(currentId) ?? null;
      if (parentId === null) return indexByEntryId.get(currentId) ?? this.selectedIndex;
      const children = this.visibleChildrenMap.get(parentId) ?? [];
      if (children.length > 1) {
        const segmentStart = indexByEntryId.get(currentId);
        if (segmentStart !== undefined && segmentStart < this.selectedIndex) {
          return segmentStart;
        }
      }
      currentId = parentId;
    }
  }
}
