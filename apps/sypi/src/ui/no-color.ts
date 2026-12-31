import { useEnvironment } from "../theme/context.tsx";

/**
 * Whether the terminal paints no colour (`NO_COLOR`, or the depth capped to monochrome). SyTUI then
 * brackets every button's words and drops every fill, and offers no public hook that says so.
 */
export function useNoColor(): boolean {
  const { config } = useEnvironment();
  return config.environment.colorDepth === "monochrome" || Boolean(process.env["NO_COLOR"]);
}

/** Cells SyTUI's `[ ` and ` ]` add to a status line segment; the kit's `Button` holds them in its padding. */
export const BRACKET_CELLS = 4;
