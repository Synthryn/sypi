/**
 * New-session surface rendered as the ONLY row of a wiped transcript after
 * `/new`. Renders the gem mark above a "sypi" wordmark and the
 * session-started confirmation — the same brand block the home surface uses,
 * sized for an inline chat row. Every line is centered in the surface width,
 * so the brand moment reads centered on the slate even at 20 columns (where
 * the mark is too wide to draw and the text block stands alone).
 */
import { type Component, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";

import { theme } from "../theme/theme.ts";
import { renderSessionHint, type SessionHint } from "./session-hints.ts";
import { SyPiLogoComponent } from "./sypi-logo.ts";

const MAX_LOGO_WIDTH = 28;
const PROMPT_STARTER = "Ask anything, edit files, run tools";

function center(value: string, width: number): string {
  const clipped = truncateToWidth(value, width, "");
  return `${" ".repeat(Math.max(0, Math.floor((width - visibleWidth(clipped)) / 2)))}${clipped}`;
}

/** Post-`/new` brand + confirmation block. The mark is empty on non-image
 *  terminals (the ASCII gem renders instead), so the text surface stands
 *  alone. One rotating session hint takes the trailing line. */
export class NewSessionComponent implements Component {
  private readonly logo = new SyPiLogoComponent({ useImage: false });
  private readonly hint: SessionHint;

  constructor(hint: SessionHint) {
    this.hint = hint;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    // The logo caps its own width; preserve each raster row's transparent left
    // cells while moving the fixed mark canvas into the full surface.
    const logoWidth = Math.min(columns, MAX_LOGO_WIDTH);
    const logoPad = " ".repeat(Math.max(0, Math.floor((columns - logoWidth) / 2)));
    const centeredLogo = this.logo.render(logoWidth).map((line) => logoPad + line);
    const wordmark = center(theme.bold(theme.fg("accent", "sypi")), columns);
    const confirmation = center(theme.fg("success", "✓ new session started"), columns);
    const hint = center(theme.fg("muted", PROMPT_STARTER), columns);
    const tip = center(renderSessionHint(this.hint), columns);
    const logoRowCount = centeredLogo.length;
    const body =
      logoRowCount > 0
        ? [...centeredLogo, "", wordmark, "", confirmation, hint, tip]
        : [wordmark, "", confirmation, hint, tip];
    return body;
  }
}
