import { useState, type ReactElement, type ReactNode } from "react";
import type { DirectLayoutEvent } from "sytui";
import type { JSX } from "sytui/jsx-runtime";
import { useGraphics } from "../shell/graphics.tsx";
import { useEnvironment } from "../theme/context.tsx";

/**
 * Whether boxes are drawn on cells (Rex, tmux, a terminal without Kitty graphics). SyTUI rounds only
 * a one-cell border there: a filled box keeps square corners, so the kit draws the corners itself.
 * ASCII mode has no corner glyph: its boxes stay square.
 */
export function useCellCorners(): boolean {
  const { config } = useEnvironment();
  return !useGraphics() && !config.appearance.ascii;
}

/**
 * The round ends of a one-row fill on cells: powerline caps (U+E0B6 / U+E0B4) when the nerd-font icon
 * pack says the font has them, else half blocks (U+2590 / U+258C) that meet the fill with no gap; a
 * font's half discs (U+25D6, U+25D7) are smaller than the cell and leave a seam.
 */
function useCaps(): readonly [string, string] {
  const { config } = useEnvironment();
  return config.appearance.icons === "nerd-font" ? ["\ue0b6", "\ue0b4"] : ["\u2590", "\u258c"];
}

/**
 * The ink of a colour class list (`bg-accent/80 text-on-accent` → `text-accent/80`): an edge drawn in
 * the surface's own tone. Only the `from` colour counts; a tone's own ink is the content's.
 */
const recolour = (classes: string, from: "bg-" | "border-"): string =>
  classes
    .split(/\s+/u)
    .filter((token) => token.startsWith(from))
    .map((token) => `text-${token.slice(from.length)}`)
    .join(" ");
const ink = (fill: string): string => recolour(fill, "bg-");

/**
 * One cell less of each side padding a control takes: the cell a cap or a corner takes instead, so
 * the box keeps its size. Literals, so the stylesheet build collects them.
 */
export const LESS_ONE_CELL: Readonly<Record<string, string>> = {
  // A literal step is half a cell: `px-2` is one cell.
  "px-1": "px-0",
  "px-2": "px-0",
  "px-3": "px-1",
  "px-4": "px-2",
  "px-chip-x": "px-[max(0ch,calc(var(--spacing-chip-x)_-_1ch))]",
  "px-button-x": "px-[max(0ch,calc(var(--spacing-button-x)_-_1ch))]",
  "px-button-compact-x": "px-[max(0ch,calc(var(--spacing-button-compact-x)_-_1ch))]",
  "px-col-1": "px-[max(0ch,calc(var(--spacing-col-1)_-_1ch))]",
  "px-col-2": "px-[max(0ch,calc(var(--spacing-col-2)_-_1ch))]",
  "px-col-3": "px-[max(0ch,calc(var(--spacing-col-3)_-_1ch))]",
  "px-col-4": "px-[max(0ch,calc(var(--spacing-col-4)_-_1ch))]",
};

/** The interaction states a fill can change with, as SyTUI's render props pass them. */
export interface FillState {
  readonly isHovered?: boolean;
  readonly isPressed?: boolean;
  readonly isDisabled?: boolean;
  readonly isPending?: boolean;
  readonly isSelected?: boolean;
  readonly isFocusVisible?: boolean;
}

/** The fill a state names in a class list: `data-[hovered]:bg-x` → `bg-x`. */
function stateFill(tokens: readonly string[], state: string): string | undefined {
  const prefix = state === "" ? "" : `data-[${state}]:`;
  for (const token of tokens)
    if (token.startsWith(`${prefix}bg-`)) return token.slice(prefix.length);
  return undefined;
}

/** The fill of a class list in a state, the base fill when the state names none (empty for a quiet surface at rest). */
export function fillOf(tokens: readonly string[], state: FillState): string {
  const base = stateFill(tokens, "") ?? "";
  if (state.isDisabled === true) return stateFill(tokens, "disabled") ?? base;
  if (state.isPending === true) return stateFill(tokens, "pending") ?? base;
  if (state.isPressed === true)
    return stateFill(tokens, "pressed") ?? stateFill(tokens, "hovered") ?? base;
  if (state.isSelected === true) return stateFill(tokens, "selected") ?? base;
  if (state.isFocusVisible === true) return stateFill(tokens, "focus-visible") ?? base;
  if (state.isHovered === true) return stateFill(tokens, "hovered") ?? base;
  return base;
}

/** A fill, a radius or a side padding: on cells the fill box inside a control draws these. */
const FILL_TOKEN = /^(?:data-\[[a-z-]+\]:)?bg-|^rounded-[a-z-]+$/u;

/**
 * A pressable row or control whose fill changes with its state (`data-[hovered]:bg-x`): on cells its
 * own box keeps the layout and a capped fill box inside draws the state's fill with round ends.
 * `classes` is the whole class list; `pad` its side padding, which the caps take a cell of.
 */
export function useCappedRow(
  classes: string,
  pad: string,
): {
  readonly className: (state: FillState) => string;
  readonly children: (state: FillState, content: ReactNode, layout?: string) => ReactNode;
} {
  const cells = useCellCorners();
  const tokens = classes.split(/\s+/u);
  if (!cells) return { className: () => classes, children: (_, content) => content };
  const own = tokens.filter((token) => token !== pad && !FILL_TOKEN.test(token)).join(" ");
  return {
    className: () => own,
    children: (state, content, layout = "flex flex-row items-center min-w-0 flex-1") => (
      <Capped
        fill={fillOf(tokens, state)}
        radius=""
        pad={pad}
        capPad={LESS_ONE_CELL[pad] ?? pad}
        frame="flex-1"
        className={layout}
      >
        {content}
      </Capped>
    ),
  };
}

/** Utilities that size or place a box in its parent rather than lay out its content. */
const SIZING =
  /^(?:flex-(?:1|auto|none|initial)|grow|shrink|basis-|self-|(?:min-|max-)?[wh]-|m[trblxy]?-)/u;

/** The sides of a card a piece of it draws: a long card split into rows (a virtual list) draws its ends apart. */
export type Edges = "all" | "top" | "middle" | "bottom";

const EDGE_BORDER: Readonly<Record<Edges, string>> = {
  all: "border",
  top: "border-t border-x",
  middle: "border-x",
  bottom: "border-b border-x",
};

/**
 * A filled box with rounded corners on both routes. With graphics the fill takes `radius`. On cells
 * half blocks in the fill's colour draw its edges (▄ ▐ ▌ ▀) and its corner cells stay blank, which
 * reads as rounding; the edge takes the place of one cell of padding (`pad` with graphics, `cellPad`
 * inside the edge) so the layout stays the same.
 * `frame` sizes and places the whole box; `className` lays out its content.
 */
export function Rounded({
  fill,
  radius,
  frame = "",
  className = "",
  pad,
  cellPad,
  outline,
  edges = "all",
  children,
  ...box
}: Omit<JSX.IntrinsicElements["div"], "className" | "children"> & {
  readonly fill: string;
  readonly radius: string;
  /** A border colour the box draws on both routes (`border-accent`): on cells it colours the edges. */
  readonly outline?: string;
  readonly frame?: string;
  readonly className?: string;
  /** The padding with graphics. */
  readonly pad: string;
  /** The padding inside the cell route's border: one cell less on each bordered side. */
  readonly cellPad: string;
  /** The sides this piece of a split card draws; a middle piece has no radius but keeps its side borders. */
  readonly edges?: Edges;
  readonly children: ReactNode;
}): ReactElement {
  const cells = useCellCorners();
  // The edges draw as many half blocks as the box is wide and tall, known once it is placed.
  const [size, setSize] = useState({ width: 0, height: 0 });
  // A square box (a full-screen sheet) has no corners to draw; a box with no fill (a quiet control at rest) has none to show.
  const edged = cells && !(radius === "" && edges === "all") && fill !== "";
  // Sizing in `className` (`flex-1 min-h-0`, `w-[40ch]`) places the whole box, not its content.
  const tokens = className.split(/\s+/u);
  const sizing = tokens.filter((token) => SIZING.test(token)).join(" ");
  const layout = tokens.filter((token) => !SIZING.test(token)).join(" ");
  const top = edged && (edges === "all" || edges === "top");
  const bottom = edged && (edges === "all" || edges === "bottom");
  // The edges draw in the outline's colour when there is one (a chosen card), else the fill's.
  const edge = outline === undefined ? ink(fill) : recolour(outline, "border-");
  const border = outline === undefined ? "" : `${EDGE_BORDER[edges]} ${outline}`;
  const across = Math.max(0, size.width - 2);
  const down = Math.max(0, size.height - (top ? 1 : 0) - (bottom ? 1 : 0));
  const place = (event: DirectLayoutEvent): void => {
    box.onLayoutChange?.(event);
    const { width, height } = event.rect;
    setSize((was) => (was.width === width && was.height === height ? was : { width, height }));
  };
  // Both routes keep one element tree, so a hover or selection that adds or drops the fill (and the
  // edges with it) never remounts the content and loses its focus or state.
  return (
    <div
      {...box}
      {...(edged ? { onLayoutChange: place } : {})}
      className={`flex flex-col ${edged ? "" : `${fill} ${radius} ${border} ${pad}`} ${frame} ${sizing}`}
    >
      {top ? <EdgeRow ink={edge} glyph="▄" run={across} /> : null}
      <div className="flex flex-row flex-auto min-h-0">
        {edged ? <EdgeSide ink={edge} glyph="▐" run={down} /> : null}
        <div className={`flex-auto min-h-0 min-w-0 ${edged ? `${fill} ${cellPad}` : ""} ${layout}`}>
          {children}
        </div>
        {edged ? <EdgeSide ink={edge} glyph="▌" run={down} /> : null}
      </div>
      {bottom ? <EdgeRow ink={edge} glyph="▀" run={across} /> : null}
    </div>
  );
}

/** A top or bottom edge: a half block along the side, blank corner cells that read as the rounding. */
function EdgeRow({
  ink: tone,
  glyph,
  run,
}: {
  readonly ink: string;
  readonly glyph: string;
  readonly run: number;
}): ReactElement {
  return (
    <div className={`flex flex-row h-1 shrink-0 ${tone}`}>
      <span className="shrink-0"> </span>
      <div className="relative flex-1 min-w-0 h-1 overflow-hidden">
        <div className="absolute inset-0">{glyph.repeat(run)}</div>
      </div>
      <span className="shrink-0"> </span>
    </div>
  );
}

/** A left or right edge: a half block on every row, as tall as the content. */
function EdgeSide({
  ink: tone,
  glyph,
  run,
}: {
  readonly ink: string;
  readonly glyph: string;
  readonly run: number;
}): ReactElement {
  return (
    <div className={`relative w-[1ch] shrink-0 self-stretch overflow-hidden ${tone}`}>
      <div className="absolute inset-0">{glyph.repeat(run)}</div>
    </div>
  );
}

/** The fill of a quiet row or control while it is held down: the kit's pressed shade of a quiet button. */
export const PRESSED_FILL = "bg-raised";

/**
 * The held-down fill on a raised card or a selected row, whose own fill is `bg-raised`: the press sinks it
 * to the page's layer, a step off the card on every theme (the selection tint is not, on the muted ones).
 */
export const PRESSED_ON_CARD_FILL = "bg-surface";

/** Pointer handlers that report whether the box is held down, keeping any the caller passed. The box captures the pointer until release, so an up or a cancel always ends the press. */
function usePressed(box: JSX.IntrinsicElements["div"]): {
  readonly pressed: boolean;
  readonly handlers: Partial<JSX.IntrinsicElements["div"]>;
} {
  const [pressed, setPressed] = useState(false);
  if (box.onClick === undefined) return { pressed: false, handlers: {} };
  const { onPointerDown, onPointerUp, onPointerCancel } = box;
  return {
    pressed,
    handlers: {
      onPointerDown: (event) => {
        setPressed(true);
        onPointerDown?.(event);
      },
      onPointerUp: (event) => {
        setPressed(false);
        onPointerUp?.(event);
      },
      onPointerCancel: (event) => {
        setPressed(false);
        onPointerCancel?.(event);
      },
    },
  };
}

/**
 * A one-row fill with round ends on the cell route: a cap in the fill's colour each side, in place of a
 * cell of side padding (`pad` with graphics, `capPad` beside caps). An empty `fill` (a quiet control
 * at rest) keeps the caps' cells blank, so hovering does not move the row. A row with a click takes
 * the pressed fill while it is held, caps included: every click answers.
 */
export function Capped({
  fill: rest,
  radius,
  pad,
  capPad,
  frame = "",
  className = "",
  square = false,
  children,
  ...box
}: Omit<JSX.IntrinsicElements["div"], "className" | "children"> & {
  readonly fill: string;
  readonly radius: string;
  readonly pad: string;
  readonly capPad: string;
  /** Square ends: a row flush with the window's edge has no padding the caps could take. */
  readonly square?: boolean;
  /** Sizes and places the whole row; the rest of the props (a click, a test id) go on its outer box. */
  readonly frame?: string;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  const cells = useCellCorners();
  const [left, right] = useCaps();
  const { pressed, handlers } = usePressed(box);
  const fill = pressed ? PRESSED_FILL : rest;
  if (!cells || square)
    return (
      <div {...box} {...handlers} className={`${fill} ${radius} ${pad} ${frame} ${className}`}>
        {children}
      </div>
    );
  const blank = fill === "";
  // A row of more than one line keeps its caps on the first: a cap is one cell tall.
  return (
    <div
      {...box}
      {...handlers}
      className={`flex flex-row items-start shrink min-w-0 max-w-full ${frame}`}
    >
      <span className={`shrink-0 ${ink(fill)}`}>{blank ? " " : left}</span>
      <div className={`self-stretch flex-auto min-w-0 ${fill} ${capPad} ${className}`}>
        {children}
      </div>
      <span className={`shrink-0 ${ink(fill)}`}>{blank ? " " : right}</span>
    </div>
  );
}
