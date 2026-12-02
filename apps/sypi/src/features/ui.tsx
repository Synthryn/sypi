import { testIdKey } from "../ui/test-id.ts";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import type { DirectHandle } from "sytui";
import { useMetrics } from "../ui/metrics.ts";
import { useEnvironment } from "../theme/context.tsx";
import { Button as KitButton } from "../ui/button.tsx";
import { Card as Surface } from "../ui/surfaces.tsx";

/** Gives a page's key field the focus back, so keys keep working after a click on a button. */
export const Refocus = createContext<() => void>(() => undefined);

/** Scrolls a scrolling page so a button that just took the focus (Tab) is on screen. */
export const Reveal = createContext<(target: DirectHandle) => void>(() => undefined);

/** What a page's text field does on Escape: close the page. A field outside a page has none. */
export const Leave = createContext<(() => void) | undefined>(undefined);

export type ButtonKind = "primary" | "soft" | "secondary" | "ghost" | "danger";

const BUTTON_LOOK: Readonly<Record<ButtonKind, string>> = {
  primary: "bg-accent text-on-accent font-semibold",
  // Stands out from a card that is itself drawn on the raised colour.
  soft: "bg-selected text-accent font-semibold",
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
  autoFocus = false,
  tab = true,
  testId,
  children,
}: {
  readonly kind?: ButtonKind;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  /** Takes the focus when it appears. */
  readonly autoFocus?: boolean;
  /** False keeps the button out of the Tab order: a key already does what it does. */
  readonly tab?: boolean;
  /** `<area>-<thing>[-<key>]`; defaults to `button-<words>` when the children are plain words. */
  readonly testId?: string;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const reveal = useContext(Reveal);
  const node = useRef<DirectHandle>(null);
  const id = testId ?? (typeof children === "string" ? `button-${testIdKey(children)}` : undefined);
  useEffect(() => {
    if (autoFocus) node.current?.focus();
  }, [autoFocus]);
  return (
    <button
      ref={node}
      {...(id === undefined ? {} : { "data-testid": id })}
      {...(tab ? {} : { tabIndex: -1 })}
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
  spaced = false,
  children,
}: {
  readonly heading?: string | undefined;
  /** A form: its groups get the density's gap between them. */
  readonly spaced?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { pad, gap } = theme.spacing[config.density];
  // Horizontal padding follows the theme's step; a card is never taller than its content needs.
  const padX = pad.replace(/^p-/u, "px-");
  return (
    <div
      className={`flex flex-col border border-border bg-surface ${theme.radius.card} ${padX} ${spaced ? gap : ""}`}
    >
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

/**
 * What a list shows while it has nothing to list: an icon, a title, one line of explanation and
 * the one action that fills it.
 */
export function EmptyState({
  title,
  text,
  action,
}: {
  readonly title: string;
  readonly text: string;
  readonly action?:
    | { readonly label: string; readonly run: () => void; readonly testId?: string }
    | undefined;
}): ReactElement {
  const { theme } = useEnvironment();
  const { touch } = useMetrics();
  return (
    <Surface>
      {/* The action drops under the text when beside it the text would be squeezed to a sliver. */}
      <div
        className={`flex ${touch ? "flex-col gap-1" : "flex-row flex-wrap items-center gap-x-4 gap-y-1"}`}
      >
        <div
          className={`flex flex-row items-center gap-2 ${touch ? "flex-1 min-w-0" : "grow shrink min-w-[24ch]"}`}
        >
          <span
            className={`shrink-0 px-2 bg-selected text-accent ${theme.radius.pill} ${theme.typography.headline}`}
          >
            {theme.icons.info}
          </span>
          <div className="flex flex-col flex-1 min-w-0">
            <span className={`${theme.typography.strong} text-ink`}>{title}</span>
            <span className="text-subtle break-words">{text}</span>
          </div>
        </div>
        {action !== undefined && action.label !== "" && (
          <KitButton
            {...(action.testId === undefined ? {} : { testId: action.testId })}
            autoFocus
            {...(touch ? {} : { size: "compact" as const })}
            variant="primary"
            label={action.label}
            onPress={action.run}
          />
        )}
      </div>
    </Surface>
  );
}
