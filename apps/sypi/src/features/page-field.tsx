import type { ReactElement, Ref } from "react";
import { TextArea, type DirectHandle } from "sytui";
import type { IconId } from "../theme/tokens.ts";
import { useEnvironment } from "../theme/context.tsx";
import { Icon } from "../ui/icon.tsx";
import { useMetrics } from "../ui/metrics.ts";
import { gap, px } from "../ui/space.ts";
import { Capped, Rounded } from "../ui/rounded.tsx";
import { fieldInk } from "../ui/text-box.tsx";

/**
 * The key field of a page, drawn as the kit's search field: a surface with an icon before a
 * single-line text area. It owns the page's keys (`onKeyDown`) and, as tall as a button, centres
 * its line. `rows` grows it for a multi-line edit.
 */
export function PageField({
  fieldRef,
  fieldKey,
  value,
  onChange,
  onKeyDown,
  placeholder,
  icon = "search",
  rows,
  testId = "page-field",
  outline,
  pad = px(2),
  fill = "bg-surface",
  glyph = false,
}: {
  readonly fieldRef: Ref<DirectHandle>;
  /** A new key remounts the field, as a change of mode does. */
  readonly fieldKey: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onKeyDown: (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
    preventDefault(): void;
    stopPropagation(): void;
  }) => void;
  readonly placeholder: string;
  readonly icon?: IconId;
  readonly rows?: number | undefined;
  /** `<area>-<thing>`; the page names its own field. */
  readonly testId?: string;
  /** A border colour (`border-border`) the field draws when it is tall enough to hold one. */
  readonly outline?: string;
  /** Side padding of the field (`px-col-2` by default); Settings keeps its search field closer to the edge. */
  readonly pad?: string;
  /** The field's fill; Settings uses the page's own, so only its border shows. */
  readonly fill?: string;
  /** Draw the icon pack's glyph in the accent, one cell wide, in place of the line icon (Zen's search line). */
  readonly glyph?: boolean;
}): ReactElement {
  const { buttonRows } = useMetrics();
  const { theme } = useEnvironment();
  const height = rows ?? buttonRows;
  // Up to three rows is one bordered line; more is a multi-line edit.
  const multiline = rows !== undefined && rows > 3;
  const content = (
    <>
      {glyph ? (
        <span className="shrink-0 text-accent">{theme.icons[icon]}</span>
      ) : (
        <Icon name={icon} className="shrink-0 text-subtle" />
      )}
      <TextArea
        data-testid={testId}
        key={fieldKey}
        ref={fieldRef}
        className={`flex-1 min-w-0 ${multiline ? "h-full" : "h-[1rem]"} ${fieldInk(value)}`}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
      />
    </>
  );
  const box = {
    fill,
    radius: "rounded-control",
    pad,
    frame: "flex-1 min-w-0",
    // A field of several lines keeps its icon on the first, beside the text it leads.
    className: `flex flex-row ${multiline ? "items-start" : "items-center"} ${gap(1)}`,
    style: { height: `${height}rem` },
  };
  // One row takes round caps on cells; a taller field takes the rounded border in place of its padding rows.
  return height > 1 ? (
    <Rounded {...box} {...(outline === undefined ? {} : { outline })} cellPad={px(1)}>
      {content}
    </Rounded>
  ) : (
    <Capped {...box} capPad={px(1)}>
      {content}
    </Capped>
  );
}
