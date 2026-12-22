import type { IconId } from "../theme/tokens.ts";
import { actionIconId } from "./action-icons.ts";

export const actionGlyph = (
  icons: Readonly<Record<IconId, string>>,
  icon: string | undefined,
): string => icons[actionIconId(icon)];
