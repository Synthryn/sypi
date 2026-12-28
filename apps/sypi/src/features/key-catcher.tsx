import type { ReactElement, Ref } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { JSX } from "@synthryn/sytui/jsx-runtime";

/** The key event a plain box gets, as the host types it. */
export type CaughtKey = Parameters<NonNullable<JSX.IntrinsicElements["div"]["onKeyDown"]>>[0];

/** Takes a card's or page's keys where nothing can be typed: a text field would blink a caret there. */
export function KeyCatcher({
  testId,
  catcherRef,
  onKeyDown,
}: {
  readonly testId: string;
  readonly catcherRef: Ref<DirectHandle>;
  readonly onKeyDown: (event: CaughtKey) => void;
}): ReactElement {
  return (
    <div
      ref={catcherRef}
      tabIndex={0}
      data-testid={testId}
      onKeyDown={onKeyDown}
      className="h-full w-full"
    />
  );
}
