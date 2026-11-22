import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { useCapabilities } from "sytui";

const GraphicsContext = createContext(false);

/** Whether the terminal draws images, as far as the probe has answered. False outside a provider. */
export function useGraphics(): boolean {
  return useContext(GraphicsContext);
}

/**
 * Reads the terminal's image support for the app; `useCapabilities` re-renders when the asynchronous
 * probe answers, which moves a graphics terminal off the cell route. Mounted by the entry point,
 * absent in tests with no terminal.
 */
export function GraphicsProvider({ children }: { children: ReactNode }): ReactElement {
  const graphics = useCapabilities().supports("images");
  return <GraphicsContext.Provider value={graphics}>{children}</GraphicsContext.Provider>;
}
