import { useState } from "react";

/** Columns of text beside the buttons from which the box keeps them beside a text of any length. */
const ROOMY_COLUMNS = 48;
/** Columns a one-line draft must have to spare before the buttons come back beside it. */
const SPARE_COLUMNS = 4;

/**
 * Whether the text has the whole width and the buttons a row of their own below it. A box with room
 * keeps them beside the text; a narrow one only while the draft is one line. The way back asks for
 * more room than the way there, so typing at the edge does not switch to and fro.
 */
export function useStacked(beside: number, fits: (columns: number) => boolean): boolean {
  const [stacked, setStacked] = useState(false);
  // The cursor behind the last letter needs a column too.
  const room = beside - 1 - (stacked ? SPARE_COLUMNS : 0);
  const next = beside < ROOMY_COLUMNS && !fits(Math.max(1, room));
  if (next !== stacked) setStacked(next);
  return next;
}
