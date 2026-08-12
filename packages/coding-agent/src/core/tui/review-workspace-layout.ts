import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";
import type { ReviewWorkspaceProjection, ReviewWorkspaceState } from "../review-workspace.ts";

export const COMPACT_COLUMNS = 54;
export const DETAIL_COLUMNS = 60;
export const BOX_GAP = 2;

export interface ReviewWorkspaceTheme {
  readonly accent: (text: string) => string;
  readonly muted: (text: string) => string;
  readonly selected: (text: string) => string;
  readonly added: (text: string) => string;
  readonly removed: (text: string) => string;
  readonly warning: (text: string) => string;
  /** Paint review data on the shared panel surface when the host provides it. */
  readonly surface?: (text: string, width: number) => string;
}

type Panel = (line: string, width: number) => string;

interface DetailBoxOptions {
  readonly width: number;
  readonly state: ReviewWorkspaceState;
  readonly projection: ReviewWorkspaceProjection;
  readonly overviewLoading: boolean;
  readonly overviewError: string | undefined;
  readonly theme: ReviewWorkspaceTheme;
  readonly panel: Panel;
}

export function boxContentWidth(width: number): number {
  return Math.max(1, width - 4);
}

export function renderBox(
  title: string,
  body: readonly string[],
  width: number,
  active: boolean,
  theme: ReviewWorkspaceTheme,
  panel: Panel,
): string[] {
  const boxWidth = Math.max(1, Math.floor(width));
  if (boxWidth < 5) return body.map((line) => truncateToWidth(line, boxWidth, "…"));
  const innerWidth = boxContentWidth(boxWidth);
  const shownTitle = truncateToWidth(
    `${active ? "> " : ""}${title}`,
    Math.max(1, innerWidth - 1),
    "…",
  );
  const border = active ? theme.selected : theme.muted;
  const topFill = Math.max(0, boxWidth - 5 - visibleWidth(shownTitle));
  const lines = [
    `${border("╭─ ")}${active ? theme.selected(shownTitle) : theme.accent(shownTitle)}${border(` ${"─".repeat(topFill)}╮`)}`,
  ];
  const content = body.length > 0 ? body : [""];
  for (const raw of content) {
    const shown = truncateToWidth(raw, innerWidth, "…");
    const padding = " ".repeat(Math.max(0, innerWidth - visibleWidth(shown)));
    lines.push(panel(`${border("│ ")}${shown}${padding}${border(" │")}`, boxWidth));
  }
  lines.push(border(`╰${"─".repeat(Math.max(0, boxWidth - 2))}╯`));
  return lines;
}

export function renderDetailBoxes(options: DetailBoxOptions): string[] {
  const { width, state, projection, overviewLoading, overviewError, theme, panel } = options;
  const statWidth =
    width >= DETAIL_COLUMNS ? Math.max(1, Math.floor((width - BOX_GAP) / 2)) : width;
  const ticketWidth = width >= DETAIL_COLUMNS ? Math.max(1, width - statWidth - BOX_GAP) : width;
  const stat = renderBox(
    width < COMPACT_COLUMNS ? "git stat" : "git shortstat",
    overviewLines(
      boxContentWidth(statWidth),
      projection,
      3,
      statWidth < COMPACT_COLUMNS,
      overviewLoading,
      overviewError,
      theme,
    ),
    statWidth,
    false,
    theme,
    panel,
  );
  const ticket = renderBox(
    "jira ticket",
    ticketLines(boxContentWidth(ticketWidth), state, projection, theme),
    ticketWidth,
    state.focus === "ticket",
    theme,
    panel,
  );
  const top =
    width >= DETAIL_COLUMNS
      ? sideBySide(stat, ticket, statWidth, ticketWidth)
      : [...stat, "", ...ticket];
  return [
    ...top,
    "",
    ...renderBox(
      "start review",
      startReviewLines(boxContentWidth(width), state, projection, theme),
      width,
      state.focus === "overview",
      theme,
      panel,
    ),
  ];
}

function sideBySide(
  left: readonly string[],
  right: readonly string[],
  leftWidth: number,
  rightWidth: number,
): string[] {
  const rows = Math.max(left.length, right.length);
  return Array.from({ length: rows }, (_, index) => {
    const leftLine = left[index] ?? " ".repeat(leftWidth);
    const rightLine = right[index] ?? " ".repeat(rightWidth);
    return `${leftLine}${" ".repeat(BOX_GAP)}${rightLine}`;
  });
}

function startReviewLines(
  width: number,
  state: ReviewWorkspaceState,
  projection: ReviewWorkspaceProjection,
  theme: ReviewWorkspaceTheme,
): string[] {
  const reviewLabel =
    projection.validation.kind === "ready"
      ? "start review"
      : `review unavailable · ${validationMessage(projection.validation.kind)}`;
  const reviewLine =
    state.focus === "overview"
      ? theme.selected(`> ${reviewLabel}`)
      : theme.muted(`  ${reviewLabel}`);
  const lines = wrapTextWithAnsi(reviewLine, width);
  const status =
    projection.validation.kind === "ready"
      ? "ready · enter to start"
      : `pending · ${validationMessage(projection.validation.kind)}`;
  lines.push(...wrapTextWithAnsi(theme.muted(status), width));
  return lines;
}

function ticketLines(
  width: number,
  state: ReviewWorkspaceState,
  projection: ReviewWorkspaceProjection,
  theme: ReviewWorkspaceTheme,
): string[] {
  const ticket = projection.ticket.available
    ? `ticket: ${state.ticket?.trim() || "optional"}`
    : projection.ticket.message;
  const ticketLine =
    state.focus === "ticket" ? theme.selected(`> ${ticket}`) : theme.muted(`  ${ticket}`);
  const lines = wrapTextWithAnsi(ticketLine, width);
  if (projection.ticket.available)
    lines.push(...wrapTextWithAnsi(theme.muted("optional · type Jira key"), width));
  return lines;
}

function overviewLines(
  width: number,
  projection: ReviewWorkspaceProjection,
  maxRows: number,
  compact: boolean,
  overviewLoading: boolean,
  overviewError: string | undefined,
  theme: ReviewWorkspaceTheme,
): string[] {
  const limit = Math.max(1, Math.floor(maxRows));
  if (overviewLoading) {
    return wrapTextWithAnsi(theme.muted("loading diff …"), width).slice(0, limit);
  }
  if (overviewError !== undefined) {
    return [
      ...wrapTextWithAnsi(theme.warning(overviewError), width),
      ...wrapTextWithAnsi(theme.muted("change a branch or retry selection to refresh"), width),
    ].slice(0, limit);
  }
  const fileLabel = `${projection.overview.filesChanged} file${
    projection.overview.filesChanged === 1 ? "" : "s"
  } changed`;
  const lines = compact
    ? [
        theme.accent(fileLabel),
        `${theme.added(`+${projection.overview.additions}`)} ${theme.removed(`-${projection.overview.deletions}`)}`,
      ]
    : wrapTextWithAnsi(
        `${fileLabel}, ${theme.added(`${projection.overview.additions} insertion${projection.overview.additions === 1 ? "" : "s"}(+)`)}, ${theme.removed(`${projection.overview.deletions} deletion${projection.overview.deletions === 1 ? "" : "s"}(-)`)}`,
        width,
      );
  if (lines.length >= limit) return lines.slice(0, limit);
  if (projection.overview.capped && lines.length < limit) {
    lines.push(...wrapTextWithAnsi(theme.warning("capped · review uses complete diff"), width));
  }
  return lines.slice(0, limit);
}

export function validationMessage(kind: string): string {
  if (kind === "missing-destination") return "choose a destination branch";
  if (kind === "missing-source") return "choose a source branch";
  if (kind === "invalid-ticket") return "ticket key needs PROJ-123 format";
  if (kind === "ticket-unavailable") return "ticket integration is unavailable";
  return "select valid branches";
}
