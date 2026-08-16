import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
const BOARD_LEGEND_SEGMENTS = [
  "↑↓/wheel focus",
  "enter/click show",
  "c create",
  "e edit",
  "m move",
  "a assign",
  "tab detail",
  "q/esc close",
];
export const BOARD_HINT = BOARD_LEGEND_SEGMENTS.join(" · ");
export const KANBAN_LEGEND_SEGMENTS = [
  "↑↓/wheel move",
  "←→/hover cols",
  "enter/click open",
  "/ search",
  "f filters",
  "r reset",
  "q/esc close",
];
export const TASK_KANBAN_HINT = KANBAN_LEGEND_SEGMENTS.join(" · ");
export const LIST_PANE_WIDTH = 34;
export const DETAIL_BODY_LINES = 8;
export const TASK_BOARD_SPLIT_MIN = 72;
const TASK_BOARD_DEFAULT_ROWS = 40;
export const KANBAN_MIN_COLUMN = 16;
export const KANBAN_COLUMN_GAP = 3;
export const KANBAN_CARD_ROWS = 4;
export const KANBAN_HEADER_ROWS = 2;
export const TASK_FILTER_ITEM_LIMIT = 8;
export const TASK_FILTER_MENU_MAX_ROWS = 5;
export const MODAL_VIEWPORT_FRACTION = 0.9;
export const TASK_UP_KEYS = new Set(["up", "\x1b[A", "\x1bOA"]);
export const TASK_DOWN_KEYS = new Set(["down", "\x1b[B", "\x1bOB"]);
export const TASK_LEFT_KEYS = new Set(["left", "\x1b[D", "\x1bOD"]);
export const TASK_RIGHT_KEYS = new Set(["right", "\x1b[C", "\x1bOC"]);
export function taskBoardViewportRows(rows = process.stdout.rows) {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) {
    return TASK_BOARD_DEFAULT_ROWS;
  }
  return Math.max(1, Math.floor(rows));
}
export function wrapBoardLegend(width, segments = BOARD_LEGEND_SEGMENTS) {
  const limit = Math.max(1, Math.floor(width));
  const lines = [];
  let current = "";
  for (const segment of segments) {
    const next = current === "" ? segment : `${current} · ${segment}`;
    if (current !== "" && visibleWidth(next) > limit) {
      lines.push(current);
      current = segment;
    } else {
      current = next;
    }
  }
  if (current !== "") lines.push(current);
  return lines.map((line) => truncateToWidth(line, limit, "…"));
}
export function taskBoardOptions(input) {
  return typeof input === "boolean" ? { framed: input } : input;
}
export function priorityLabel(priority) {
  if (priority === "high") return "!! high";
  if (priority === "medium") return "! medium";
  if (priority === "low") return "low";
  return "—";
}
export function truncateTaskText(text, width, ellipsis = "…") {
  const clipped = truncateToWidth(text, width, ellipsis);
  return text.includes("\x1b") ? clipped : clipped.replaceAll("\x1b[0m", "");
}
export function taskDetail(doc, blocking, fg) {
  const meta = doc.meta;
  const rows = [
    ["status", meta.status],
    ["priority", priorityLabel(meta.priority)],
    ["assignee", meta.assignee !== null ? `@${meta.assignee}` : "—"],
    ["tags", meta.tags.length > 0 ? meta.tags.join(", ") : "—"],
    ["depends", meta.depends_on.length > 0 ? meta.depends_on.join(", ") : "—"],
    ["updated", meta.updated_at],
  ];
  if (blocking.length > 0) rows.push(["blocked by", blocking.join(", ")]);
  return (width) => {
    const inner = Math.max(1, width);
    const out = [fg("dim", meta.id), fg("mdHeading", truncateToWidth(meta.title, inner, "…"))];
    out.push("");
    const labelWidth = Math.min(12, Math.max(...rows.map(([label]) => label.length)));
    for (const [label, value] of rows) {
      const line = `${fg("muted", label.padEnd(labelWidth))}  ${fg(value === "—" ? "dim" : "text", value)}`;
      out.push(truncateToWidth(line, inner, "…"));
    }
    const body = doc.body.trim();
    if (body !== "") {
      out.push("");
      out.push(fg("dim", "-".repeat(inner)));
      for (const raw of body.split("\n").slice(0, DETAIL_BODY_LINES)) {
        if (raw.trim() === "") out.push("");
        else out.push(fg("text", truncateToWidth(raw, inner, "…")));
      }
    }
    return out;
  };
}
