import type { ReactElement } from "react";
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
