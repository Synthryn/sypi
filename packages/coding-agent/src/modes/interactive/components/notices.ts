import { type Component, truncateToWidth } from "@synthryn/sypi-tui";
import type { ReadonlyFooterDataProvider } from "../../../core/footer-data-provider.ts";
import { theme } from "../theme/theme.ts";

/**
 * Status keys the HUD statusline already paints (its subagents pill). Repeating
 * them here would rebuild the duplicate bottom row this component replaced.
 */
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
 * The core and extension notices row: native/search fallbacks, the prompt-cache
 * audit, and whatever extensions publish through `ctx.ui.setStatus`. None of it
 * has a HUD statusline equivalent. Renders no lines at all when there is nothing
 * to say, so the HUD stays the only permanent bottom chrome.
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
    return [theme.surfaceFor("footer", line, columns)];
  }
}
