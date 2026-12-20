import type { ReactElement, ReactNode } from "react";
import { useRenderContext } from "sytui";
import { useGraphics } from "../shell/graphics.tsx";
import { useEnvironment } from "../theme/context.tsx";
import { formatChord, useShortcut } from "./shortcut.ts";
import { px } from "./space.ts";

export interface KbdProps {
  /** Key chord string formatted via `formatChord` (e.g. `"ctrl+k"` -> `"Ctrl+K"`). */
  readonly keys?: string;
  /** Action id whose bound shortcut is read from the active keymap via `useShortcut`. */
  readonly action?: string;
  /** True when rendered on an accent fill (switches ink to `text-on-accent`). */
  readonly on?: boolean;
  /** No hairline box on pixels: a key cap inside a button, one text row tall. */
  readonly flat?: boolean;
  /** Draw `keys` as written (`ctrl+k`), not capitalised by `formatChord`. */
  readonly literal?: boolean;
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

/**
 * Quiet monospace key chip formatted via `ui/shortcut.ts`.
 * On the pixel route it draws a hairline `rounded-sm` key cap; on cell and ASCII routes it stays
 * single-row dim text without a box or fill. Inside a button (`flat`) the pixel cap is a ring, which
 * takes no row of its own; on an accent fill (`on`) it is a faint on-accent tint.
 */
export function Kbd({
  keys,
  action,
  on = false,
  flat = false,
  literal = false,
  className = "",
  testId,
  children,
}: KbdProps): ReactElement | null {
  const { theme } = useEnvironment();
  const graphics = useGraphics();
  const bound = useShortcut(action ?? "");
  const resolved =
    action !== undefined
      ? bound
      : keys !== undefined
        ? literal
          ? keys
          : formatChord(keys)
        : typeof children === "string"
          ? formatChord(children)
          : children;
  if (resolved === undefined || resolved === null || resolved === "") return null;
  // Cells have no room for a cap: the chord is dim text, like the mock's terminal route.
  const surface = !graphics
    ? on
      ? "text-on-accent"
      : "text-subtle"
    : on
      ? "rounded-sm bg-on-accent/15 text-on-accent"
      : flat
        ? "rounded-sm ring-1 ring-hair text-subtle"
        : "rounded-sm border border-hair text-subtle";
  return (
    <span
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`shrink-0 ${px(1)} ${theme.typography.mono} ${theme.typography.caption.replace(/\btext-subtle\b/gu, "").trim()} ${surface} ${className}`}
    >
      {resolved}
    </span>
  );
}

/** Responsive key hint that hides automatically below the narrow breakpoint. */
export function Chord({
  keys,
  action,
  on,
  className,
  testId,
  children,
}: KbdProps): ReactElement | null {
  const { config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  if (columns < config.responsive.narrowColumns) return null;
  return (
    <Kbd
      {...(keys === undefined ? {} : { keys })}
      {...(action === undefined ? {} : { action })}
      {...(on === undefined ? {} : { on })}
      {...(className === undefined ? {} : { className })}
      {...(testId === undefined ? {} : { testId })}
    >
      {children}
    </Kbd>
  );
}
