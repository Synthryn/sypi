import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { useEnvironment, useRenderContext } from "@synthryn/sytui";
import { EnvironmentProvider, useEnvironment as useView } from "../theme/context.tsx";
import { newerSyTUI } from "../ui/control-size.ts";

const GraphicsContext = createContext(false);
const ProvenContext = createContext(false);

/** Whether the engine draws pixels: what the layout is for. False outside a provider. */
export function useGraphics(): boolean {
  return useContext(GraphicsContext);
}

/**
 * Whether a probe reply proved the terminal draws images. Over SSH the library never reports the
 * proof, so layout follows {@link useGraphics}. Only art waits for this: an image the engine cannot
 * paint yet prints its name over the picture's box.
 */
export function useGraphicsProven(): boolean {
  return useContext(ProvenContext);
}

/** Set for what is printed into the terminal's scrollback, as rows of text that stay as they are. */
interface Printed {
  /** The rows can show a picture, in block glyphs. */
  readonly pictures: boolean;
  /** Columns a picture may take: nothing is measured before the rows are written. */
  readonly room: number;
}
const PrintedContext = createContext<Printed | undefined>(undefined);
export const usePrinted = (): Printed | undefined => useContext(PrintedContext);

/** The margins of a message and of a card in it, both sides. */
const MARGINS = 8;

/**
 * Draws its children for the scrollback: always on cells, for no Kitty image reaches it. The
 * published SyTUI leaves an empty box where a picture would be; the one that draws pictures in
 * block glyphs there is also the one that can say why a picture does not decode.
 */
export function PrintedRows({ children }: { readonly children: ReactNode }): ReactElement {
  const view = useView();
  const { markup, viewport } = useRenderContext();
  const pictures =
    view.graphics &&
    (markup as { readonly imageError?: unknown } | undefined)?.imageError !== undefined;
  const { columns } = viewport;
  const printed = useMemo(
    () => ({ pictures, room: Math.max(1, columns - MARGINS) }),
    [pictures, columns],
  );
  const cells = useMemo(() => ({ ...view, graphics: false }), [view]);
  return (
    <PrintedContext.Provider value={printed}>
      <GraphicsContext.Provider value={false}>
        <ProvenContext.Provider value={false}>
          <EnvironmentProvider value={cells}>{children}</EnvironmentProvider>
        </ProvenContext.Provider>
      </GraphicsContext.Provider>
    </PrintedContext.Provider>
  );
}

/**
 * Follows what the engine draws; `useEnvironment` re-renders when probe evidence changes it.
 * SyTUI's newer build names in `renderer.value` what it draws from the first frame on. The published
 * one draws a route it knows only from the terminal's name ("inferred") on cells until the probe
 * answers, so there it lays out for cells, and a terminal that never answers stays there. Over SSH it
 * draws pixels but never records the proof, so there "inferred" says nothing and pixels are assumed.
 * Mounted by the entry point, absent in tests with no terminal.
 */
export function GraphicsProvider({ children }: { children: ReactNode }): ReactElement {
  const { renderer, route } = useEnvironment().graphics;
  const proven = renderer.confidence !== "inferred";
  const graphics = renderer.value === "kitty" && (newerSyTUI || proven || route.value === "ssh");
  return (
    <GraphicsContext.Provider value={graphics}>
      <ProvenContext.Provider value={graphics && proven}>{children}</ProvenContext.Provider>
    </GraphicsContext.Provider>
  );
}
