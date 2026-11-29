import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { useReveal } from "./reveal.ts";

/** The open/closed marker; while the card moves it shows the middle marker, so it seems to turn. */
export function Chevron({
  open,
  closed,
  opened,
}: {
  readonly open: boolean;
  readonly closed: string;
  readonly opened: string;
}): ReactElement {
  const { config } = useEnvironment();
  const { limit } = useReveal(open, config.progress.cardMotion);
  const mid = config.progress.chevronMidGlyph;
  const glyph = limit !== undefined && mid !== "" ? mid : open ? opened : closed;
  return <span className="text-subtle">{glyph}</span>;
}

/** Content that opens and closes with a short height animation; it is not drawn while closed. */
export function Collapse({
  open,
  children,
}: {
  readonly open: boolean;
  readonly children: ReactNode;
}): ReactElement | null {
  const { config } = useEnvironment();
  const { mounted, limit } = useReveal(open, config.progress.cardMotion);
  if (!mounted) return null;
  return limit === undefined ? (
    <>{children}</>
  ) : (
    <div className="flex flex-col overflow-hidden" style={{ maxHeight: `${limit}rem` }}>
      {children}
    </div>
  );
}
