import { createViewportElement, type UIElement } from "@sytui/jsx";
import { DEFAULT_COLUMNS } from "./catalogue/shell-policy.ts";

/** Props whose layout policy depends on the live terminal width. */
export interface ResponsiveColumnsProps {
  readonly columns?: number;
}

/**
 * Defer a width-sensitive component until the renderer supplies its viewport.
 *
 * Components are commonly composed before a host knows its terminal size.
 * Keeping this seam at the element boundary means nested catalogue children
 * inherit the same live width as their AppShell instead of silently choosing
 * the authoring fallback width.
 */
export function withResponsiveColumns<Props extends ResponsiveColumnsProps>(
  props: Props,
  render: (resolved: Props & { readonly columns: number }) => UIElement,
): UIElement {
  if (props.columns !== undefined) {
    return render({ ...props, columns: props.columns });
  }
  const fallback = render({ ...props, columns: DEFAULT_COLUMNS });
  return createViewportElement(
    ({ viewport }) => render({ ...props, columns: viewport.columns }),
    undefined,
    fallback.key,
    fallback,
  );
}
