import type { ReactElement } from "react";
import { CodeBlock } from "sytui";

/**
 * How an edit's change is drawn. Seam: SyTUI's DiffView replaces this component once the pin has
 * it; nothing else in the cards knows how a diff is drawn.
 */
export function DiffBody({ diff }: { readonly diff: string }): ReactElement {
  return <CodeBlock code={diff} language="diff" />;
}
