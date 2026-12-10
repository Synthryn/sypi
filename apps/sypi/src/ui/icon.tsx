import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";

/** A glyph of the active icon pack (`appearance.icons`): unicode, nerd-font, emoji or ascii alike. */
export function Icon({
  name,
  className = "",
}: {
  readonly name: IconId;
  readonly className?: string;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <span aria-hidden="true" className={`shrink-0 ${className}`}>
      {theme.icons[name]}
    </span>
  );
}

/**
 * The icon column of a row or menu item: two cells wide whatever the pack (an emoji takes two, a
 * nerd-font glyph one; only a longer glyph from the settings widens it), the glyph centred, so the
 * titles beside a column of icons line up. Empty when the row has no icon, keeping the column. `top` pins it to the first line of a two-line row.
 */
export function IconSlot({
  children,
  top = false,
}: {
  readonly children?: ReactNode;
  readonly top?: boolean;
}): ReactElement {
  return (
    <div
      className={`flex flex-row min-w-[2ch] shrink-0 justify-center text-subtle ${top ? "self-start" : ""}`}
    >
      {children}
    </div>
  );
}
