import { fillMeter, keyValue, span } from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import {
  installConfirmLines,
  installStatusLine,
  isPresentRow,
  keyHint,
  presentGroup,
  removalDisclosure,
  rowAction,
} from "./picker-support.js";
import { renderPickerInfo } from "./picker-details.js";
import { legendSegments, wrapLegend } from "./picker-legend.js";
export function renderPickerPane(options) {
  if (options.mode === "result") {
    return renderInstallResult(options.fg, options.width, options.installResults);
  }
  const row = options.row;
  if (row === undefined) return [];
  switch (options.mode) {
    case "confirm":
      return options.confirmKind === "remove"
        ? renderRemoveConfirm(options.fg, row, options.width, options.confirmAction)
        : installConfirmLines(options.fg, row, options.width, options.confirmAction);
    case "bulk-confirm":
      return renderInstallAllConfirm(
        options.fg,
        options.width,
        options.installAllCount,
        options.confirmAction,
      );
    case "installing": {
      const position =
        options.installQueueLength > 1
          ? ` (${options.installIndex + 1}/${options.installQueueLength})`
          : "";
      const status = installStatusLine(
        options.installStage,
        options.elapsedMs,
        options.width,
        fillMeter,
      );
      return [
        options.fg(
          "accent",
          truncateToWidth(`installing ${row.entry.name}${position}`, options.width, ""),
        ),
        "",
        options.fg("text", truncateToWidth(status, options.width, "")),
        "",
        options.fg("dim", "install in progress - esc cannot cancel"),
      ];
    }
    case "browse": {
      const lines = renderPickerInfo(
        row,
        options.width,
        options.budget,
        options.fg,
        options.tokenFacts,
        options.detailState,
      );
      return lines;
    }
  }
}
function renderInstallAllConfirm(fg, width, count, confirmAction) {
  return [
    fg("accent", truncateToWidth("install all (debug)", width, "")),
    "",
    fg("text", truncateToWidth(`install ${count} local checkout extensions?`, width, "")),
    "",
    fg("dim", "uses the current checkout so uncommitted changes are tested"),
    fg("dim", "the session reloads after the queue finishes"),
    "",
    confirmLine(fg, "install all", confirmAction, 0),
    confirmLine(fg, "cancel", confirmAction, 1),
  ];
}
function renderRemoveConfirm(fg, row, width, confirmAction) {
  return [
    fg("accent", truncateToWidth(`remove ${row.entry.name}`, width, "")),
    "",
    ...keyValue(
      [{ label: span("dim", "removes"), value: span("dim", removalDisclosure(row.source)) }],
      fg,
      { gap: 2 },
    )(width),
    "",
    confirmLine(fg, "remove now", confirmAction, 0),
    confirmLine(fg, "cancel", confirmAction, 1),
  ];
}
function renderInstallResult(fg, width, results) {
  const successCount = results.filter((result) => result.ok).length;
  const total = results.length;
  const heading =
    successCount === total
      ? `installed ${total} selected`
      : `${successCount}/${total} selected installed`;
  const messageWidth = Math.max(1, width - 8);
  return [
    fg("accent", truncateToWidth(`install results · ${heading}`, width, "")),
    "",
    ...results.map((result) =>
      fg(
        result.ok ? "success" : "error",
        `${result.ok ? "[ok]" : "[failed]"} ${truncateToWidth(result.message, messageWidth, "…")}`,
      ),
    ),
    "",
    fg("dim", "enter/click/esc close"),
  ];
}
export function buildInstallResult(results) {
  if (results.length === 0) return undefined;
  if (results.length === 1) {
    const result = results[0];
    if (result === undefined) return undefined;
    return { source: result.source, message: result.message, ok: result.ok };
  }
  const succeeded = results.filter((result) => result.ok);
  const failed = results.filter((result) => !result.ok);
  const source = results.map((result) => result.source).join(", ");
  const message =
    failed.length === 0
      ? `ext installed ${succeeded.length} selected extensions`
      : succeeded.length === 0
        ? `ext install failed for ${failed.length} selected extensions: ${failed
            .map((result) => result.name)
            .join(", ")}`
        : `ext installed ${succeeded.length} selected extensions; ${failed.length} failed: ${failed
            .map((result) => result.name)
            .join(", ")}`;
  return { source, message, ok: failed.length === 0, results };
}
function confirmLine(fg, label, selected, action) {
  return selected === action ? fg("accent", `› ${label}`) : fg("dim", `  ${label}`);
}
export function renderPickerFooter(options) {
  const kb = getKeybindings();
  if (options.mode === "result") return [options.fg("dim", "enter/click/esc close")];
  const up = keyHint(kb.getKeys("tui.select.up"), "↑");
  const down = keyHint(kb.getKeys("tui.select.down"), "↓");
  const segments = legendSegments(
    {
      mode: options.mode,
      searching: options.searchQuery !== "",
      detailFocused: options.detailFocused,
      action: options.row === undefined ? "none" : rowAction(options.row),
      selectedCount: options.selectedCount,
      debugInstallAll: options.debugInstallAll,
    },
    {
      move: `${up}${down}` === "↑↓" ? "↑↓/wheel" : `${up}/${down}/wheel`,
      confirm: `${keyHint(kb.getKeys("tui.select.confirm"), "enter")}/click`,
      cancel: keyHint(kb.getKeys("tui.select.cancel"), "esc"),
    },
  );
  return wrapLegend(segments, options.width).map((line) => options.fg("dim", line));
}
/** Render the grouped list and keep row hit regions aligned with its lines. */
export function renderPickerList(options) {
  const { items, selected, selectedNames, searchQuery, width, budget, fg } = options;
  const count = items.length;
  if (count === 0) {
    const query = searchQuery.trim();
    return [
      fg(
        "muted",
        truncateToWidth(
          query === "" ? "no installable extensions" : `no extensions match ${query}`,
          width,
          "…",
        ),
      ),
      fg("muted", query === "" ? "esc back" : "esc clears"),
    ];
  }
  const estimateLines = (start, itemCount) => {
    let lines = 0;
    for (let index = start; index < start + itemCount; index += 1) {
      const row = items[index];
      if (row === undefined) continue;
      const previous = index > start ? items[index - 1] : undefined;
      if (
        index === start ||
        previous === undefined ||
        presentGroup(previous) !== presentGroup(row)
      ) {
        lines += 1;
      }
      lines += 1;
    }
    return lines;
  };
  let maxItems = Math.max(1, budget - 1);
  let start = 0;
  for (;;) {
    start = Math.max(0, Math.min(selected - Math.floor(maxItems / 2), count - maxItems));
    const clipped = start > 0 || start + maxItems < count;
    if (estimateLines(start, maxItems) + (clipped ? 1 : 0) <= budget || maxItems === 1) break;
    maxItems -= 1;
  }
  const nameLine = (row, index) => {
    const state = `[${isPresentRow(row) ? "installed" : "available"}]`;
    const prefix = index === selected ? "→ " : "  ";
    const marker = selectedNames.has(row.entry.name) ? " *" : "";
    const nameWidth = Math.max(1, width - visibleWidth(prefix) - visibleWidth(state) - 1);
    const name = truncateToWidth(row.entry.name, Math.max(1, nameWidth - marker.length), "…");
    const gap = " ".repeat(
      Math.max(
        1,
        width - visibleWidth(prefix) - visibleWidth(name) - marker.length - visibleWidth(state),
      ),
    );
    const title = index === selected ? fg("accent", name) : fg("text", name);
    return `${fg(index === selected ? "accent" : "dim", prefix)}${title}${fg(selectedNames.has(row.entry.name) ? "success" : "dim", marker)}${gap}${fg(isPresentRow(row) ? "success" : "muted", state)}`;
  };
  const lines = [];
  let remaining = budget;
  for (let index = start; index < start + maxItems && remaining > 0; index += 1) {
    const row = items[index];
    if (row === undefined) continue;
    const previous = index > start ? items[index - 1] : undefined;
    if (index === start || previous === undefined || presentGroup(previous) !== presentGroup(row)) {
      lines.push(fg("muted", `  ${presentGroup(row)}`));
      remaining -= 1;
    }
    lines.push(nameLine(row, index));
    remaining -= 1;
    options.publishRowRegion(lines.length - 1, index, 1, width);
  }
  if (start > 0 || start + maxItems < count) {
    if (remaining > 0) lines.push(fg("muted", `  (${selected + 1}/${count})`));
  }
  return lines;
}
