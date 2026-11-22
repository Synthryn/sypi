import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "sytui";

const GraphicsContext = createContext(false);

/** Whether the terminal draws images (the engine paints on the Kitty route). False outside a provider. */
export function useGraphics(): boolean {
  return useContext(GraphicsContext);
}

/**
 * Reads the route the engine paints on, the same one that draws the gem; `useEnvironment`
 * re-renders when probe evidence changes it. Requiring probe proof instead would show cards where
 * the engine does draw pixels. Mounted by the entry point, absent in tests with no terminal.
 */
export function GraphicsProvider({ children }: { children: ReactNode }): ReactElement {
  const graphics = useEnvironment().graphics.renderer.value === "kitty";
  return <GraphicsContext.Provider value={graphics}>{children}</GraphicsContext.Provider>;
}
