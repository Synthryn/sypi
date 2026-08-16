import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";

import { indentFor, singleLine, type FormStatus, type FormTheme } from "./form-support.ts";

export function renderFormWrapped(
  value: string,
  width: number,
  style: (text: string) => string,
): string[] {
  const indent = indentFor(width);
  const contentWidth = Math.max(1, width - visibleWidth(indent));
  return wrapTextWithAnsi(singleLine(value), contentWidth).map((line) =>
    truncateToWidth(indent + style(line), width, "…"),
  );
}

export function renderFormFooter(
  width: number,
  status: FormStatus,
  dirty: boolean,
  theme: FormTheme,
): string {
  if (status === "submitted") return theme.legend("submitted");
  const enabled = status === "active";
  const action = theme.action("[submit]", enabled);
  if (status === "submitting") {
    return truncateToWidth(`${action}  submitting · esc cancel`, width, "…");
  }
  const state = dirty ? "modified · " : "";
  const legend =
    width >= 52
      ? `${state}click fields · tab/shift+tab fields · enter next/submit · esc cancel`
      : width >= 24
        ? `${state}click fields · tab · enter · esc`
        : `${state}click · tab · enter · esc`;
  return truncateToWidth(`${action}  ${theme.legend(legend)}`, width, "…");
}
