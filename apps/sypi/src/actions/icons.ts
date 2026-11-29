import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { actionIconId } from "./action-icons.ts";

/** The glyph of an icon pack for an action's `icon`, for palettes, cheat sheets and menus. */
export const actionGlyph = (
  icons: Readonly<Record<IconId, string>>,
  icon: string | undefined,
): string => icons[actionIconId(icon)];

/**
 * A function from an action's `icon` (a `ResolvedAction.icon`) to the active pack's glyph; an
 * action with none, or an id nobody defined, gets the generic command glyph.
 */
export function useActionIcon(): (icon: string | undefined) => string {
  const { theme } = useEnvironment();
  return (icon) => actionGlyph(theme.icons, icon);
}
