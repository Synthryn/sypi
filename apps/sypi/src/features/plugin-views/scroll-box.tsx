import { useRef, type ReactElement, type ReactNode } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import { panelRows } from "../../shell/shell-classes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { revealIn } from "../extensions/reveal.ts";
import { Reveal } from "../ui.tsx";

/**
 * The plugin panel's frame: as tall as its content up to the row and window-share settings, then
 * it scrolls itself (wheel, keys); focused controls reveal themselves in it.
 */
export function ScrollBox({ children }: { readonly children: ReactNode }): ReactElement {
  const box = useRef<DirectHandle>(null);
  const { config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const max = panelRows(config.pluginViews, rows, columns < config.responsive.narrowColumns);
  return (
    <Reveal.Provider value={(target) => revealIn(box.current, target)}>
      <div
        ref={box}
        className={`flex flex-col shrink min-h-0 overflow-y-auto px-1 max-h-[${max}rem]`}
      >
        {children}
      </div>
    </Reveal.Provider>
  );
}
