import type { ReactElement } from "react";
import { cutLine } from "../../ui/long-text.ts";

/**
 * One printed line as a run per colour. A long run is cut as plain text is: one stretch that cannot
 * wrap overruns a frame's limits, which ends the app.
 */
export function AnsiRow({
  pieces,
  tone,
  face,
}: {
  readonly pieces: readonly { readonly text: string; readonly className: string }[];
  readonly tone: string;
  readonly face: string;
}): ReactElement {
  return (
    <div className="flex flex-row flex-wrap">
      {(pieces.length === 0 ? [{ text: " ", className: "" }] : pieces).flatMap((piece, at) =>
        cutLine(piece.text).map((part, cut) => (
          // Pieces have no identity but their position in the text.
          <span selectable key={`${at}:${cut}`} className={`${piece.className || tone} ${face}`}>
            {part}
          </span>
        )),
      )}
    </div>
  );
}
