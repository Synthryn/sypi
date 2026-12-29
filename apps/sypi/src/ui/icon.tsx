import type { ReactElement, ReactNode } from "react";
import { Canvas, type CanvasShape } from "@synthryn/sytui";
import { useGraphics } from "../shell/graphics.tsx";
import { useEnvironment } from "../theme/context.tsx";
import type { ColorRole, IconId } from "../theme/tokens.ts";
import { ICON_STROKE, iconCommands } from "./icon-paths.ts";

/** An icon is a square: one cell row tall, two columns wide (8 canvas pixels per column, 16 per row). */
const ICON_COLUMNS = 2;

/** The colour role of a `text-*` class (`text-on-accent` is `onAccent`, `text-primary` is `accent`); `ink` without one. */
function roleOf(className: string): ColorRole {
  const token = /(?:^|\s)text-([a-z-]+)(?=\s|$)/u.exec(className)?.[1] ?? "ink";
  if (token === "primary") return "accent";
  return token.replace(/-(\w)/gu, (_, letter: string) => letter.toUpperCase()) as ColorRole;
}

/**
 * A glyph of the active icon pack (`appearance.icons`): unicode, nerd-font, emoji or ascii alike. On a
 * graphics terminal icons with a line drawing are pixels instead, stroked in the colour of the
 * `text-*` class; strict ASCII keeps the pack's glyph.
 */
export function Icon({
  name,
  className = "",
}: {
  readonly name: IconId;
  readonly className?: string;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const graphics = useGraphics();
  const commands = graphics && !config.appearance.ascii ? iconCommands(name) : undefined;
  const glyph = (
    <span aria-hidden="true" className={`shrink-0 ${className}`}>
      {theme.icons[name]}
    </span>
  );
  if (commands === undefined) return glyph;
  const shape: CanvasShape = {
    path: commands,
    stroke: theme.colors[roleOf(className)],
    strokeWidth: ICON_STROKE,
    cap: "round",
    join: "round",
  };
  return (
    <Canvas alt={name} width={ICON_COLUMNS} height={1} shapes={[shape]} cellFallback={glyph} />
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
