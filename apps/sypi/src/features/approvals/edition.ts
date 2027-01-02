import { useRef } from "react";
import type { Approvals } from "./model.ts";

/**
 * Numbers what the card of a request draws: another number whenever one of `parts`, all that decides
 * which words stand there, is another. What was seen of the words before, and the guard's time they
 * had, then counts for nothing, also where the new ones take just as many rows.
 */
export function useEdition(
  { armed, read }: Approvals,
  visible: boolean,
  parts: readonly unknown[],
): number {
  const drawn = useRef({ parts, edition: 0 });
  if (parts.some((part, at) => !Object.is(part, drawn.current.parts[at]))) {
    drawn.current = { parts, edition: drawn.current.edition + 1 };
    if (visible) armed.current = read.current = "";
  }
  return drawn.current.edition;
}
