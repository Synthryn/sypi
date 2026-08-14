import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import * as os from "node:os";
import {
  type Component,
  Container,
  type CancelClaim,
  type Focusable,
  getKeybindings,
  type PointerPolicy,
  type RenderContext,
  type RenderedRegion,
  Spacer,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { KeybindingsManager } from "../../../core/keybindings.ts";
import {
  loadSessionSearchText,
  type SessionInfo,
  type SessionListProgress,
} from "../../../core/session-manager.ts";
import {
  SearchablePicker,
  type SearchablePickerTheme,
} from "../../../core/tui/searchable-picker.ts";
import { canonicalizePath as _canonicalizePath } from "../../../utils/paths.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { ExtensionInputComponent } from "./extension-input.ts";
import { keyHint, keyText, rawKeyHint } from "./keybinding-hints.ts";
import {
  filterAndSortSessions,
  hasSessionName,
  type NameFilter,
  type SortMode,
} from "./session-selector-search.ts";

type SessionScope = "current" | "all";

interface SessionHeaderActions {
  readonly onToggleScope: () => void;
  readonly onToggleSort: () => void;
  readonly onToggleNameFilter: () => void;
}

function shortenPath(path: string): string {
  const home = os.homedir();
  if (!path) return path;
  if (path.startsWith(home)) {
    return `~${path.slice(home.length)}`;
  }
  return path;
}

function formatSessionDate(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return "now";
  if (diffMins < 60) return `${diffMins}m`;
  if (diffHours < 24) return `${diffHours}h`;
  if (diffDays < 7) return `${diffDays}d`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo`;
  return `${Math.floor(diffDays / 365)}y`;
}

function canonicalizePath(path: string | undefined): string | undefined {
  if (!path) return path;
  return _canonicalizePath(path);
}

class SessionSelectorHeader implements Component {
  private readonly actions: SessionHeaderActions;
  private scope: SessionScope;
  private sortMode: SortMode;
  private nameFilter: NameFilter;
  private requestRender: () => void;
  private loading = false;
  private loadProgress: { loaded: number; total: number } | null = null;
  private showPath = false;
  private confirmingDeletePath: string | null = null;
  private statusMessage: { type: "info" | "error"; message: string } | null = null;
  private statusTimeout: ReturnType<typeof setTimeout> | null = null;
  private showRenameHint = false;

  constructor(
    scope: SessionScope,
    sortMode: SortMode,
    nameFilter: NameFilter,
    requestRender: () => void,
    actions: SessionHeaderActions,
  ) {
    this.actions = actions;
    this.scope = scope;
    this.sortMode = sortMode;
    this.nameFilter = nameFilter;
    this.requestRender = requestRender;
  }

  setScope(scope: SessionScope): void {
    this.scope = scope;
  }

  setSortMode(sortMode: SortMode): void {
    this.sortMode = sortMode;
  }

  setNameFilter(nameFilter: NameFilter): void {
    this.nameFilter = nameFilter;
  }

  setLoading(loading: boolean): void {
    this.loading = loading;
    // Progress is scoped to the current load; clear whenever the loading state is set
    this.loadProgress = null;
  }

  setProgress(loaded: number, total: number): void {
    this.loadProgress = { loaded, total };
  }

  setShowPath(showPath: boolean): void {
    this.showPath = showPath;
  }

  setShowRenameHint(show: boolean): void {
    this.showRenameHint = show;
  }

  setConfirmingDeletePath(path: string | null): void {
    this.confirmingDeletePath = path;
  }

  private clearStatusTimeout(): void {
    if (!this.statusTimeout) return;
    clearTimeout(this.statusTimeout);
    this.statusTimeout = null;
  }

  setStatusMessage(
    msg: { type: "info" | "error"; message: string } | null,
    autoHideMs?: number,
  ): void {
    this.clearStatusTimeout();
    this.statusMessage = msg;
    if (!msg || !autoHideMs) return;

    this.statusTimeout = setTimeout(() => {
      this.statusMessage = null;
      this.statusTimeout = null;
      this.requestRender();
    }, autoHideMs);
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const title =
      this.scope === "current" ? "resume session (current folder)" : "resume session (all)";
    const leftText = theme.bold(title);

    const sortLabel =
      this.sortMode === "threaded" ? "threaded" : this.sortMode === "recent" ? "recent" : "fuzzy";
    const sortText = theme.fg("muted", "sort: ") + theme.fg("accent", sortLabel);

    const nameLabel = this.nameFilter === "all" ? "all" : "named";
    const nameText = theme.fg("muted", "name: ") + theme.fg("accent", nameLabel);

    let scopeText: string;
    if (this.loading) {
      const progressText = this.loadProgress
        ? `${this.loadProgress.loaded}/${this.loadProgress.total}`
        : "...";
      scopeText = `${theme.fg("muted", "○ current folder · ")}${theme.fg("accent", `loading ${progressText}`)}`;
    } else if (this.scope === "current") {
      scopeText = `${theme.fg("accent", "● current folder")}${theme.fg("muted", " · ○ all")}`;
    } else {
      scopeText = `${theme.fg("muted", "○ current folder · ")}${theme.fg("accent", "● all")}`;
    }

    const rightText = truncateToWidth(`${scopeText}  ${nameText}  ${sortText}`, width, "");
    const availableLeft = Math.max(0, width - visibleWidth(rightText) - 1);
    const left = truncateToWidth(leftText, availableLeft, "");
    const spacing = Math.max(0, width - visibleWidth(left) - visibleWidth(rightText));
    const rightColumn = visibleWidth(left) + spacing;
    const rightWidth = visibleWidth(rightText);
    const publishAction = (id: string, column: number, label: string, action: () => void): void => {
      const start = Math.max(0, column);
      const end = Math.min(width, rightColumn + rightWidth, column + visibleWidth(label));
      if (end <= start) return;
      context?.publish({
        id,
        column: start,
        row: 0,
        width: end - start,
        height: 1,
        clickOnly: true,
        handlePointer: (intent): void => {
          if (intent.kind === "activate" && this.confirmingDeletePath === null) action();
        },
      });
    };
    const scopeColumn = rightColumn;
    const nameColumn = scopeColumn + visibleWidth(scopeText) + 2;
    const sortColumn = nameColumn + visibleWidth(nameText) + 2;
    publishAction("session-header-scope", scopeColumn, scopeText, this.actions.onToggleScope);
    publishAction("session-header-name", nameColumn, nameText, this.actions.onToggleNameFilter);
    publishAction("session-header-sort", sortColumn, sortText, this.actions.onToggleSort);

    // Build hint lines - changes based on state (all branches truncate to width)
    let hintLine1: string;
    let hintLine2: string;
    if (this.confirmingDeletePath !== null) {
      const confirmHint = `delete session? ${keyHint("tui.select.confirm", "confirm")} · ${keyHint("tui.select.cancel", "close")}`;
      hintLine1 = theme.fg("error", truncateToWidth(confirmHint, width, "…"));
      hintLine2 = "";
    } else if (this.statusMessage) {
      const color = this.statusMessage.type === "error" ? "error" : "accent";
      hintLine1 = theme.fg(color, truncateToWidth(this.statusMessage.message, width, "…"));
      hintLine2 = "";
    } else {
      const pathState = this.showPath ? "(on)" : "(off)";
      const sep = theme.fg("muted", " · ");
      const hint1 =
        keyHint("tui.input.tab", "scope") +
        sep +
        theme.fg("muted", 're:<pattern> regex · "phrase" exact');
      const hint2Parts = [
        rawKeyHint("↑↓/wheel/pgup/pgdn", "move"),
        keyHint("app.session.toggleSort", "sort"),
        keyHint("app.session.toggleNamedFilter", "named"),
        keyHint("app.session.delete", "delete"),
        keyHint("app.session.togglePath", `path ${pathState}`),
      ];
      if (this.showRenameHint) {
        hint2Parts.push(keyHint("app.session.rename", "rename"));
      }
      const hint2 = hint2Parts.join(sep);
      hintLine1 = truncateToWidth(hint1, width, "…");
      hintLine2 = truncateToWidth(hint2, width, "…");
    }

    return [`${left}${" ".repeat(spacing)}${rightText}`, hintLine1, hintLine2];
  }
}

/** Resume-list threading; core/session-manager.ts owns a different SessionTreeNode. */
export interface SessionListTreeNode {
  session: SessionInfo;
  children: SessionListTreeNode[];
  latestActivity: number;
}

/** Flattened node for display with tree structure info */
interface FlatSessionNode {
  session: SessionInfo;
  depth: number;
  isLast: boolean;
  /** For each ancestor level, whether there are more siblings after it */
  ancestorContinues: boolean[];
}

function updateLatestActivity(node: SessionListTreeNode): number {
  let latestActivity = node.session.modified.getTime();
  for (const child of node.children) {
    latestActivity = Math.max(latestActivity, updateLatestActivity(child));
  }
  node.latestActivity = latestActivity;
  return latestActivity;
}

function sortNodes(nodes: SessionListTreeNode[]): void {
  nodes.sort((a, b) => b.latestActivity - a.latestActivity);
  for (const node of nodes) {
    sortNodes(node.children);
  }
}

/**
 * Build a tree structure from sessions based on parentSessionPath.
 * Roots and children are sorted by the latest modified date anywhere in their
 * own subtree (descending), so a thread stays where its most recent work is: a
 * root whose child was just used outranks a root modified longer ago.
 */
export function buildSessionTree(sessions: SessionInfo[]): SessionListTreeNode[] {
  const byPath = new Map<string, SessionListTreeNode>();

  for (const session of sessions) {
    const sessionPath = canonicalizePath(session.path) ?? session.path;
    byPath.set(sessionPath, { session, children: [], latestActivity: session.modified.getTime() });
  }

  const roots: SessionListTreeNode[] = [];

  // Attaching a node under an ancestor of itself (self-parent or a parent
  // cycle) would leave the whole cycle unreachable from any root and hide it
  // from the threaded view; break the cycle by rooting the node instead.
  const parentOf = new Map<SessionListTreeNode, SessionListTreeNode>();
  const wouldCycle = (node: SessionListTreeNode, parent: SessionListTreeNode): boolean => {
    for (
      let current: SessionListTreeNode | undefined = parent;
      current;
      current = parentOf.get(current)
    ) {
      if (current === node) return true;
    }
    return false;
  };

  for (const session of sessions) {
    const sessionPath = canonicalizePath(session.path) ?? session.path;
    const node = byPath.get(sessionPath);
    const parentPath = canonicalizePath(session.parentSessionPath);
    const parent = parentPath ? byPath.get(parentPath) : undefined;

    if (node && parent && parent !== node && !wouldCycle(node, parent)) {
      parent.children.push(node);
      parentOf.set(node, parent);
    } else if (node) {
      roots.push(node);
    }
  }

  for (const root of roots) {
    updateLatestActivity(root);
  }

  sortNodes(roots);

  return roots;
}

/**
 * Flatten tree into display list with tree structure metadata.
 */
function flattenSessionTree(roots: SessionListTreeNode[]): FlatSessionNode[] {
  const result: FlatSessionNode[] = [];

  const walk = (
    node: SessionListTreeNode,
    depth: number,
    ancestorContinues: boolean[],
    isLast: boolean,
  ): void => {
    result.push({ session: node.session, depth, isLast, ancestorContinues });

    for (let i = 0; i < node.children.length; i++) {
      const childIsLast = i === node.children.length - 1;
      // Only show continuation line for non-root ancestors
      const continues = depth > 0 ? !isLast : false;
      walk(node.children[i], depth + 1, [...ancestorContinues, continues], childIsLast);
    }
  };

  for (let i = 0; i < roots.length; i++) {
    walk(roots[i], 0, [], i === roots.length - 1);
  }

  return result;
}

class SessionList implements Component, Focusable {
  get inputLayer(): TuiInputLayer {
    return this.picker.inputLayer;
  }

  get cancelClaim(): CancelClaim {
    return this.picker.cancelClaim;
  }

  get pointerPolicy(): PointerPolicy {
    return this.picker.pointerPolicy;
  }

  public getSelectedSessionPath(): string | undefined {
    return this.picker.getSelection()?.value.session.path;
  }

  private allSessions: SessionInfo[] = [];
  private filteredSessions: FlatSessionNode[] = [];
  private selectedIndex = 0;
  private picker: SearchablePicker<FlatSessionNode>;
  private showCwd = false;
  private sortMode: SortMode = "threaded";
  private nameFilter: NameFilter = "all";
  private keybindings: KeybindingsManager;
  private showPath = false;
  private confirmingDeletePath: string | null = null;
  private currentSessionCanonicalPath: string | undefined;
  public onSelect?: (sessionPath: string) => void | Promise<void>;
  public onCancel?: () => void;
  public onToggleScope?: () => void;
  public onToggleSort?: () => void;
  public onToggleNameFilter?: () => void;
  public onTogglePath?: (showPath: boolean) => void;
  public onDeleteConfirmationChange?: (path: string | null) => void;
  public onDeleteSession?: (sessionPath: string) => Promise<void>;
  public onRenameSession?: (sessionPath: string) => void;
  public onError?: (message: string) => void;
  /** Fired when background search-text hydration changes what a query matches. */
  public onSearchTextLoaded?: () => void;
  private readonly maxVisible = 10;
  private searchTextAbort?: AbortController;

  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
  }

  constructor(
    sessions: SessionInfo[],
    showCwd: boolean,
    sortMode: SortMode,
    nameFilter: NameFilter,
    keybindings: KeybindingsManager,
    currentSessionFilePath?: string,
  ) {
    this.allSessions = sessions;
    this.showCwd = showCwd;
    this.sortMode = sortMode;
    this.nameFilter = nameFilter;
    this.keybindings = keybindings;
    this.currentSessionCanonicalPath = canonicalizePath(currentSessionFilePath);
    this.updateFilteredSessions("");
    this.picker = this.createPicker("");
    this.startSearchTextLoad();
  }

  setSortMode(sortMode: SortMode): void {
    this.sortMode = sortMode;
    this.filterSessions(this.picker.getQuery());
  }

  setNameFilter(nameFilter: NameFilter): void {
    this.nameFilter = nameFilter;
    this.filterSessions(this.picker.getQuery());
  }

  setSessions(sessions: SessionInfo[], showCwd: boolean): void {
    this.allSessions = sessions;
    this.showCwd = showCwd;
    this.filterSessions(this.picker.getQuery());
    this.startSearchTextLoad();
  }

  /**
   * Content search matches message bodies, which listing deliberately does not
   * load. Read them in the background so the list appears immediately and a
   * query typed before the read finishes re-runs against the fuller text.
   */
  private startSearchTextLoad(): void {
    this.searchTextAbort?.abort();
    const abort = new AbortController();
    this.searchTextAbort = abort;
    const sessions = this.allSessions;
    void loadSessionSearchText(sessions, abort.signal).then(() => {
      if (abort.signal.aborted || this.allSessions !== sessions || !this.picker.getQuery().trim()) {
        return false;
      }
      this.filterSessions(this.picker.getQuery());
      this.onSearchTextLoaded?.();
      return true;
    });
  }

  private filterSessions(query: string): void {
    const selectedPath = this.getSelectedSessionPath();
    this.updateFilteredSessions(query);
    const preservedIndex =
      selectedPath === undefined
        ? -1
        : this.filteredSessions.findIndex((node) => node.session.path === selectedPath);
    this.selectedIndex =
      preservedIndex >= 0
        ? preservedIndex
        : Math.min(this.selectedIndex, Math.max(0, this.filteredSessions.length - 1));
    this.replacePicker(query);
  }

  private updateFilteredSessions(query: string): void {
    const trimmed = query.trim();
    const nameFiltered =
      this.nameFilter === "all"
        ? this.allSessions
        : this.allSessions.filter((session) => hasSessionName(session));

    if (this.sortMode === "threaded" && !trimmed) {
      // Threaded mode without search: show tree structure
      const roots = buildSessionTree(nameFiltered);
      this.filteredSessions = flattenSessionTree(roots);
    } else {
      // Other modes or with search: flat list
      const filtered = filterAndSortSessions(nameFiltered, query, this.sortMode, "all");
      this.filteredSessions = filtered.map((session) => ({
        session,
        depth: 0,
        isLast: true,
        ancestorContinues: [],
      }));
    }
    this.selectedIndex = Math.min(
      this.selectedIndex,
      Math.max(0, this.filteredSessions.length - 1),
    );
  }

  private createPicker(query: string): SearchablePicker<FlatSessionNode> {
    const pickerTheme: SearchablePickerTheme = {
      ...getSelectListTheme(),
      selectedText: (text) => {
        const row = text.startsWith("→ ") ? `${theme.fg("accent", "› ")}${text.slice(2)}` : text;
        return theme.bg("selectedBg", row);
      },
      emptyState: (text) => theme.fg("muted", text),
      match: (text) => text,
    };
    return new SearchablePicker<FlatSessionNode>({
      items: this.filteredSessions.map((node) => ({ value: node, label: node.session.path })),
      initialQuery: query,
      selectedIndex: this.selectedIndex,
      maxVisibleRows: this.maxVisible,
      legend: false,
      emptyState: this.emptyMessage(),
      searchText: () => query,
      theme: pickerTheme,
      layout: {
        regionIdPrefix: "session-item",
        truncatePrimary: ({ item, isSelected, maxWidth }) => {
          const index = Number(item.value);
          const node = Number.isInteger(index) ? this.filteredSessions[index] : undefined;
          return node === undefined ? "" : this.renderSessionRow(node, maxWidth, isSelected);
        },
      },
      onSelect: ({ value }) => {
        void this.onSelect?.(value.session.path);
      },
      onCancel: () => this.onCancel?.(),
      onSelectionChange: ({ index }) => {
        this.selectedIndex = index;
      },
    });
  }

  private replacePicker(query: string): void {
    const previous = this.picker;
    this.picker = this.createPicker(query);
    previous.dispose();
  }

  private emptyMessage(): string {
    if (this.nameFilter === "named") {
      const toggleKey = keyText("app.session.toggleNamedFilter");
      return this.showCwd
        ? `  no named sessions found · ${toggleKey} to show all`
        : `  no named sessions in current folder · ${toggleKey} to show all · tab to view all`;
    }
    return this.showCwd
      ? "  no sessions found"
      : "  no sessions in current folder · tab to view all";
  }

  /** Stop background transcript hydration; reads continue otherwise after close. */
  dispose(): void {
    this.searchTextAbort?.abort();
    this.picker.dispose();
  }

  private setConfirmingDeletePath(path: string | null): void {
    this.confirmingDeletePath = path;
    this.onDeleteConfirmationChange?.(path);
  }

  private startDeleteConfirmationForSelectedSession(): void {
    const selected = this.picker.getSelection()?.value;
    if (!selected) return;

    if (this.isCurrentSessionPath(selected.session.path)) {
      this.onError?.("cannot delete the currently active session");
      return;
    }

    this.setConfirmingDeletePath(selected.session.path);
  }

  private isCurrentSessionPath(path: string): boolean {
    if (!this.currentSessionCanonicalPath) return false;
    return (canonicalizePath(path) ?? path) === this.currentSessionCanonicalPath;
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const pickerContext = context === undefined ? undefined : this.mapPickerContext(context);
    const lines = this.picker.render(width, pickerContext?.offset(1));
    const input = lines[0] ?? "";
    return [input, "", ...lines.slice(1)];
  }

  private buildTreePrefix(node: FlatSessionNode): string {
    if (node.depth === 0) {
      return "";
    }

    const parts = node.ancestorContinues.map((continues) => (continues ? "│  " : "   "));
    const branch = node.isLast ? "└─ " : "├─ ";
    return parts.join("") + branch;
  }

  private renderSessionRow(node: FlatSessionNode, width: number, isSelected: boolean): string {
    const session = node.session;
    const isConfirmingDelete = session.path === this.confirmingDeletePath;
    const isCurrent = this.isCurrentSessionPath(session.path);
    const prefix = this.buildTreePrefix(node);
    const hasName = Boolean(session.name);
    const displayText =
      session.name ??
      (session.firstMessage === "(no messages)" ? session.id : session.firstMessage);
    const normalizedMessage = Array.from(displayText)
      .map((character) => {
        const code = character.codePointAt(0);
        return code !== undefined && (code < 0x20 || code === 0x7f) ? " " : character;
      })
      .join("")
      .trim();
    const age = formatSessionDate(session.modified);
    let rightPart = `${session.messageCount} ${age}`;
    if (this.showCwd && session.cwd) rightPart = `${shortenPath(session.cwd)} ${rightPart}`;
    if (this.showPath) rightPart = `${shortenPath(session.path)} ${rightPart}`;

    const availableForMessage = width - visibleWidth(prefix) - visibleWidth(rightPart) - 2;
    const truncatedMessage = truncateToWidth(
      normalizedMessage,
      Math.max(10, availableForMessage),
      "…",
    );
    const messageColor = isConfirmingDelete
      ? "error"
      : isCurrent
        ? "accent"
        : hasName
          ? "warning"
          : undefined;
    let styledMessage =
      messageColor === undefined ? truncatedMessage : theme.fg(messageColor, truncatedMessage);
    if (isSelected) styledMessage = theme.bold(styledMessage);

    const leftPart = theme.fg("dim", prefix) + styledMessage;
    const spacing = Math.max(1, width - visibleWidth(leftPart) - visibleWidth(rightPart));
    const styledRight = theme.fg(isConfirmingDelete ? "error" : "dim", rightPart);
    return truncateToWidth(`${leftPart}${" ".repeat(spacing)}${styledRight}`, width);
  }

  private mapPickerContext(context: RenderContext): RenderContext {
    return {
      publish: (region: RenderedRegion): void => {
        const match = /^session-item-(\d+)$/.exec(region.id);
        const index = match === null ? undefined : Number(match[1]);
        const session = index === undefined ? undefined : this.filteredSessions[index]?.session;
        if (session === undefined) {
          context.publish(region);
          return;
        }
        context.publish({
          ...region,
          id: `session:${session.path}`,
          handlePointer: (intent) => {
            if (intent.kind === "dismiss" && this.confirmingDeletePath !== null) {
              this.setConfirmingDeletePath(null);
              return;
            }
            if (this.confirmingDeletePath !== null) return;
            region.handlePointer(intent);
          },
        });
      },
      offset: (rows, columns) => this.mapPickerContext(context.offset(rows, columns)),
      ...(context.setBounds === undefined
        ? {}
        : { setBounds: (bounds, anchor) => context.setBounds?.(bounds, anchor) }),
    };
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();

    if (this.confirmingDeletePath !== null) {
      if (kb.matches(keyData, "tui.select.confirm")) {
        const pathToDelete = this.confirmingDeletePath;
        this.setConfirmingDeletePath(null);
        void this.onDeleteSession?.(pathToDelete);
        return;
      }
      if (kb.matches(keyData, "tui.select.cancel")) {
        this.setConfirmingDeletePath(null);
        return;
      }
      return;
    }

    if (kb.matches(keyData, "tui.input.tab")) {
      if (this.onToggleScope) {
        this.onToggleScope();
      }
      return;
    }

    if (kb.matches(keyData, "app.session.toggleSort")) {
      this.onToggleSort?.();
      return;
    }

    if (this.keybindings.matches(keyData, "app.session.toggleNamedFilter")) {
      this.onToggleNameFilter?.();
      return;
    }

    if (kb.matches(keyData, "app.session.togglePath")) {
      this.showPath = !this.showPath;
      this.onTogglePath?.(this.showPath);
      return;
    }

    if (kb.matches(keyData, "app.session.delete")) {
      this.startDeleteConfirmationForSelectedSession();
      return;
    }

    if (kb.matches(keyData, "app.session.rename")) {
      const selected = this.picker.getSelection()?.value;
      if (selected) {
        this.onRenameSession?.(selected.session.path);
      }
      return;
    }

    if (kb.matches(keyData, "app.session.deleteNoninvasive")) {
      if (this.picker.getQuery().length > 0) {
        this.updatePickerQuery(keyData);
        return;
      }

      this.startDeleteConfirmationForSelectedSession();
      return;
    }

    if (kb.matches(keyData, "tui.select.up")) {
      this.selectIndex(this.selectedIndex - 1);
      return;
    }
    if (kb.matches(keyData, "tui.select.down")) {
      this.selectIndex(this.selectedIndex + 1);
      return;
    }
    if (kb.matches(keyData, "tui.select.pageUp")) {
      this.selectIndex(this.selectedIndex - this.maxVisible);
      return;
    }
    if (kb.matches(keyData, "tui.select.pageDown")) {
      this.selectIndex(this.selectedIndex + this.maxVisible);
      return;
    }

    this.updatePickerQuery(keyData);
  }

  private selectIndex(index: number): void {
    const next = Math.max(0, Math.min(index, this.filteredSessions.length - 1));
    if (next === this.selectedIndex) return;
    this.selectedIndex = next;
    this.replacePicker(this.picker.getQuery());
  }

  private updatePickerQuery(keyData: string): void {
    const previousQuery = this.picker.getQuery();
    this.picker.handleInput(keyData);
    const selection = this.picker.getSelection();
    if (selection !== undefined) this.selectedIndex = selection.index;
    const query = this.picker.getQuery();
    if (query !== previousQuery) this.filterSessions(query);
  }
}

type SessionsLoader = (onProgress?: SessionListProgress) => Promise<SessionInfo[]>;

/**
 * Delete a session file, trying the `trash` CLI first, then falling back to unlink
 */
async function deleteSessionFile(
  sessionPath: string,
): Promise<{ ok: boolean; method: "trash" | "unlink"; error?: string }> {
  // Try `trash` first (if installed)
  const trashArgs = sessionPath.startsWith("-") ? ["--", sessionPath] : [sessionPath];
  const trashResult = spawnSync("trash", trashArgs, { encoding: "utf-8" });

  const getTrashErrorHint = (): string | null => {
    const parts: string[] = [];
    if (trashResult.error) {
      parts.push(trashResult.error.message);
    }
    const stderr = trashResult.stderr?.trim();
    if (stderr) {
      parts.push(stderr.split("\n")[0] ?? stderr);
    }
    if (parts.length === 0) return null;
    return `trash: ${parts.join(" · ").slice(0, 200)}`;
  };

  // If trash reports success, or the file is gone afterwards, treat it as successful
  if (trashResult.status === 0 || !existsSync(sessionPath)) {
    return { ok: true, method: "trash" };
  }

  // Fallback to permanent deletion
  try {
    await unlink(sessionPath);
    return { ok: true, method: "unlink" };
  } catch (err) {
    const unlinkError = err instanceof Error ? err.message : String(err);
    const trashErrorHint = getTrashErrorHint();
    const error = trashErrorHint ? `${unlinkError} (${trashErrorHint})` : unlinkError;
    return { ok: false, method: "unlink", error };
  }
}

/**
 * Component that renders a session selector
 */
export class SessionSelectorComponent extends Container implements Focusable {
  get cancelClaim(): CancelClaim | undefined {
    return this.renameInput?.cancelClaim;
  }

  get inputLayer(): TuiInputLayer | undefined {
    return this.renameInput?.inputLayer;
  }

  get pointerPolicy(): "full" | "none" {
    return this.mode === "list" ? "full" : "none";
  }

  handleInput(data: string): void {
    if (this.mode === "rename") {
      const kb = getKeybindings();
      if (kb.matches(data, "tui.select.cancel")) {
        this.exitRenameMode();
        return;
      }
      this.renameInput?.handleInput(data);
      return;
    }

    this.sessionList.handleInput(data);
  }

  private canRename = true;
  private sessionList: SessionList;
  private header: SessionSelectorHeader;
  private keybindings: KeybindingsManager;
  private scope: SessionScope = "current";
  private sortMode: SortMode = "threaded";
  private nameFilter: NameFilter = "all";
  private currentSessions: SessionInfo[] | null = null;
  private allSessions: SessionInfo[] | null = null;
  private currentSessionsLoader: SessionsLoader;
  private allSessionsLoader: SessionsLoader;
  private requestRender: () => void;
  private renameSession:
    | ((sessionPath: string, currentName: string | undefined) => Promise<void>)
    | undefined;
  private currentLoading = false;
  private allLoading = false;
  /** Per-scope load sequence: a completion only applies while it is the newest
   *  load of its scope, so an overlapping refresh cannot resurrect stale rows. */
  private loadSeq: Record<SessionScope, number> = { current: 0, all: 0 };

  private mode: "list" | "rename" = "list";
  private renameInput: ExtensionInputComponent | undefined;
  private renameTargetPath: string | null = null;

  // Focusable implementation - propagate to sessionList for IME cursor positioning
  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.sessionList.focused = value;
    if (this.renameInput !== undefined) {
      this.renameInput.focused = value;
      if (value && this.mode === "rename") {
        this.renameInput.focused = true;
      }
    }
  }

  private buildBaseLayout(content: Component, options?: { showHeader?: boolean }): void {
    this.clear();
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder((s) => theme.fg("accent", s)));
    this.addChild(new Spacer(1));
    if (options?.showHeader ?? true) {
      this.addChild(this.header);
      this.addChild(new Spacer(1));
    }
    this.addChild(content);
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder((s) => theme.fg("accent", s)));
  }

  constructor(
    currentSessionsLoader: SessionsLoader,
    allSessionsLoader: SessionsLoader,
    onSelect: (sessionPath: string) => void | Promise<void>,
    onCancel: () => void,
    // Kept for call-site arity only: ctrl+c is consumed by the cancel binding
    // (tui.select.cancel), so a separate exit path never fires.
    _onExit: () => void,
    requestRender: () => void,
    options?: {
      renameSession?: (sessionPath: string, currentName: string | undefined) => Promise<void>;
      showRenameHint?: boolean;
      keybindings?: KeybindingsManager;
    },
    currentSessionFilePath?: string,
  ) {
    super();
    this.keybindings = options?.keybindings ?? KeybindingsManager.create();
    this.currentSessionsLoader = currentSessionsLoader;
    this.allSessionsLoader = allSessionsLoader;
    this.requestRender = requestRender;
    this.header = new SessionSelectorHeader(
      this.scope,
      this.sortMode,
      this.nameFilter,
      this.requestRender,
      {
        onToggleScope: () => this.toggleScope(),
        onToggleSort: () => this.toggleSortMode(),
        onToggleNameFilter: () => this.toggleNameFilter(),
      },
    );
    const renameSession = options?.renameSession;
    this.renameSession = renameSession;
    this.canRename = !!renameSession;
    this.header.setShowRenameHint(options?.showRenameHint ?? this.canRename);

    // Create session list (starts empty, will be populated after load)
    this.sessionList = new SessionList(
      [],
      false,
      this.sortMode,
      this.nameFilter,
      this.keybindings,
      currentSessionFilePath,
    );

    this.buildBaseLayout(this.sessionList);

    // Dispose on the way out so status timeouts and background transcript
    // hydration do not outlive the selector
    this.sessionList.onSelect = (sessionPath) => {
      this.dispose();
      void onSelect(sessionPath);
    };
    this.sessionList.onCancel = () => {
      this.dispose();
      onCancel();
    };
    this.sessionList.onToggleScope = () => this.toggleScope();
    this.sessionList.onToggleSort = () => this.toggleSortMode();
    this.sessionList.onToggleNameFilter = () => this.toggleNameFilter();
    this.sessionList.onRenameSession = (sessionPath) => {
      if (!renameSession) return;
      if (this.scope === "current" && this.currentLoading) return;
      if (this.scope === "all" && this.allLoading) return;

      const sessions =
        this.scope === "all" ? (this.allSessions ?? []) : (this.currentSessions ?? []);
      const session = sessions.find((s) => s.path === sessionPath);
      this.enterRenameMode(sessionPath, session?.name);
    };

    // Sync list events to header
    this.sessionList.onTogglePath = (showPath) => {
      this.header.setShowPath(showPath);
      this.requestRender();
    };
    this.sessionList.onDeleteConfirmationChange = (path) => {
      this.header.setConfirmingDeletePath(path);
      this.requestRender();
    };
    this.sessionList.onError = (msg) => {
      this.header.setStatusMessage({ type: "error", message: msg }, 3000);
      this.requestRender();
    };
    this.sessionList.onSearchTextLoaded = () => {
      this.requestRender();
    };

    // Handle session deletion
    this.sessionList.onDeleteSession = async (sessionPath: string) => {
      const result = await deleteSessionFile(sessionPath);

      if (result.ok) {
        if (this.currentSessions) {
          this.currentSessions = this.currentSessions.filter((s) => s.path !== sessionPath);
        }
        if (this.allSessions) {
          this.allSessions = this.allSessions.filter((s) => s.path !== sessionPath);
        }

        const sessions =
          this.scope === "all" ? (this.allSessions ?? []) : (this.currentSessions ?? []);
        const showCwd = this.scope === "all";
        this.sessionList.setSessions(sessions, showCwd);

        const msg = result.method === "trash" ? "session moved to trash" : "session deleted";
        this.header.setStatusMessage({ type: "info", message: msg }, 2000);
        await this.refreshSessionsAfterMutation();
      } else {
        const errorMessage = result.error ?? "unknown error";
        this.header.setStatusMessage(
          { type: "error", message: `failed to delete: ${errorMessage}` },
          3000,
        );
      }

      this.requestRender();
    };

    // Start loading current sessions immediately
    this.loadCurrentSessions();
  }

  private loadCurrentSessions(): void {
    void this.loadScope("current", "initial");
  }

  private enterRenameMode(sessionPath: string, currentName: string | undefined): void {
    this.mode = "rename";
    this.renameTargetPath = sessionPath;
    this.renameInput?.dispose();
    this.renameInput = new ExtensionInputComponent(
      "rename session",
      "enter a session name",
      (value) => {
        void this.confirmRename(value);
      },
      () => this.exitRenameMode(),
      { initialValue: currentName ?? "" },
    );
    this.renameInput.focused = true;
    this.renameInput.handleInput("\x01");

    const panel = new Container();
    panel.addChild(this.renameInput);

    this.buildBaseLayout(panel, { showHeader: false });
    this.requestRender();
  }

  private exitRenameMode(): void {
    this.mode = "list";
    this.renameTargetPath = null;
    this.renameInput?.dispose();
    this.renameInput = undefined;

    this.buildBaseLayout(this.sessionList);

    this.requestRender();
  }

  private async confirmRename(value: string): Promise<void> {
    const next = value.trim();
    if (!next) return;
    const target = this.renameTargetPath;
    if (!target) {
      this.exitRenameMode();
      return;
    }

    // Find current name for callback
    const renameSession = this.renameSession;
    if (!renameSession) {
      this.exitRenameMode();
      return;
    }

    try {
      await renameSession(target, next);
      await this.refreshSessionsAfterMutation();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.header.setStatusMessage(
        { type: "error", message: `failed to rename: ${message}` },
        3000,
      );
    } finally {
      this.exitRenameMode();
    }
  }

  private async loadScope(
    scope: SessionScope,
    reason: "initial" | "refresh" | "toggle",
  ): Promise<void> {
    const showCwd = scope === "all";

    // Mark loading
    if (scope === "current") {
      this.currentLoading = true;
    } else {
      this.allLoading = true;
    }

    const seq = ++this.loadSeq[scope];
    this.header.setScope(scope);
    this.header.setLoading(true);
    this.requestRender();

    const onProgress = (loaded: number, total: number) => {
      if (scope !== this.scope) return;
      if (seq !== this.loadSeq[scope]) return;
      this.header.setProgress(loaded, total);
      this.requestRender();
    };

    try {
      const sessions = await (scope === "current"
        ? this.currentSessionsLoader(onProgress)
        : this.allSessionsLoader(onProgress));

      // A newer load of this scope owns the cache and the view
      if (seq !== this.loadSeq[scope]) return;

      if (scope === "current") {
        this.currentSessions = sessions;
        this.currentLoading = false;
      } else {
        this.allSessions = sessions;
        this.allLoading = false;
      }

      if (scope !== this.scope) return;

      this.header.setLoading(false);
      this.sessionList.setSessions(sessions, showCwd);
      this.requestRender();
    } catch (err) {
      if (seq !== this.loadSeq[scope]) return;

      if (scope === "current") {
        this.currentLoading = false;
      } else {
        this.allLoading = false;
      }

      if (scope !== this.scope) return;

      const message = err instanceof Error ? err.message : String(err);
      this.header.setLoading(false);
      this.header.setStatusMessage(
        { type: "error", message: `failed to load sessions: ${message}` },
        4000,
      );

      if (reason === "initial") {
        this.sessionList.setSessions([], showCwd);
      }
      this.requestRender();
    }
  }

  private toggleSortMode(): void {
    // Cycle: threaded -> recent -> relevance -> threaded
    this.sortMode =
      this.sortMode === "threaded"
        ? "recent"
        : this.sortMode === "recent"
          ? "relevance"
          : "threaded";
    this.header.setSortMode(this.sortMode);
    this.sessionList.setSortMode(this.sortMode);
    this.requestRender();
  }

  private toggleNameFilter(): void {
    this.nameFilter = this.nameFilter === "all" ? "named" : "all";
    this.header.setNameFilter(this.nameFilter);
    this.sessionList.setNameFilter(this.nameFilter);
    this.requestRender();
  }

  private async refreshSessionsAfterMutation(): Promise<void> {
    await this.loadScope(this.scope, "refresh");
  }

  private toggleScope(): void {
    if (this.scope === "current") {
      this.scope = "all";
      this.header.setScope(this.scope);

      if (this.allSessions !== null) {
        this.header.setLoading(false);
        this.sessionList.setSessions(this.allSessions, true);
        this.requestRender();
        return;
      }

      if (this.allLoading) {
        // A load kicked off earlier is still in flight; show its progress
        // instead of current-folder rows under the "all" header
        this.header.setLoading(true);
        this.requestRender();
        return;
      }

      void this.loadScope("all", "toggle");
      return;
    }

    this.scope = "current";
    this.header.setScope(this.scope);
    this.header.setLoading(this.currentLoading);
    this.sessionList.setSessions(this.currentSessions ?? [], false);
    this.requestRender();
  }

  /** Release background work: transcript hydration reads and status timeouts. */
  dispose(): void {
    this.header.setStatusMessage(null);
    this.renameInput?.dispose();
    this.renameInput = undefined;
    this.sessionList.dispose();
  }

  getSessionList(): SessionList {
    return this.sessionList;
  }
}
