import { useContext, useState, type ReactElement } from "react";
import {
  Switch as SytuiSwitch,
  TextArea,
  useRenderContext,
  type DirectLayoutEvent,
} from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { testIdKey } from "./test-id.ts";
import { matchesChord } from "../features/composer/model.ts";
import { graphemes } from "../text/graphemes.ts";
import { useMetrics } from "./metrics.ts";
import { Leave } from "./page-focus.ts";
import { FieldFrame, fieldInk } from "./text-box.tsx";
import type { KeyPress } from "./field-keys.ts";

export { SearchField } from "./list.tsx";

const PALETTE_OPEN = "palette.open";

interface SwitchProps {
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly onChange?: (checked: boolean) => void;
  readonly label: string;
  /** Draw the track alone; the label stays as the accessible name. */
  readonly hideLabel?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
}

export function Switch({
  checked,
  defaultChecked,
  onChange,
  label,
  hideLabel = false,
  disabled = false,
  testId,
  className = "",
}: SwitchProps): ReactElement {
  const { config, theme } = useEnvironment();
  // An on track's knob is the ink colour: SyTUI's own `primary-foreground` is dark on the accent, and a
  // dark knob melts into the page behind the track, leaving a half-pill.
  return (
    <SytuiSwitch
      {...(checked === undefined ? {} : { isSelected: checked })}
      {...(defaultChecked === undefined ? {} : { defaultSelected: defaultChecked })}
      {...(onChange === undefined ? {} : { onChange })}
      isDisabled={disabled}
      glyphs={config.appearance.ascii ? "ascii" : "unicode"}
      aria-label={label}
      data-testid={testId ?? `switch-${testIdKey(label)}`}
      className={({ defaultClassName }) =>
        `${defaultClassName ?? ""} ${theme.typography.body} text-ink [--color-primary-foreground:var(--color-ink)] ${className}`
      }
    >
      {hideLabel ? null : label}
    </SytuiSwitch>
  );
}

/** Cells the field's own prompt, padding and gap take from its width. */
const FIELD_CHROME = 4;

const ellipsize = (text: string, width: number): string => {
  const chars = graphemes(text);
  // Never a space before the ellipsis.
  return chars.length <= width
    ? text
    : `${chars
        .slice(0, Math.max(0, width - 1))
        .join("")
        .trimEnd()}\u2026`;
};

/** Rows `text` takes in a box `width` cells wide (the caret takes a cell after the last character), up to `max`. */
export const fieldLines = (text: string, width: number, max: number): number =>
  Math.min(max, Math.max(1, Math.ceil((graphemes(text).length + 1) / Math.max(1, width))));

/**
 * A one-line text field: line breaks are dropped, so Enter never adds one. `reserve` is the columns
 * of the window taken by what sits around the field, enough to size the first frame; once placed,
 * the box's own width decides how much of the placeholder shows, cut with an ellipsis.
 */
export function Field({
  value,
  onChange,
  placeholder,
  autoFocus = false,
  reserve = 0,
  onSubmit,
  testId,
}: {
  /** `<area>-<thing>[-<key>]`; defaults to `field-<placeholder>`. */
  readonly testId?: string;
  /** Enter in the field: the form's default action. */
  readonly onSubmit?: () => void;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly autoFocus?: boolean;
  readonly reserve?: number;
}): ReactElement {
  const { theme, actions, config } = useEnvironment();
  const leave = useContext(Leave);
  const { columns } = useRenderContext().viewport;
  // As tall as the buttons beside it; the padding sits inside the field, so a tap there focuses it.
  const { buttonRows: rows } = useMetrics();
  const [placed, setPlaced] = useState<number | undefined>(undefined);
  const width = placed === undefined ? columns - reserve - FIELD_CHROME - 1 : placed - FIELD_CHROME;
  // The box wraps a long value and shows only its last line: grow it so the whole value shows.
  const lines = fieldLines(value, width, config.extensions.fieldMaxLines);
  const onKeyDown = (
    event: KeyPress & { preventDefault(): void; stopPropagation(): void },
  ): void => {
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
    <FieldFrame
      onLayoutChange={({ rect }: DirectLayoutEvent) => setPlaced(rect.width)}
      className="flex flex-row flex-1 min-w-0 items-center gap-2"
      style={{ height: `${rows + lines - 1}rem` }}
    >
      <span className="shrink-0 text-subtle">{theme.icons.prompt}</span>
      <TextArea
        data-testid={testId ?? `field-${testIdKey(placeholder)}`}
        autoFocus={autoFocus}
        className={() => `flex-1 min-w-0 h-full ${rows > 1 ? "py-field-y" : ""} ${fieldInk(value)}`}
        placeholder={ellipsize(placeholder, width)}
        value={value}
        // A handler changes how Escape leaves a field, so only a field that has something to do (a
        // default action, or a page to leave) takes keys.
        {...(onSubmit === undefined && leave === undefined ? {} : { onKeyDown })}
        onChange={(next) => onChange(next.replaceAll("\n", ""))}
      />
    </FieldFrame>
  );
}
