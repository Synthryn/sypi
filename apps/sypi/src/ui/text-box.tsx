import { useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import type { JSX } from "@synthryn/sytui/jsx-runtime";
import { TextArea, type DirectHandle } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { testIdKey } from "./test-id.ts";

/** The ink of a field's text: the placeholder colour while it is empty (the hint), the ink of typed text after. */
export const fieldInk = (value: string): string => (value === "" ? "text-placeholder" : "text-ink");

/**
 * The frame of every text field: the field radius, its padding and the focus ring, on `fill`.
 * `bordered` adds the outline of the labelled box; a one-row field on a tone fill has none (a
 * border on cells would take a row above and below it). `className` lays out and sizes the field.
 * A `hidden` frame draws nothing, for a field that only takes keys until something is typed into it.
 */
export function FieldFrame({
  fill = "bg-surface",
  bordered = false,
  hidden = false,
  className = "",
  children,
  ...box
}: Omit<JSX.IntrinsicElements["div"], "className" | "children" | "hidden"> & {
  readonly fill?: string;
  readonly bordered?: boolean;
  readonly hidden?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div
      {...box}
      className={
        hidden
          ? className
          : `${bordered ? "border border-border" : ""} ${fill} px-field-x focus-within:ring-2 focus-within:ring-ring rounded-field ${className}`
      }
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
  onEscape,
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
  /** Escape in the box; without it the key goes on to what is behind the box. */
  readonly onEscape?: () => void;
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
          className={() => `h-[1rem] w-full ${fieldInk(value)}`}
          autoFocus={autoFocus}
          {...(placeholder === undefined ? {} : { placeholder })}
          value={value}
          onChange={(next) => onChange(next.replaceAll("\n", ""))}
          onFocus={() => onFocusChange?.(true)}
          onBlur={() => onFocusChange?.(false)}
          onKeyDown={(event) => {
            const run =
              event.key === "Enter" ? onSubmit : event.key === "Escape" ? onEscape : undefined;
            if (run === undefined) return;
            event.preventDefault();
            run();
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
        <div
          {...(testId === undefined ? {} : { "data-testid": testId })}
          className="text-primary break-all bg-canvas rounded-control px-2 flex-1 min-w-0"
        >
          {value}
        </div>
        {action}
      </div>
    </div>
  );
}
