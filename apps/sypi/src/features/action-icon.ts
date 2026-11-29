import { ICON_IDS, type IconId } from "../theme/tokens.ts";

/** The icon an action names (`action.icon`) when the icon pack has it, else `fallback`. */
export const actionIcon = (icon: string | undefined, fallback: IconId = "prompt"): IconId =>
  icon !== undefined && (ICON_IDS as readonly string[]).includes(icon)
    ? (icon as IconId)
    : fallback;
