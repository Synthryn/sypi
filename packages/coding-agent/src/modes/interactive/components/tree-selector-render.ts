import { sliceByColumn, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { SessionTreeNode } from "../../../core/session-manager.ts";
import { theme } from "../theme/theme.ts";
import { formatTreeToolCall } from "./tree-tool-call.ts";

/** Filter mode for tree display */
export type FilterMode = "default" | "no-tools" | "user-only" | "labeled-only" | "all";

/** Gutter info: position (displayIndent where connector was) and whether to show │ */
export interface GutterInfo {
  position: number; // displayIndent level where the connector was shown
  show: boolean; // true = show │, false = show spaces
}

/** Flattened tree node for navigation */
export interface FlatNode {
  node: SessionTreeNode;
  /** Indentation level (each level = 3 chars) */
  indent: number;
  /** Whether to show connector (├─ or └─) - true if parent has multiple children */
  showConnector: boolean;
  /** If showConnector, true = last sibling (└─), false = not last (├─) */
  isLast: boolean;
  /** Gutter info for each ancestor branch point */
  gutters: GutterInfo[];
  /** True if this node is a root under a virtual branching root (multiple roots) */
  isVirtualRootChild: boolean;
}

export interface ToolCallInfo {
  name: string;
  arguments: Record<string, unknown>;
}

interface HorizontalViewportRow {
  gutter: string;
  body: string;
  anchorCol: number;
  bodyWidth: number;
  isSelected: boolean;
}

export interface TreeListRenderState {
  filteredNodes: readonly FlatNode[];
  selectedIndex: number;
  maxVisibleLines: number;
  searchQuery: string;
  filterMode: FilterMode;
  showLabelTimestamps: boolean;
  activePathIds: ReadonlySet<string>;
  foldedNodes: ReadonlySet<string>;
  multipleRoots: boolean;
  toolCallMap: ReadonlyMap<string, ToolCallInfo>;
  extractContent: (content: unknown) => string;
  isFoldable: (entryId: string) => boolean;
}

const TREE_GUTTER_WIDTH = 2;
const MIN_VISIBLE_ANCHOR_CONTENT_WIDTH = 4;
const MAX_VISIBLE_ANCHOR_CONTENT_WIDTH = 20;
const MIN_ANCHOR_CONTEXT_WIDTH = 2;
const MAX_ANCHOR_CONTEXT_WIDTH = 12;

/** Collapse newlines and tabs to single spaces for one-line display. */
function normalizeTreeText(value: string): string {
  return value.replace(/[\n\t]/g, " ").trim();
}

/**
 * Render tree rows into a horizontally clipped viewport.
 *
 * The tree gutter is always kept visible. The row bodies are shifted left only
 * when the selected row's anchor (the start of its entry text after tree
 * indentation/markers) would otherwise be too far right to see useful content.
 */
function renderHorizontalViewport(rows: HorizontalViewportRow[], width: number): string[] {
  const viewportWidth = Math.max(0, width - TREE_GUTTER_WIDTH);
  const maxBodyWidth = rows.reduce((max, row) => Math.max(max, row.bodyWidth), 0);
  const maxHorizontalScroll = Math.max(0, maxBodyWidth - viewportWidth);
  const selectedRow = rows.find((row) => row.isSelected);

  // Only pan horizontally when needed to keep enough selected-row content visible after its anchor.
  let horizontalScroll = 0;
  if (selectedRow && maxHorizontalScroll > 0) {
    const minVisibleAnchorContentWidth = Math.min(
      MAX_VISIBLE_ANCHOR_CONTENT_WIDTH,
      Math.max(MIN_VISIBLE_ANCHOR_CONTENT_WIDTH, Math.floor(viewportWidth / 3)),
    );
    if (selectedRow.anchorCol > viewportWidth - minVisibleAnchorContentWidth) {
      const anchorContextWidth = Math.min(
        MAX_ANCHOR_CONTEXT_WIDTH,
        Math.max(MIN_ANCHOR_CONTEXT_WIDTH, Math.floor(viewportWidth / 4)),
      );
      horizontalScroll = Math.min(maxHorizontalScroll, selectedRow.anchorCol - anchorContextWidth);
    }
  }

  // Clip only the body; the fixed-width gutter remains visible as navigation context.
  return rows.map((row) => {
    const line =
      horizontalScroll > 0
        ? `${row.gutter}${sliceByColumn(row.body, horizontalScroll, viewportWidth, true)}\x1b[0m`
        : row.gutter + row.body;
    return truncateToWidth(line, width, "");
  });
}

function getStatusLabels(filterMode: FilterMode, showLabelTimestamps: boolean): string {
  let labels = "";
  switch (filterMode) {
    case "no-tools":
      labels += " [no-tools]";
      break;
    case "user-only":
      labels += " [user]";
      break;
    case "labeled-only":
      labels += " [labeled]";
      break;
    case "all":
      labels += " [all]";
      break;
  }
  if (showLabelTimestamps) {
    labels += " [+label time]";
  }
  return labels;
}

function getEntryDisplayText(
  node: SessionTreeNode,
  isSelected: boolean,
  toolCallMap: ReadonlyMap<string, ToolCallInfo>,
  extractContent: (content: unknown) => string,
): string {
  const entry = node.entry;
  let result: string;

  switch (entry.type) {
    case "message": {
      const msg = entry.message;
      const role = msg.role;
      if (role === "user") {
        const msgWithContent = msg as { content?: unknown };
        const content = normalizeTreeText(extractContent(msgWithContent.content));
        result = theme.fg("accent", "user: ") + content;
      } else if (role === "assistant") {
        const msgWithContent = msg as {
          content?: unknown;
          stopReason?: string;
          errorMessage?: string;
        };
        const textContent = normalizeTreeText(extractContent(msgWithContent.content));
        if (textContent) {
          result = theme.fg("success", "assistant: ") + textContent;
        } else if (msgWithContent.stopReason === "aborted") {
          result = theme.fg("success", "assistant: ") + theme.fg("muted", "(aborted)");
        } else if (msgWithContent.errorMessage) {
          const errMsg = normalizeTreeText(msgWithContent.errorMessage).slice(0, 80);
          result = theme.fg("success", "assistant: ") + theme.fg("error", errMsg);
        } else {
          result = theme.fg("success", "assistant: ") + theme.fg("muted", "(no content)");
        }
      } else if (role === "toolResult") {
        const toolMsg = msg as { toolCallId?: string; toolName?: string };
        const toolCall = toolMsg.toolCallId ? toolCallMap.get(toolMsg.toolCallId) : undefined;
        if (toolCall) {
          result = theme.fg("muted", formatTreeToolCall(toolCall.name, toolCall.arguments));
        } else {
          result = theme.fg("muted", `[${toolMsg.toolName ?? "tool"}]`);
        }
      } else if (role === "bashExecution") {
        const bashMsg = msg as { command?: string };
        result = theme.fg("dim", `[bash]: ${normalizeTreeText(bashMsg.command ?? "")}`);
      } else {
        result = theme.fg("dim", `[${role}]`);
      }
      break;
    }
    case "custom_message": {
      const content =
        typeof entry.content === "string"
          ? entry.content
          : entry.content
              .filter((c): c is { type: "text"; text: string } => c.type === "text")
              .map((c) => c.text)
              .join("");
      result =
        theme.fg("customMessageLabel", `[${entry.customType}]: `) + normalizeTreeText(content);
      break;
    }
    case "compaction": {
      const tokens = Math.round(entry.tokensBefore / 1000);
      result = theme.fg("borderAccent", `[compaction: ${tokens}k tokens]`);
      break;
    }
    case "branch_summary":
      result = theme.fg("warning", `[branch summary]: `) + normalizeTreeText(entry.summary);
      break;
    case "model_change":
      result = theme.fg("dim", `[model: ${entry.modelId}]`);
      break;
    case "thinking_level_change":
      result = theme.fg("dim", `[thinking: ${entry.thinkingLevel}]`);
      break;
    case "custom":
      result = theme.fg("dim", `[custom: ${entry.customType}]`);
      break;
    case "label":
      result = theme.fg("dim", `[label: ${entry.label ?? "(cleared)"}]`);
      break;
    case "session_info":
      result = entry.name
        ? [theme.fg("dim", "[title: "), theme.fg("dim", entry.name), theme.fg("dim", "]")].join("")
        : [
            theme.fg("dim", "[title: "),
            theme.italic(theme.fg("dim", "empty")),
            theme.fg("dim", "]"),
          ].join("");
      break;
    default:
      result = "";
  }

  return isSelected ? theme.bold(result) : result;
}

function formatLabelTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  const now = new Date();
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  const time = `${hours}:${minutes}`;

  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return time;
  }

  const month = date.getMonth() + 1;
  const day = date.getDate();
  if (date.getFullYear() === now.getFullYear()) {
    return `${month}/${day} ${time}`;
  }

  const year = date.getFullYear().toString().slice(-2);
  return `${year}/${month}/${day} ${time}`;
}

export function renderTreeList(state: TreeListRenderState, width: number): string[] {
  const lines: string[] = [];

  if (state.filteredNodes.length === 0) {
    const empty =
      state.searchQuery !== ""
        ? `no entries matching "${state.searchQuery}" — esc clears the search`
        : state.filterMode !== "default"
          ? `no entries for the ${state.filterMode} filter — reset the filter to see all`
          : "no entries";
    lines.push(truncateToWidth(theme.fg("muted", `  ${empty}`), width));
    lines.push(
      truncateToWidth(
        theme.fg("muted", `  (0/0)${getStatusLabels(state.filterMode, state.showLabelTimestamps)}`),
        width,
      ),
    );
    return lines;
  }

  const startIndex = Math.max(
    0,
    Math.min(
      state.selectedIndex - Math.floor(state.maxVisibleLines / 2),
      state.filteredNodes.length - state.maxVisibleLines,
    ),
  );
  const endIndex = Math.min(startIndex + state.maxVisibleLines, state.filteredNodes.length);

  const renderedRows: HorizontalViewportRow[] = [];
  for (let i = startIndex; i < endIndex; i++) {
    const flatNode = state.filteredNodes[i];
    if (flatNode === undefined) continue;
    const entry = flatNode.node.entry;
    const isSelected = i === state.selectedIndex;

    // If multiple roots, shift display (roots at 0, not 1)
    const displayIndent = state.multipleRoots ? Math.max(0, flatNode.indent - 1) : flatNode.indent;

    // Build the prefix, placing each gutter/connector at its displayIndent position
    const connector =
      flatNode.showConnector && !flatNode.isVirtualRootChild
        ? flatNode.isLast
          ? "└─ "
          : "├─ "
        : "";
    const connectorPosition = connector ? displayIndent - 1 : -1;

    // Build prefix char by char, placing gutters and connector at their positions
    const totalChars = displayIndent * 3;
    const prefixChars: string[] = [];
    const isFolded = state.foldedNodes.has(entry.id);
    for (let j = 0; j < totalChars; j++) {
      const level = Math.floor(j / 3);
      const posInLevel = j % 3;

      // Check if there's a gutter at this level
      const gutter = flatNode.gutters.find((g) => g.position === level);
      if (gutter) {
        if (posInLevel === 0) {
          prefixChars.push(gutter.show ? "│" : " ");
        } else {
          prefixChars.push(" ");
        }
      } else if (connector && level === connectorPosition) {
        // Connector at this level, with fold indicator
        if (posInLevel === 0) {
          prefixChars.push(flatNode.isLast ? "└" : "├");
        } else if (posInLevel === 1) {
          const foldable = state.isFoldable(entry.id);
          prefixChars.push(isFolded ? "⊞" : foldable ? "⊟" : "─");
        } else {
          prefixChars.push(" ");
        }
      } else {
        prefixChars.push(" ");
      }
    }
    const prefix = prefixChars.join("");

    // Fold marker for nodes without connectors (roots)
    const showsFoldInConnector = flatNode.showConnector && !flatNode.isVirtualRootChild;
    const foldMarker = isFolded && !showsFoldInConnector ? theme.fg("accent", "⊞ ") : "";

    // Active path marker - shown right before the entry text
    const isOnActivePath = state.activePathIds.has(entry.id);
    const pathMarker = isOnActivePath ? theme.fg("accent", "• ") : "";

    const label = flatNode.node.label ? theme.fg("warning", `[${flatNode.node.label}] `) : "";
    const labelTimestamp =
      state.showLabelTimestamps && flatNode.node.label && flatNode.node.labelTimestamp
        ? theme.fg("muted", `${formatLabelTimestamp(flatNode.node.labelTimestamp)} `)
        : "";
    const content = getEntryDisplayText(
      flatNode.node,
      isSelected,
      state.toolCallMap,
      state.extractContent,
    );
    const prefixPart = theme.fg("dim", prefix) + foldMarker + pathMarker;
    const anchorCol = visibleWidth(prefixPart);
    let gutter = isSelected ? theme.fg("accent", "› ") : "  ";
    let body = prefixPart + label + labelTimestamp + content;
    if (isSelected) {
      gutter = theme.bg("selectedBg", gutter);
      body = theme.bg("selectedBg", body);
    }
    renderedRows.push({ gutter, body, anchorCol, bodyWidth: visibleWidth(body), isSelected });
  }

  lines.push(...renderHorizontalViewport(renderedRows, width));
  lines.push(
    truncateToWidth(
      theme.fg(
        "muted",
        `  (${state.selectedIndex + 1}/${state.filteredNodes.length})${getStatusLabels(
          state.filterMode,
          state.showLabelTimestamps,
        )}`,
      ),
      width,
    ),
  );

  return lines;
}
