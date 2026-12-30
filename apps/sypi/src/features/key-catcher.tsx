import type { ReactElement, Ref } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { JSX } from "@synthryn/sytui/jsx-runtime";

/** The key event a plain box gets, as the host types it. */
export type CaughtKey = Parameters<NonNullable<JSX.IntrinsicElements["div"]["onKeyDown"]>>[0];

/**
 * Takes a card's or page's keys where nothing can be typed: a text field would blink a caret there.
 * A screen reader gets it by `role` and `label`; where the keys move through choices, `active` is
 * the id of the highlighted row.
 */
export function KeyCatcher({
  testId,
  catcherRef,
  onKeyDown,
  role = "group",
  label = "Card keys",
  active,
  multiselectable,
}: {
  readonly testId: string;
  readonly catcherRef: Ref<DirectHandle>;
  readonly onKeyDown: (event: CaughtKey) => void;
  readonly role?: "group" | "listbox";
  readonly label?: string;
  readonly active?: string | undefined;
  /** More than one row can be chosen. */
  readonly multiselectable?: boolean;
}): ReactElement {
  return (
    <div
      ref={catcherRef}
      tabIndex={0}
      role={role}
      aria-label={label}
      {...(active === undefined ? {} : { "aria-activedescendant": active })}
      {...(multiselectable === true ? { "aria-multiselectable": true } : {})}
      data-testid={testId}
      onKeyDown={onKeyDown}
      className="h-full w-full"
    />
  );
}
