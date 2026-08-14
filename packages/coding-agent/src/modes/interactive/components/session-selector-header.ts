import {
  truncateToWidth,
  visibleWidth,
  type Component,
  type RenderContext,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";
import type { NameFilter, SortMode } from "./session-selector-search.ts";

export type SessionScope = "current" | "all";

export interface SessionHeaderActions {
  readonly onToggleScope: () => void;
  readonly onToggleSort: () => void;
  readonly onToggleNameFilter: () => void;
}

export class SessionSelectorHeader implements Component {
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
      hintLine1 = truncateToWidth(hint1, width, "…");
      hintLine2 = truncateToWidth(hint2Parts.join(sep), width, "…");
    }

    return [`${left}${" ".repeat(spacing)}${rightText}`, hintLine1, hintLine2];
  }
}
