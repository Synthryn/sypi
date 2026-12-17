import type { ReactElement, ReactNode } from "react";
import { MoreBelow, Reveal, useMoreBelow } from "../../ui/index.ts";
import { revealIn } from "../extensions/reveal.ts";

/** The space between two rows of a list: none, since a card's edge rows already part them. */
export const ROW_GAP = "0";

/** A list that takes the rest of the step's height and scrolls on its own, so what sits above and below it stays put. */
export function FitScroll({ children }: { readonly children: ReactNode }): ReactElement {
  const { below, scroller, track } = useMoreBelow();
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <Reveal.Provider value={(target) => revealIn(scroller.current, target)}>
        <div
          {...track}
          className="flex flex-col flex-1 min-h-0 overflow-y-auto"
          style={{ rowGap: ROW_GAP }}
        >
          {children}
        </div>
      </Reveal.Provider>
      <MoreBelow below={below} scroller={scroller} />
    </div>
  );
}
