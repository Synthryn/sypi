import { type Component, truncateToWidth } from "@synthryn/sypi-tui";
import type { ReadonlyFooterDataProvider } from "../../../core/footer-data-provider.ts";
import { theme } from "../theme/theme.ts";

/** Status keys the HUD statusline already paints. */
const HUD_OWNED_STATUS_KEYS = new Set(["subagents"]);

function normalizeWidth(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

/** Keep a notice on one line: control characters would break the row. */
function sanitizeStatusText(text: string): string {
  return text
    .replace(/[\r\n\t]/gu, " ")
    .replace(/ +/gu, " ")
    .trim();
}

/**
 * Standalone projection of core and extension statuses for consumers that need
 * a one-line component. Interactive mode mounts it in the floating status rail.
 */
export class NoticesComponent implements Component {
  private readonly footerData: ReadonlyFooterDataProvider;

  constructor(footerData: ReadonlyFooterDataProvider) {
    this.footerData = footerData;
  }

  /** Nothing is cached: every render reads the statuses straight off the provider. */
  invalidate(): void {}

  render(width: number): string[] {
    const columns = normalizeWidth(width);
    const core = this.footerData.getCoreStatuses?.() ?? new Map<string, string>();
    const notices = [...core, ...this.footerData.getExtensionStatuses()]
      .filter(([key]) => !HUD_OWNED_STATUS_KEYS.has(key))
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([, text]) => sanitizeStatusText(text))
      .filter((text) => text !== "");
    if (notices.length === 0) return [];

    const line = truncateToWidth(notices.join(" "), columns, theme.fg("dim", "..."));
    return [theme.surfaceFor("panel", line, columns)];
  }
}
