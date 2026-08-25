import {
  type Component,
  getKeybindings,
  type Keybinding,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { formatKeyText } from "./keybinding-hints.ts";

export interface TreeSearchSource {
  getSearchQuery(): string;
}

export class SearchLine implements Component {
  private readonly treeList: TreeSearchSource;
  private readonly prompt: string;

  constructor(treeList: TreeSearchSource, prompt = "type to search:") {
    this.treeList = treeList;
    this.prompt = prompt;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const query = this.treeList.getSearchQuery();
    if (query) {
      return [
        truncateToWidth(`  ${theme.fg("muted", this.prompt)} ${theme.fg("accent", query)}`, width),
      ];
    }
    return [truncateToWidth(`  ${theme.fg("muted", this.prompt)}`, width)];
  }

  handleInput(_keyData: string): void {}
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

export class TreeHelp implements Component {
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
