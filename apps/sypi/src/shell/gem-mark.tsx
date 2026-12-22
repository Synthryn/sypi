import { readFileSync } from "node:fs";
import { useMemo, type ReactElement } from "react";
import { Canvas, Image, type MediaSource } from "@synthryn/sytui";
import { gemLayout } from "../theme/gem.ts";
import { useEnvironment } from "../theme/context.tsx";

/** PNG or JPEG bytes of the user's mark as an image source; `undefined` when the file is neither. */
function loadMark(path: string): MediaSource | undefined {
  try {
    const bytes = readFileSync(path);
    const png = bytes.subarray(0, 4).toString("hex") === "89504e47";
    const jpeg = bytes.subarray(0, 2).toString("hex") === "ffd8";
    if (!png && !jpeg) return undefined;
    return { mimeType: png ? "image/png" : "image/jpeg", data: bytes.toString("base64") };
  } catch {
    return undefined;
  }
}

/**
 * The brand mark, as `gem.mark` chooses: the gem, nothing, a glyph of the user's text or a picture of
 * theirs. The gem is the brand mark as an uncoloured outline in the theme's ink, so it sits quietly on
 * every theme. A graphics terminal draws the gem and the picture as pixels; the cell route shows the
 * glyph centred in the same box, so the layout is identical on both routes. `rows` overrides the
 * `gem.rows` height for larger places (the intro, the landing); `box` centres the mark, to the pixel,
 * in a taller box (the header).
 */
export function GemMark({
  rows,
  box,
}: { readonly rows?: number; readonly box?: number } = {}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const { mark, glyph: custom, image, seam } = config.gem;
  const height = rows ?? config.gem.rows;
  const path = mark === "image" ? image : "";
  const source = useMemo(() => (path === "" ? undefined : loadMark(path)), [path]);
  if (mark === "none") return null;
  const glyph = custom === "" ? theme.icons.gem : custom;
  // The outline is the gem's seams alone: drawn in the seam colour when the user chose one.
  const layout = gemLayout(
    height,
    undefined,
    Math.max(height, box ?? height),
    seam === "" ? theme.colors.ink : seam,
  );
  const cells = (
    <div className="flex h-full w-full flex-col items-center justify-center">
      <span className="text-ink">{glyph}</span>
    </div>
  );
  if (mark === "glyph" || (mark === "image" && source === undefined)) {
    return (
      <div
        className="flex flex-col shrink-0"
        style={{ width: `${layout.columns}ch`, height: `${height}rem` }}
      >
        {cells}
      </div>
    );
  }
  if (mark === "image" && source !== undefined) {
    return (
      <Image
        alt="SyPi mark"
        bounds={{ columns: layout.columns, rows: height }}
        source={source}
        cellFallback={cells}
      />
    );
  }
  return (
    <Canvas
      alt="SyPi gem"
      width={layout.columns}
      height={layout.rows}
      shapes={layout.shapes}
      cellFallback={cells}
    />
  );
}
