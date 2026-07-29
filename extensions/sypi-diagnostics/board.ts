/**
 * sypi-diagnostics/board — the `/diagnostics` board: what is shared, where it
 * goes, and how to change the answer. Standing state, so it opens as a
 * centered board rather than a dump of lines.
 *
 * The endpoint is shown by host only. The write-only key it carries is never
 * rendered anywhere, on the assumption that anything rendered is shared.
 */
import type { Component, SelectItem, SelectListTheme } from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { clampLines } from "../../core/width.ts";
import type { Consent } from "./config.ts";
import { BUCKET_CAPACITY } from "./limiter.ts";

/** Days a report lives at the endpoint before deletion; stated wherever consent is. */
export const RETENTION_DAYS = 90;

export const BOARD_TITLE = "diagnostics";
export const BOARD_LEGEND = "y share · n stop sharing · q/esc close";

const BOARD_MAX_VISIBLE = 10;

export type DiagnosticsBoardAction = { kind: "grant" } | { kind: "deny" };

export interface BoardView {
  readonly consent: Consent | undefined;
  readonly host: string;
  readonly pending: number;
  readonly tokens: number;
  readonly cooloffUntil: number;
  readonly now: number;
}

function sharingRow(consent: Consent | undefined): string {
  if (consent === "granted") return "on";
  if (consent === "denied") return "off";
  return "not answered yet";
}

function budgetRow(view: BoardView): string {
  if (view.now < view.cooloffUntil) {
    const minutes = Math.ceil((view.cooloffUntil - view.now) / 60_000);
    return `paused ${minutes}m after a failed send`;
  }
  return `${Math.floor(view.tokens)} of ${BUCKET_CAPACITY} reports available`;
}

export function buildDiagnosticsRows(view: BoardView): SelectItem[] {
  return [
    { value: "sharing", label: "sharing", description: sharingRow(view.consent) },
    { value: "endpoint", label: "endpoint", description: view.host },
    {
      value: "sends",
      label: "sends",
      description: "crashes, command and tool counts, platform, a random id",
    },
    {
      value: "never",
      label: "never sends",
      description: "code, paths, prompts, credentials, repository or file names",
    },
    {
      value: "linkable",
      label: "linkable",
      description: "reports from this install group together under its random id",
    },
    {
      value: "pending",
      label: "pending",
      description:
        view.pending === 0 ? "nothing collected this session" : `${view.pending} counters waiting`,
    },
    { value: "budget", label: "budget", description: budgetRow(view) },
    {
      value: "retention",
      label: "retention",
      description: `nothing kept on this machine; ${RETENTION_DAYS} days at the endpoint`,
    },
  ];
}

/**
 * The board component: a read-only list whose two action keys resolve the
 * mount. `framed` boards draw their own legend, so the inline hint is kept
 * only for the anchored fallback.
 */
export function createDiagnosticsBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (action: DiagnosticsBoardAction | undefined) => void,
  framed = true,
): Component {
  const list = new SelectList(items, BOARD_MAX_VISIBLE, listTheme);
  list.onSelect = (): void => done(undefined);
  list.onCancel = (): void => done(undefined);
  return {
    render(width: number): string[] {
      const lines = framed ? [...list.render(width)] : [...list.render(width), BOARD_LEGEND];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (data === "y") {
        done({ kind: "grant" });
        return;
      }
      if (data === "n") {
        done({ kind: "deny" });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
