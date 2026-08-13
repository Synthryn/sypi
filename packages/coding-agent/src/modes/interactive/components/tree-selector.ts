import {
  type Component,
  Container,
  type Focusable,
  getKeybindings,
  Input,
  type Keybinding,
  Spacer,
  Text,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import type { SessionTreeNode } from "../../../core/session-manager.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { formatKeyText, keyHint } from "./keybinding-hints.ts";
import { TreeList } from "./tree-selector-list.ts";
import type { FilterMode } from "./tree-selector-render.ts";

export type { FilterMode } from "./tree-selector-render.ts";

/** Component that displays the current search query */
class SearchLine implements Component {
  private treeList: TreeList;

  constructor(treeList: TreeList) {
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

  private treeList: TreeList;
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

    this.treeList = new TreeList(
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

  getTreeList(): TreeList {
    return this.treeList;
  }
}
