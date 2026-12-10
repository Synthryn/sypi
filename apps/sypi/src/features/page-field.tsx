import type { ReactElement, Ref } from "react";
import { TextArea, type DirectHandle } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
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
}): ReactElement {
  const { theme } = useEnvironment();
  const { buttonRows } = useMetrics();
  const height = rows ?? buttonRows;
  const content = (
    <>
      <span className="shrink-0 text-subtle">{theme.icons[icon]}</span>
      <TextArea
        data-testid={testId}
        key={fieldKey}
        ref={fieldRef}
        className={`flex-1 min-w-0 ${rows === undefined || rows <= 1 ? "h-[1rem]" : "h-full"} ${fieldInk(value)}`}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
      />
    </>
  );
  const box = {
    fill: "bg-surface",
    radius: "rounded-control",
    pad: px(2),
    frame: "flex-1 min-w-0",
    className: `flex flex-row items-center ${gap(1)}`,
    style: { height: `${height}rem` },
  };
  // One row takes round caps on cells; a taller field takes the rounded border in place of its padding rows.
  return height > 1 ? (
    <Rounded {...box} cellPad={px(1)}>
      {content}
    </Rounded>
  ) : (
    <Capped {...box} capPad={px(1)}>
      {content}
    </Capped>
  );
}
