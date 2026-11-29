import { useContext, type ReactElement, type ReactNode } from "react";
import { TextArea, useRenderContext } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { Leave, Reveal } from "../ui.tsx";
import { matchesChord } from "../composer/model.ts";
import { Button as Pressable, type ButtonProps } from "../../ui/button.tsx";
import { Card as Surface, SectionHeader } from "../../ui/surfaces.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gapY, py } from "../../ui/space.ts";
import { graphemes } from "../../text/graphemes.ts";

const PALETTE_OPEN = "palette.open";

/** The kit's button that scrolls its page to itself when Tab gives it the focus. */
export function Button(props: ButtonProps): ReactElement {
  const reveal = useContext(Reveal);
  return <Pressable onFocus={(event) => reveal(event.target)} {...props} />;
}

/** A button in the manager panels' shared look; `accent` marks the one that commits. */
export function Btn({
  label,
  onClick,
  accent = false,
  disabled = false,
  autoFocus = false,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly accent?: boolean;
  /** Drawn quiet and inert: pressing it does nothing. */
  readonly disabled?: boolean;
  /** Takes the focus when it appears. */
  readonly autoFocus?: boolean;
}): ReactElement {
  return (
    <Button
      variant={accent ? "primary" : "secondary"}
      size="compact"
      label={label}
      disabled={disabled}
      autoFocus={autoFocus}
      onPress={onClick}
    />
  );
}

/** Cells the field's own prompt, padding and gap take from its width. */
const FIELD_CHROME = 4;

/** `text` cut to `width` cells with an ellipsis, or whole when it fits. */
const ellipsize = (text: string, width: number): string => {
  const chars = graphemes(text);
  return chars.length <= width ? text : `${chars.slice(0, Math.max(0, width - 1)).join("")}\u2026`;
};

/**
 * A one-line text field: line breaks are dropped, so Enter never adds one. `reserve` is the columns
 * of the window taken by what sits around the field; the placeholder is cut with an ellipsis to fit.
 */
export function Field({
  value,
  onChange,
  placeholder,
  autoFocus = false,
  reserve = 0,
  onSubmit,
}: {
  /** Enter in the field: the form's default action. */
  readonly onSubmit?: () => void;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly autoFocus?: boolean;
  readonly reserve?: number;
}): ReactElement {
  const { theme, actions } = useEnvironment();
  const leave = useContext(Leave);
  const { columns } = useRenderContext().viewport;
  const { touch, buttonRows } = useMetrics();
  // As tall as the buttons beside it on a touch window; the padding sits inside the field, so a tap there focuses it.
  const rows = touch ? buttonRows : 1;
  const onKeyDown = (event: {
    key: string;
    modifiers: readonly string[];
    preventDefault(): void;
    stopPropagation(): void;
  }): void => {
    if (event.modifiers.length > 0) {
      // The field reads chords as cursor moves; the palette's must still open it.
      const keys = actions.get(PALETTE_OPEN)?.keys ?? [];
      if (!keys.some((chord) => matchesChord(event, chord))) return;
      event.preventDefault();
      event.stopPropagation();
      void actions.run(PALETTE_OPEN);
    } else if (event.key === "Escape" && leave !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      leave();
    } else if (event.key === "Enter" && onSubmit !== undefined) {
      event.preventDefault();
      onSubmit();
    }
  };
  return (
    <div
      className={`flex flex-row flex-1 min-w-0 items-center gap-2 px-2 bg-surface focus-within:ring-2 focus-within:ring-ring ${theme.radius.control}`}
      style={{ height: `${rows}rem` }}
    >
      <span className="shrink-0 text-subtle">{theme.icons.prompt}</span>
      <TextArea
        autoFocus={autoFocus}
        className={`flex-1 min-w-0 h-full ${rows > 1 ? py(1) : ""} text-ink`}
        placeholder={ellipsize(placeholder, columns - reserve - FIELD_CHROME - 1)}
        value={value}
        // A handler changes how Escape leaves a field, so only a field that has something to do (a
        // default action, or a page to leave) takes keys.
        {...(onSubmit === undefined && leave === undefined ? {} : { onKeyDown })}
        onChange={(next) => onChange(next.replaceAll("\n", ""))}
      />
    </div>
  );
}

/**
 * A raised card of the manager with an optional heading; `spaced` puts a row between its parts and
 * `roomy` gives it the page's padding (a row above and below) where the dense form would crowd it.
 */
export function Card({
  heading,
  spaced = false,
  roomy = false,
  children,
}: {
  readonly heading?: string | undefined;
  readonly spaced?: boolean;
  readonly roomy?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Surface compact={!roomy}>
      <div className={`flex flex-col ${gapY(spaced ? 1 : 0)}`}>
        {heading === undefined ? null : <SectionHeader title={heading} />}
        {children}
      </div>
    </Surface>
  );
}

/** A row of buttons or inline parts. */
export function Row({ children }: { readonly children: ReactNode }): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <div className={`flex flex-row flex-wrap items-center ${theme.spacing[config.density].gap}`}>
      {children}
    </div>
  );
}

/** A section's name, one row above its content. */
export function Heading({ children }: { readonly children: string }): ReactElement {
  return <SectionHeader title={children} />;
}

/** `text` with each `{name}` replaced by its value. */
export function fill(text: string, values: Readonly<Record<string, string | number>>): string {
  return text.replace(/\{(\w+)\}/gu, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}
