import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { DirectHandle } from "sytui";
import { useEnvironment } from "../theme/context.tsx";

/** Gives a page's key field the focus back, so keys keep working after a click on a button. */
export const Refocus = createContext<() => void>(() => undefined);

/** Scrolls a scrolling page so a button that just took the focus (Tab) is on screen. */
export const Reveal = createContext<(target: DirectHandle) => void>(() => undefined);

const OpeningContext = createContext(false);

/** How long a sheet counts as opening: its modal picks the first focus target on its first layout, within a frame or two. */
const OPENING_MS = 250;

/**
 * Wraps a sheet's content. While the sheet opens, its header buttons (`Button` with `header`) cannot
 * take the focus, so the modal's first focus lands on the first field and not on the Close button above it.
 */
export function Opening({ children }: { readonly children: ReactNode }): ReactElement {
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setOpening(false), OPENING_MS);
    return () => clearTimeout(timer);
  }, []);
  return <OpeningContext.Provider value={opening}>{children}</OpeningContext.Provider>;
}

export type ButtonKind = "primary" | "secondary" | "ghost" | "danger";

const BUTTON_LOOK: Readonly<Record<ButtonKind, string>> = {
  primary: "bg-accent text-on-accent font-semibold",
  secondary: "bg-raised text-ink",
  ghost: "text-subtle",
  danger: "bg-danger-soft text-danger",
};

/** The look of a standard button: one size everywhere, only the colours tell the kinds apart. */
export function buttonClass(kind: ButtonKind, radius: string, disabled = false): string {
  return `px-3 shrink-0 focus-visible:ring-2 focus-visible:ring-accent ${radius} ${disabled ? "bg-raised text-subtle" : BUTTON_LOOK[kind]}`;
}

/** A standard button; pressing it runs `onClick`, then gives the focus back to the page's field. */
export function Button({
  kind = "secondary",
  onClick,
  disabled = false,
  header = false,
  children,
}: {
  readonly kind?: ButtonKind;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  /** A button in a sheet's header: not focusable while the sheet opens (see `Opening`). */
  readonly header?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const reveal = useContext(Reveal);
  const opening = useContext(OpeningContext);
  return (
    <button
      {...(opening && header ? { focusable: false } : {})}
      className={buttonClass(kind, theme.radius.control, disabled)}
      onFocus={(event) => reveal(event.target)}
      onClick={() => {
        if (disabled) return;
        onClick();
        refocus();
      }}
    >
      {children}
    </button>
  );
}

export type ChipTone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";

const CHIP_LOOK: Readonly<Record<ChipTone, string>> = {
  neutral: "bg-raised text-subtle",
  accent: "bg-selected text-ink",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
};

/** A small status or value label. */
export function Chip({
  tone = "neutral",
  children,
}: {
  readonly tone?: ChipTone;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <span className={`px-2 shrink-0 ${theme.radius.control} ${CHIP_LOOK[tone]}`}>{children}</span>
  );
}

/** A bordered group on the page's background, with an optional heading. */
export function Card({
  heading,
  children,
}: {
  readonly heading?: string | undefined;
  readonly children: ReactNode;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { pad } = theme.spacing[config.density];
  // Horizontal padding follows the theme's step; a card is never taller than its content needs.
  const padX = pad.replace(/^p-/u, "px-");
  return (
    <div className={`flex flex-col border border-border bg-surface ${theme.radius.card} ${padX}`}>
      {heading !== undefined && (
        <span className={`${theme.typography.strong} text-ink`}>{heading}</span>
      )}
      {children}
    </div>
  );
}

/** A label column and a value column that line up across the rows of one list. */
export function Labelled({
  label,
  width,
  children,
}: {
  readonly label: string;
  /** Cells of the label column. */
  readonly width: number;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-row gap-2">
      <span className="text-subtle shrink-0" style={{ width: `${width}rem` }}>
        {label}
      </span>
      <div className="flex flex-row flex-1 min-w-0 gap-2 text-ink">{children}</div>
    </div>
  );
}
