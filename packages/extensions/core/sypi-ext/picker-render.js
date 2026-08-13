import { fillMeter, keyValue, span } from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings, truncateToWidth } from "@synthryn/sypi-tui";
import {
  installConfirmLines,
  installStatusLine,
  keyHint,
  legendSegments,
  removalDisclosure,
  rowAction,
} from "./picker-support.js";
import { renderPickerInfo } from "./picker-details.js";
import { wrapLegend } from "./picker-legend.js";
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
    fg("dim", "enter/esc close"),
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
  if (options.mode === "result") return [options.fg("dim", "enter/esc close")];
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
      move: `${up}${down}` === "↑↓" ? "↑↓" : `${up}/${down}`,
      confirm: keyHint(kb.getKeys("tui.select.confirm"), "enter"),
      cancel: keyHint(kb.getKeys("tui.select.cancel"), "esc"),
    },
  );
  return wrapLegend(segments, options.width).map((line) => options.fg("dim", line));
}
