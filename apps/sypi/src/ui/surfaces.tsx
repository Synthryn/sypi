import type { ReactElement, ReactNode } from "react";
import type { JSX } from "sytui/jsx-runtime";
import { Toolbar as Strip } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { OnCardProvider, useOnCard } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { useMetrics } from "./metrics.ts";
import { Capped, LESS_ONE_CELL, PRESSED_FILL, PRESSED_ON_CARD_FILL, Rounded } from "./rounded.tsx";
import { gap, px, py } from "./space.ts";
import { TONE_CHIP, type Tone } from "./tone.ts";

/**
 * The held-down fill of a plain element with a click (a `<button>` or `<div>`, not a kit button): the
 * kit's pressed shade of a quiet button. Plain elements take SyTUI's `hover:`/`active:` states; the
 * `data-[…]` ones belong to its components and never match a plain element.
 */
export const PRESSED = `active:${PRESSED_FILL}`;

/** `PRESSED` for a plain element on a raised card (a tool card, a `Card`) or a selected row, where the page's pressed fill is the card itself. */
export const PRESSED_ON_CARD = `active:${PRESSED_ON_CARD_FILL}`;

/** The states of a row that is itself the click surface (not a button): the selection tint under the pointer and under keyboard focus, a step on every ground, and the pressed fill while held. */
export const ROW_SURFACE = `hover:bg-selected focus-visible:bg-selected ${PRESSED}`;

/**
 * A raised surface with the card radius and padding; compact is the dense form. No border of its own:
 * on cells half-block edges in the card's fill round it. A compact card has no row of padding to give
 * those edges, so there it grows a row above and below, and a column inside each side edge: text
 * flush against a half block reads as cut off.
 * The one card of the app: a card on the page's ground (`fill="bg-surface"`) or one that must stand
 * out (a warning, the selected hunk) takes an `outline`, drawn as the edges' colour on cells.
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
  readonly outline?: string;
}): ReactElement {
  const { theme } = useEnvironment();
  const resolvedOutline = outline ?? (bordered ? "border-hair" : undefined);
  const hasHeader = title !== undefined || right !== undefined;
  const pad = flush || hasHeader ? "" : compact ? `${px(1)} ${py(0)}` : `${px(2)} ${py(1)}`;
  const bodyPad = flush ? "" : compact ? `${px(1)} ${py(0)}` : `${px(2)} ${py(1)}`;
  return (
    <Rounded
      {...box}
      fill={fill}
      radius="rounded-card"
      pad={pad}
      cellPad={flush || hasHeader ? "" : px(1)}
      {...(resolvedOutline === undefined ? {} : { outline: resolvedOutline })}
      className={`flex flex-col ${hasHeader ? "" : className}`}
    >
      <OnCardProvider value>
        {hasHeader ? (
          <>
            <div
              className={`flex flex-row items-center border-b border-hair ${gap(1)} ${px(2)} ${py(0)}`}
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
    </Rounded>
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

/** The fill and ink of each tone: one table for every chip, badge and status label (a soft tint of the role, the role's own colour for the words). */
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
  return (
    <Capped
      fill={fill ?? ""}
      radius="rounded-chip"
      pad="px-chip-x"
      capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
      className={`flex flex-row items-center shrink min-w-0 max-w-full ${gap(1)} ${inkClasses.join(" ")} ${theme.typography.chrome}`}
      // A pointer shortcut, not a Tab stop: the keyboard reaches the same action by its own key, and a
      // focusable chip in the header would take the launch focus from the transcript.
      {...(onPress === undefined ? {} : { onClick: onPress, tabIndex: -1 })}
    >
      {icon === undefined ? null : <Icon name={icon} />}
      {tail === undefined || tail === "" ? (
        <span className="min-w-0 truncate">{text}</span>
      ) : (
        <div className="flex flex-row min-w-0">
          <span className="min-w-0 truncate">{text}</span>
          <span className="shrink-0">{tail}</span>
        </div>
      )}
    </Capped>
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
      className={`flex flex-row items-center shrink-0 ${gap(1)} min-h-[${buttonRows}rem] ${className}`}
    >
      {children}
    </Strip>
  );
}
