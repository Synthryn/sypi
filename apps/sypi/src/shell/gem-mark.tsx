import type { ReactElement } from "react";
import { Canvas } from "sytui";
import { gemLayout } from "../theme/gem.ts";
import { useEnvironment } from "../theme/context.tsx";

/**
 * The brand gem. A graphics terminal draws the facets as pixels; the cell route shows the
 * configured glyph centred in the same box, so the layout is identical on both routes.
 */
export function GemMark(): ReactElement | null {
  const { config, theme } = useEnvironment();
  if (!config.gem.enabled) return null;
  const glyph = config.gem.glyph === "" ? theme.icons.gem : config.gem.glyph;
  const layout = gemLayout(config.gem.rows, config.gem.seam === "" ? undefined : config.gem.seam);
  return (
    <Canvas
      alt="SyPi gem"
      width={layout.columns}
      height={layout.rows}
      shapes={layout.shapes}
      cellFallback={
        <div className="flex h-full w-full flex-col items-center justify-center">
          <span className="text-accent font-bold">{glyph}</span>
        </div>
      }
    />
  );
}
