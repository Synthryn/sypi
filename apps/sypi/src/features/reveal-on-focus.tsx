import { useContext, type ReactElement, type ReactNode } from "react";
import type { DirectHandle } from "sytui";
import { Reveal } from "./ui.tsx";

/**
 * Scrolls the page's scrolling body to a control inside when Tab gives it the focus, so a kit
 * button is never left below the fold. SyTUI delivers `onFocusWithin` to host elements; its prop
 * types do not list it yet, hence the spread.
 */
export function RevealOnFocus({ children }: { readonly children: ReactNode }): ReactElement {
  const reveal = useContext(Reveal);
  const handlers = {
    onFocusWithin: (event: { readonly target: DirectHandle }) => reveal(event.target),
  };
  return <div {...(handlers as object)}>{children}</div>;
}
