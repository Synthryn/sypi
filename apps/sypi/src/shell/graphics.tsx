import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "@synthryn/sytui";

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

/**
 * Follows what the engine draws; `useEnvironment` re-renders when probe evidence changes it.
 * A route named "kitty" only from the terminal's name ("inferred") is drawn on cells until the probe
 * answers, so it lays out for cells, and a terminal that never answers stays there. Over SSH SyTUI
 * draws pixels but never records the proof, so there "inferred" says nothing and pixels are assumed.
 * Mounted by the entry point, absent in tests with no terminal.
 */
export function GraphicsProvider({ children }: { children: ReactNode }): ReactElement {
  const { renderer, route } = useEnvironment().graphics;
  const proven = renderer.confidence !== "inferred";
  const graphics = renderer.value === "kitty" && (proven || route.value === "ssh");
  return (
    <GraphicsContext.Provider value={graphics}>
      <ProvenContext.Provider value={graphics && proven}>{children}</ProvenContext.Provider>
    </GraphicsContext.Provider>
  );
}
