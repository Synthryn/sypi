import type { ReactElement, ReactNode } from "react";
import type { JSX } from "@synthryn/sytui/jsx-runtime";
import { Toolbar as Strip } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { OnCardProvider, useOnCard } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { useMetrics } from "./metrics.ts";
import { EDGE_PAD, gap, HALF_PAD_Y, px, py } from "./space.ts";
import { TONE_CHIP, type Tone } from "./tone.ts";

/**
 * The held-down fill of a plain element with a click (a `<button>` or `<div>`, not a kit button): the
 * kit's pressed shade of a quiet button. Plain elements take SyTUI's `hover:`/`active:` states; the
 * `data-[…]` ones belong to its components and never match a plain element.
 */
export const PRESSED = "active:bg-raised";

/** `PRESSED` for a plain element on a raised card (a tool card, a `Card`) or a selected row, where the page's pressed fill is the card itself. */
export const PRESSED_ON_CARD = "active:bg-surface";

/** The states of a row that is itself the click surface (not a button): the selection tint under the pointer and under keyboard focus, a step on every ground, and the pressed fill while held. */
export const ROW_SURFACE = `hover:bg-selected focus-visible:bg-selected ${PRESSED}`;

/** A focus fill takes the ink for itself and for every child, or their own colours vanish into it on cells. */
export const FOCUS_INK = "data-[focus-visible]:text-ink data-[focus-visible]:**:text-ink";

/** Keyboard focus on a row or segment: stronger than the selected fill, so Tab shows on a selected row too. */
export const ROW_FOCUS = `data-[focus-visible]:bg-[color-mix(in_srgb,var(--color-primary)_45%,var(--color-surface))] ${FOCUS_INK}`;

const under = (states: string, classes: string): string =>
  classes
    .split(" ")
    .map((name) => `${states}:${name}`)
    .join(" ");

/**
 * `ROW_FOCUS` for SyTUI's one-row button, which names its own focus colours again for a selected one
 * and under the pointer, where `hover` shows.
 */
export const kitRowFocus = (hover = "bg-hover text-ink"): string =>
  [
    ROW_FOCUS,
    under("data-[selected]", ROW_FOCUS),
    under("data-[hovered]:data-[focus-visible]", hover),
    under("data-[selected]:data-[hovered]:data-[focus-visible]", hover),
  ].join(" ");

/**
 * Keyboard focus of a button or segment on pixels: one ring, inside the box, so that no window or
 * card edge cuts it. A ring has no room on cells, where the fill above shows it instead.
 */
export const INSET_RING =
  "data-[focus-visible]:ring-2 data-[focus-visible]:ring-inset data-[focus-visible]:ring-ring";

/** The colour of a frame's line: the border on cells and the matching ring on pixels. */
const FRAME_LINE = {
  "border-hair": "border-hair pixel:ring-hair",
  "border-border": "border-border pixel:ring-border",
  "border-primary": "border-primary pixel:ring-primary",
  "border-warning": "border-warning pixel:ring-warning",
  "border-ring": "border-ring pixel:ring-ring",
  // The floating ground is as light as the cells' solid hairline: only the field edge shows on it.
  "border-input": "border-input pixel:ring-hair",
} as const;

export type FrameColor = keyof typeof FRAME_LINE;

/**
 * The one frame of the app (cards, the docked card, a boxed list). On cells a border: one row above
 * and below the content and one column each side, which a ring cannot promise (it is dropped where
 * the cells around it are taken). On pixels an inset ring, which takes no room, so what is framed
 * pads itself to keep its text off the line. `square` is for the ASCII appearance.
 */
export const frame = (color: FrameColor = "border-hair", square = false): string =>
  `${square ? "" : "rounded-card"} border pixel:border-0 pixel:ring-1 pixel:ring-inset ${FRAME_LINE[color]}`;

/**
 * A raised surface with the card radius and padding; compact is the dense form. No border of its own.
 * The one card of the app: a card on the page's ground (`fill="bg-surface"`) or one that must stand
 * out (a warning, the selected hunk) takes an `outline`, a border colour.
 */
export function Card({
  children,
  title,
  right,
  flush = false,
  bordered = false,
  compact = false,
  className = "",
  fill = "bg-raised",
  outline,
  ...box
}: Omit<JSX.IntrinsicElements["div"], "className" | "children"> & {
  readonly children: ReactNode;
  readonly title?: ReactNode;
  readonly right?: ReactNode;
  readonly flush?: boolean;
  readonly bordered?: boolean;
  readonly compact?: boolean;
  /** Lays out the content; sizing and margins (`w-full`, `mx-1`) place the whole card. */
  readonly className?: string;
  readonly fill?: string;
  /** A border colour (`border-warning`). */
  readonly outline?: FrameColor;
}): ReactElement {
  const { theme } = useEnvironment();
  const line = outline ?? (bordered ? "border-hair" : undefined);
  const hasHeader = title !== undefined || right !== undefined;
  // A framed card without a row of padding would have its text on the line on pixels.
  const edge = line === undefined ? "" : HALF_PAD_Y;
  // A framed card's line is already its row of air on cells.
  const air = line === undefined ? py(1) : EDGE_PAD;
  // Compact keeps half a row on pixels; cells take a whole one, which a frame's line already is.
  const tight = line === undefined ? `${py(1)} ${HALF_PAD_Y}` : `${py(0)} ${edge}`;
  // Flush content keeps off a frame's line all the same, and its fills inside it.
  const inset = line === undefined ? "" : `pixel:px-col-1 ${HALF_PAD_Y}`;
  const bodyPad = flush ? inset : compact ? `${px(1)} ${tight}` : `${px(2)} ${air}`;
  const pad = hasHeader ? "" : bodyPad;
  return (
    <div
      {...box}
      className={`flex flex-col ${fill} ${line === undefined ? "rounded-card" : frame(line)} ${pad} ${hasHeader ? "" : className}`}
    >
      <OnCardProvider value>
        {hasHeader ? (
          <>
            <div
              className={`flex flex-row items-center border-b border-hair ${gap(1)} ${px(2)} ${py(0)} ${edge}`}
            >
              <div
                className={`min-w-0 flex-1 truncate ${theme.typography.chrome} ${theme.typography.strong} text-subtle`}
              >
                {title}
              </div>
              {right}
            </div>
            <div className={`flex flex-col ${bodyPad} ${className}`}>{children}</div>
          </>
        ) : (
          children
        )}
      </OnCardProvider>
    </div>
  );
}

/** The app's framed card. Content that is measured in columns gets two fewer on cells. */
export function FramedCard({
  children,
  fill = "bg-canvas",
  square = false,
  className = "",
  ...box
}: Omit<JSX.IntrinsicElements["div"], "className" | "children"> & {
  readonly children: ReactNode;
  readonly fill?: string;
  /** Sharp corners, for the ASCII appearance. */
  readonly square?: boolean;
  readonly className?: string;
}): ReactElement {
  return (
    <div
      {...box}
      className={`flex flex-col ${fill} ${frame(fill === "bg-overlay" ? "border-input" : "border-hair", square)} ${className}`}
    >
      <OnCardProvider value>{children}</OnCardProvider>
    </div>
  );
}

/** A section's name (one row, bold, so a trailing icon button sits on its line) with an optional footnote and action. */
export function SectionHeader({
  title,
  note,
  action,
}: {
  readonly title: string;
  readonly note?: string;
  readonly action?: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className={`flex flex-row items-center ${gap(1)}`}>
      <span className={`${theme.typography.body} ${theme.typography.strong} text-ink truncate`}>
        {title}
      </span>
      {note === undefined ? null : (
        <span className={`flex-1 truncate ${theme.typography.footnote}`}>{note}</span>
      )}
      {note === undefined ? <div className="flex-1" /> : null}
      {action}
    </div>
  );
}

export type { Tone };

export const TONE: Readonly<Record<Tone, string>> = TONE_CHIP;

/**
 * A short label (a model, a state): one row, rounded, an optional icon before the words. With
 * `onPress` it is a control too, and takes the pressed fill while held: a chip that looks like a
 * button answers a click.
 */
export function Chip({
  text,
  tail,
  icon,
  tone = "neutral",
  onPress,
}: {
  readonly text: string;
  /** Words kept whole when the chip is cut: `text` takes the ellipsis. */
  readonly tail?: string;
  readonly icon?: IconId;
  readonly tone?: Tone;
  readonly onPress?: () => void;
}): ReactElement {
  const { theme } = useEnvironment();
  // On a card the neutral fill is the card's own: it takes the canvas fill so the chip shows.
  const sunk = useOnCard() && tone === "neutral";
  const [fill, ...inkClasses] = (sunk ? "bg-overlay text-ink" : TONE[tone]).split(" ");
  const Tag = onPress === undefined ? "div" : "button";
  return (
    <Tag
      {...(onPress === undefined ? {} : { onClick: onPress })}
      className={`flex flex-row items-center shrink min-w-0 max-w-full ${gap(1)} ${inkClasses.join(" ")} ${theme.typography.chrome} ${fill ?? ""} rounded-chip px-chip-x ${onPress === undefined ? "" : `focus-visible:bg-selected ${PRESSED}`}`}
    >
      {icon === undefined ? null : <Icon name={icon} />}
      {tail === undefined || tail === "" ? (
        <span className="min-w-0 truncate">{text}</span>
      ) : (
        <div className="flex flex-row min-w-0">
          <span className="min-w-0 truncate">{text}</span>
          <span className="shrink-0 whitespace-pre">{tail}</span>
        </div>
      )}
    </Tag>
  );
}

/** A row of controls sharing one tab stop: arrow keys move between them. Centred on one baseline. */
export function Toolbar({
  label,
  children,
  className = "",
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactElement {
  const { buttonRows } = useMetrics();
  return (
    <Strip
      aria-label={label}
      className={() =>
        `flex flex-row items-center shrink-0 ${gap(1)} min-h-[${buttonRows}rem] ${className}`
      }
    >
      {children}
    </Strip>
  );
}
