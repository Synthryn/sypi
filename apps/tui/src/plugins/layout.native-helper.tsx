/** @jsxImportSource @sytui/react */
import { createRoot, Stack, useRenderContext } from "@sytui/react";
import type { ReactNode } from "react";
import type { ContributionSnapshot } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { pluginLayoutFrame } from "./layout.tsx";

/** Hosts the plugin layout around `host` in a private React root, as a native test source. */
export function createLayoutSource(options: {
  snapshot(): ContributionSnapshot | undefined;
  host: ReactNode;
  /** Host controls shown above the layout. */
  controls?: ReactNode;
}) {
  const root = createRoot();
  function Screen() {
    const { viewport } = useRenderContext();
    return (
      <Stack className="col w-full h-full" direction="column">
        {options.controls}
        {pluginLayoutFrame(options.snapshot(), viewport, () => options.host) ?? options.host}
      </Stack>
    );
  }
  const render = () => root.render(<Screen />);
  render();
  const source = {
    ...root.source,
    render: (...args: Parameters<typeof root.source.render>) => {
      render();
      return root.source.render(...args);
    },
  };
  return {
    source,
    /** Re-render after `snapshot()` changes. */
    invalidate: render,
  };
}
