import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useCapabilities } from "sytui";

const POLL_MS = 250;
const GIVE_UP_MS = 10_000;

/**
 * Whether the terminal draws images. The engine learns this from an asynchronous probe, and a
 * graphics terminal only leaves the cell route once the app reads the answer after the probe
 * lands (`useCapabilities` does not re-render by itself), so poll until it does or the probe is
 * overdue. The state change repaints the frame on the new route.
 */
function useGraphicsProbe(): boolean {
  const capabilities = useCapabilities();
  const [graphics, setGraphics] = useState(() => capabilities.supports("images"));
  useEffect(() => {
    if (graphics) return undefined;
    const poll = setInterval(() => {
      if (capabilities.supports("images")) setGraphics(true);
    }, POLL_MS);
    const giveUp = setTimeout(() => clearInterval(poll), GIVE_UP_MS);
    return () => {
      clearInterval(poll);
      clearTimeout(giveUp);
    };
  }, [capabilities, graphics]);
  return graphics;
}

const GraphicsContext = createContext(false);

/** Whether the terminal draws images, as far as the probe has answered. False outside a provider. */
export function useGraphics(): boolean {
  return useContext(GraphicsContext);
}

/** Runs the probe for the app; mounted by the entry point, absent in tests with no terminal. */
export function GraphicsProvider({ children }: { children: ReactNode }): ReactElement {
  return <GraphicsContext.Provider value={useGraphicsProbe()}>{children}</GraphicsContext.Provider>;
}
