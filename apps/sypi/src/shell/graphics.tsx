import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "@synthryn/sytui";

const GraphicsContext = createContext(false);
const ProvenContext = createContext(false);

/** Whether the terminal draws images (the engine paints on the Kitty route). False outside a provider. */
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

/**
 * Reads the route the engine paints on, the same one that draws the gem; `useEnvironment`
 * re-renders when probe evidence changes it. Requiring probe proof instead would show cards where
 * the engine does draw pixels. Mounted by the entry point, absent in tests with no terminal.
 */
export function GraphicsProvider({ children }: { children: ReactNode }): ReactElement {
  const { renderer } = useEnvironment().graphics;
  const graphics = renderer.value === "kitty";
  return (
    <GraphicsContext.Provider value={graphics}>
      <ProvenContext.Provider value={graphics && renderer.confidence !== "inferred"}>
        {children}
      </ProvenContext.Provider>
    </GraphicsContext.Provider>
  );
}
