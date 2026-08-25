/** Detail-pane rendering for the Settings extensions picker. */
import { keyValue, span } from "@synthryn/sypi-coding-agent/extension-api";
import { truncateToWidth } from "@synthryn/sypi-tui";
import {
  authorText,
  capabilityText,
  costNote,
  costText,
  descriptionLines,
  isPresentRow,
  licenseText,
  pickerActionLine,
  requirementsText,
  toolsText,
  trustLine,
  type Fg,
  type PickerRow,
  type TokenFact,
} from "./picker-support.ts";

export interface PickerDetailState {
  detailFocused: boolean;
  detailScrollTop: number;
}

export function renderPickerInfo(
  row: PickerRow,
  width: number,
  budget: number,
  fg: Fg,
  tokenFacts: ReadonlyMap<string, TokenFact>,
  state: PickerDetailState,
): string[] {
  const fact = tokenFacts.get(row.source);
  const author = authorText(row.entry);
  const license = licenseText(row.entry);
  const fields: Array<{ readonly label: string; readonly value: string }> = [
    { label: "status", value: isPresentRow(row) ? "installed" : "available" },
    { label: "core", value: row.entry.core === true ? "core - ships in product" : "optional" },
    { label: "source", value: row.source },
    ...(row.entry.category === undefined ? [] : [{ label: "category", value: row.entry.category }]),
    { label: "context cost", value: costText(fact, row.entry) },
    ...(row.entry.extensionApi === ""
      ? []
      : [{ label: "extension api", value: row.entry.extensionApi }]),
    { label: "tools", value: toolsText(fact) },
    { label: "capability", value: capabilityText(row.entry) },
    { label: "requirements", value: requirementsText(row.entry.requirements) },
    ...(author === undefined ? [] : [{ label: "author", value: author }]),
    ...(license === undefined ? [] : [{ label: "license", value: license }]),
    ...(row.entry.homepage === undefined ? [] : [{ label: "homepage", value: row.entry.homepage }]),
    ...(row.entry.docs === undefined ? [] : [{ label: "docs", value: row.entry.docs }]),
  ];
  const title = fg(
    "accent",
    truncateToWidth(
      `${row.entry.core === true ? "core " : ""}${row.entry.name} · ${
        isPresentRow(row) ? "installed" : "available"
      }`,
      width,
      "",
    ),
  );
  const detailLines: string[] = [fg("muted", "description")];
  const description = descriptionLines(row, width);
  const descriptionLimit = width < 60 ? 5 : 3;
  const visibleDescription = state.detailFocused
    ? description
    : description.slice(0, descriptionLimit);
  detailLines.push(...visibleDescription.map((line) => fg("text", line)));
  if (!state.detailFocused && description.length > descriptionLimit) {
    detailLines.push(fg("dim", "  …"));
  }
  detailLines.push("");
  detailLines.push(fg("muted", state.detailFocused ? "details · focused" : "details"));
  detailLines.push(
    ...keyValue(
      fields.map(({ label, value }) => ({
        label: span("dim", label),
        value: span("dim", value),
      })),
      fg,
      { gap: 2 },
    )(width),
  );
  detailLines.push(fg("dim", trustLine(row.entry)));
  detailLines.push(fg("dim", costNote(fact, row.entry)));
  const bodyBudget = Math.max(1, Math.max(3, budget) - 2);
  const maxScroll = Math.max(0, detailLines.length - bodyBudget);
  state.detailScrollTop = Math.max(0, Math.min(state.detailScrollTop, maxScroll));
  const start = state.detailScrollTop;
  const end = Math.min(detailLines.length, start + bodyBudget);
  const body = detailLines.slice(start, end);
  if (start > 0 && body.length > 0) body[0] = fg("dim", "↑ more details");
  if (end < detailLines.length && body.length > 0) {
    body[body.length - 1] = fg(
      "dim",
      state.detailFocused ? "↓ more details" : "↓ more details · tab to inspect",
    );
  }
  return [title, ...body, pickerActionLine(fg, row)];
}
