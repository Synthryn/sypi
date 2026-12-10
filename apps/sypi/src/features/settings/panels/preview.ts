import type { Store } from "../../../state/create-store.ts";
import type { Density } from "../../../theme/tokens.ts";
import type { PanelContext } from "./types.ts";

export const THEME = "theme.id";
export const DENSITY = "layout.density";
export const ASCII = "appearance.ascii";
export const CONTRAST = "appearance.highContrast";

const WATCHED = [THEME, DENSITY, ASCII, CONTRAST];

/**
 * How long the cursor rests on a theme before the whole app is redrawn in it. Restyling every
 * surface takes far longer than moving the cursor, so a held arrow key moves at once and only the
 * theme it stops on is drawn.
 */
export const HOVER_SETTLE_MS = 120;

/**
 * Draws the appearance as the page would save it: the theme under the cursor (`hover`), else the
 * staged choices, over the live stores. When nothing is staged or hovered any more (Revert, close,
 * Save) the settings in effect are put back, so a preview never outlives its editor. A hover waits
 * `settle` ms for the cursor to rest; any page change (Enter, Save, close) applies at once.
 */
export function startPreview(
  ctx: PanelContext,
  hover: Store<string | undefined>,
  settle = HOVER_SETTLE_MS,
): () => void {
  let drawing = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const sync = (): void => {
    const state = ctx.page.state.get();
    const hovered = state.open ? hover.get() : undefined;
    const staged = WATCHED.some((id) => state.pending[id] !== undefined);
    const wanted = state.open && (staged || hovered !== undefined);
    if (!wanted && !drawing) return;
    drawing = wanted;
    const themeId = hovered ?? String(ctx.page.get(THEME));
    ctx.app.set((app) => (app.themeId === themeId ? app : { ...app, themeId }));
    const density: Density = ctx.page.get(DENSITY) === "compact" ? "compact" : "comfortable";
    const ascii = ctx.page.get(ASCII) === true;
    const highContrast = ctx.page.get(CONTRAST) === true;
    ctx.config.set((config) =>
      config.density === density &&
      config.appearance.ascii === ascii &&
      config.appearance.highContrast === highContrast
        ? config
        : { ...config, density, appearance: { ...config.appearance, ascii, highContrast } },
    );
  };
  const now = (): void => {
    clearTimeout(pending);
    pending = undefined;
    sync();
  };
  const later = (): void => {
    clearTimeout(pending);
    pending = setTimeout(now, settle);
  };
  const stops = [ctx.page.state.subscribe(now), hover.subscribe(later)];
  return () => {
    clearTimeout(pending);
    for (const stop of stops) stop();
  };
}
