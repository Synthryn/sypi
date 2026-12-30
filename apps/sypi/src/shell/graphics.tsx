import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { useEnvironment, useRenderContext } from "@synthryn/sytui";
import { EnvironmentProvider, useEnvironment as useView } from "../theme/context.tsx";

const GraphicsContext = createContext(false);

/** Whether the engine draws pixels: what the layout is for. False outside a provider. */
export function useGraphics(): boolean {
  return useContext(GraphicsContext);
}

/** Set for what is printed into the terminal's scrollback, as rows of text that stay as they are. */
interface Printed {
  /** The rows show a picture, in block glyphs. */
  readonly pictures: boolean;
  /** Columns a picture may take: nothing is measured before the rows are written. */
  readonly room: number;
}
const PrintedContext = createContext<Printed | undefined>(undefined);
export const usePrinted = (): Printed | undefined => useContext(PrintedContext);

/** The margins of a message and of a card in it, both sides. */
const MARGINS = 8;

/**
 * Draws its children for the scrollback: always on cells, for no Kitty image reaches it. A picture
 * is printed in block glyphs, which need no proof that the terminal draws images.
 */
export function PrintedRows({ children }: { readonly children: ReactNode }): ReactElement {
  const view = useView();
  const { columns } = useRenderContext().viewport;
  const pictures = view.graphics;
  const printed = useMemo(
    () => ({ pictures, room: Math.max(1, columns - MARGINS) }),
    [pictures, columns],
  );
  const cells = useMemo(() => ({ ...view, graphics: false }), [view]);
  return (
    <PrintedContext.Provider value={printed}>
      <GraphicsContext.Provider value={false}>
        <EnvironmentProvider value={cells}>{children}</EnvironmentProvider>
      </GraphicsContext.Provider>
    </PrintedContext.Provider>
  );
}

/**
 * Follows the route SyTUI lays its frames out for, the one `pixel:` and `cell:` pick by, so the
 * two never disagree; `useEnvironment` re-renders when it changes. Mounted by the entry point,
 * absent in tests with no terminal.
 */
export function GraphicsProvider({ children }: { children: ReactNode }): ReactElement {
  const graphics = useEnvironment().graphics.renderer.value === "kitty";
  return <GraphicsContext.Provider value={graphics}>{children}</GraphicsContext.Provider>;
}
