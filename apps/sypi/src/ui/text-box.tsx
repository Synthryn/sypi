import { useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import type { JSX } from "sytui/jsx-runtime";
import { TextArea, type DirectHandle } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { testIdKey } from "./test-id.ts";
import { Capped } from "./rounded.tsx";

/** The ink of a field's text: the placeholder colour while it is empty (the hint), the ink of typed text after. */
export const fieldInk = (value: string): string => (value === "" ? "text-placeholder" : "text-ink");

/**
 * The frame of every text field: the field radius, its padding and the focus ring, on `fill`.
 * `bordered` adds the outline of the labelled box; a one-row field on a tone fill has none (a
 * border on cells would take a row above and below it). `className` lays out and sizes the field.
 */
export function FieldFrame({
  fill = "bg-surface",
  bordered = false,
  className = "",
  children,
  ...box
}: Omit<JSX.IntrinsicElements["div"], "className" | "children"> & {
  readonly fill?: string;
  readonly bordered?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div
      {...box}
      className={`${bordered ? "border border-border" : ""} ${fill} px-field-x focus-within:ring-2 focus-within:ring-ring rounded-field ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * A labelled one-line text box: a rounded, padded box with an outline that turns accent on focus. A click anywhere
 * in the box or on its label (not just on the text row) puts the caret in it, and text typed or pasted shows.
 */
export function TextBox({
  label,
  testId,
  value,
  onChange,
  onSubmit,
  placeholder,
  autoFocus = false,
  onFocusChange,
  handle,
}: {
  readonly label: string;
  /** The box's `data-testid`, `<area>-<thing>[-<key>]`; defaults to `textbox-<label>`. */
  readonly testId?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Enter in the box. */
  readonly onSubmit?: () => void;
  readonly placeholder?: string;
  readonly autoFocus?: boolean;
  /** Focus entered (`true`) or left (`false`) the box. */
  readonly onFocusChange?: (focused: boolean) => void;
  /** The box's own handle, to move focus into it later. */
  readonly handle?: RefObject<DirectHandle | null>;
}): ReactElement {
  const { theme } = useEnvironment();
  const local = useRef<DirectHandle>(null);
  const own = handle ?? local;
  return (
    <div className="flex flex-col" onClick={() => own.current?.focus()}>
      <span className={theme.typography.footnote}>{label}</span>
      <FieldFrame bordered className="flex flex-col justify-center h-field-height">
        <TextArea
          ref={own}
          aria-label={label}
          data-testid={testId ?? `textbox-${testIdKey(label)}`}
          className={`h-[1rem] w-full ${fieldInk(value)}`}
          autoFocus={autoFocus}
          {...(placeholder === undefined ? {} : { placeholder })}
          value={value}
          onChange={(next) => onChange(next.replaceAll("\n", ""))}
          onFocus={() => onFocusChange?.(true)}
          onBlur={() => onFocusChange?.(false)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || onSubmit === undefined) return;
            event.preventDefault();
            onSubmit();
          }}
        />
      </FieldFrame>
    </div>
  );
}

/** A labelled box that shows text a person copies but does not edit, with room for a button beside it. */
export function ReadOnlyBox({
  label,
  value,
  action,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly action?: ReactElement;
  readonly testId?: string;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      <span className={theme.typography.footnote}>{label}</span>
      <div className="flex flex-row items-start gap-2">
        <Capped
          {...(testId === undefined ? {} : { "data-testid": testId })}
          fill="bg-canvas"
          radius="rounded-control"
          pad="px-2"
          capPad="px-0"
          frame="flex-1 min-w-0"
          className="text-accent break-all"
        >
          {value}
        </Capped>
        {action}
      </div>
    </div>
  );
}
