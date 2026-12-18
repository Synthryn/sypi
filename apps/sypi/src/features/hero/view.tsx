import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Image, type DirectLayoutEvent } from "sytui";
import { mix } from "../../theme/color.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useGraphicsProven } from "../../shell/graphics.tsx";
import { fitBox } from "../images/view.tsx";
import { toRuns } from "./art/ansi.ts";
import { asciiRuns, toAscii } from "./art/ascii.ts";
import { cropRuns, toBraille, type Run } from "./art/braille.ts";
import { loadMountain, loadUserArt, type Mountain, type UserArt } from "./art/load.ts";
import { encodeIndexed } from "./art/png.ts";
import { recolour, tintedHex } from "./art/tint.ts";

/** Pixel size of the built-in drawing, and of its braille twin in dots. */
const DRAWING = { width: 840, height: 315 } as const;

/** How many distinct opacities the picture fades through. */
const FADE_STEPS = 8;
/** A blank that is never collapsed or trimmed, so the rows of cells keep their shape. */
const NO_BREAK = "\u00a0";
/** Looks for the artwork's room this many times, 30 ms apart. */

/** The size of a PNG from its header, when `data` is one. */
function pngSize(data: string): { width: number; height: number } | undefined {
  const head = Buffer.from(data.slice(0, 48), "base64");
  return head.length >= 24 && head.toString("ascii", 1, 4) === "PNG"
    ? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }
    : undefined;
}

function Lines({
  lines,
  canvas,
  opacity,
  ascii = false,
}: {
  lines: readonly (readonly Run[])[];
  canvas: string;
  opacity: number;
  ascii?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  // Cells must sit on the grid: the monospace face, never the proportional one.
  return (
    <div className={`flex flex-col shrink-0 pointer-events-none ${theme.typography.mono}`}>
      {lines.map((runs, row) => (
        <div key={row} className="flex flex-row shrink-0 whitespace-pre pointer-events-none">
          {runs.map(({ text, color }, at) => (
            <span
              key={at}
              className="whitespace-pre text-ink pointer-events-none"
              {...(color === undefined
                ? {}
                : {
                    style: {
                      color: opacity >= 1 ? color : mix(color, canvas, opacity),
                    },
                  })}
            >
              {ascii ? text : text.replaceAll(" ", NO_BREAK)}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * The landing's artwork, centred in the room above the composer. Pixels on a graphics
 * terminal, braille cells elsewhere (or as asked), recoloured for the theme; left out when the room
 * is too short. The size is measured while the landing rests and kept while it moves.
 */
export function HeroArt({
  opacity,
  cells = false,
  fit = false,
  top = false,
}: {
  readonly opacity: number;
  /** `auto` draws braille cells even on a graphics terminal, as the Zen landing does. */
  readonly cells?: boolean;
  /** With `cells`, scales the whole artwork into the room instead of cropping it to the room. */
  readonly fit?: boolean;
  /** Sits the artwork at the top of its room instead of the bottom. */
  readonly top?: boolean;
}): ReactElement | null {
  const { config, theme, graphics } = useEnvironment();
  const { hero } = config;
  const [room, setRoom] = useState<{ columns: number; rows: number } | undefined>(undefined);
  const [mountain, setMountain] = useState<Mountain | undefined>(undefined);
  const wanted = hero.art !== "none";
  useEffect(() => {
    if (hero.art !== "mountain") return undefined;
    let current = true;
    void loadMountain().then((loaded) => {
      if (current) setMountain(loaded);
      return undefined;
    });
    return () => {
      current = false;
    };
  }, [hero.art]);
  const user = useMemo(
    () => (hero.art === "file" && hero.file !== "" ? loadUserArt(hero.file) : undefined),
    [hero.art, hero.file],
  );
  const proven = useGraphicsProven();
  const ascii = config.appearance.ascii;
  // Unproven graphics paint on cells, which would print the picture's name: cells until a probe answers.
  // ASCII mode always renders the ASCII density summit rather than pixels.
  const pixels =
    !ascii &&
    hero.render !== "cells" &&
    !(cells && hero.render === "auto") &&
    graphics &&
    (proven || hero.render === "image");
  const columns = Math.min(hero.maxColumns, room?.columns ?? 0);
  const rows = Math.min(hero.maxRows, room?.rows ?? 0);
  // The picture fades by its palette: a handful of steps, each encoded once.
  const step = Math.round(opacity * FADE_STEPS);
  const png = useMemo(() => {
    if (!pixels || mountain === undefined) return undefined;
    return encodeIndexed(
      recolour(mountain.drawing, hero.tint, theme, {
        fill: hero.fill,
        opacity: step / FADE_STEPS,
      }),
    );
  }, [pixels, mountain, hero.tint, hero.fill, theme, step]);
  const cellArt = useMemo(() => {
    if (pixels || mountain === undefined || user !== undefined || rows < hero.minRows)
      return undefined;
    // The landing of Zen keeps the artwork's own cells and crops what does not fit: the sky above, the edges either side.
    if (cells && !fit) {
      const cropped = mountain.cells.slice(Math.max(0, mountain.cells.length - rows));
      const wide = Math.max(...cropped.map((row) => row.length));
      const runs = cropRuns(
        toRuns(
          cropped.map((row) =>
            row.map(({ char, color }) => ({
              char,
              color: color === undefined ? undefined : tintedHex(color, hero.tint, theme),
            })),
          ),
        ),
        Math.max(0, Math.floor((wide - columns) / 2)),
        columns,
      );
      return ascii ? asciiRuns(runs) : runs;
    }
    // A dot is square when a cell is twice as tall as wide: columns x 2 dots by rows x 4 dots.
    const scale = Math.min(
      1,
      columns / (mountain.dots.width / 2),
      rows / (mountain.dots.height / 4),
    );
    const wide = Math.max(1, Math.floor((mountain.dots.width / 2) * scale));
    const high = Math.max(
      1,
      Math.round((wide * 2 * mountain.dots.height) / mountain.dots.width / 4),
    );
    const opts = {
      columns: wide,
      rows: high,
      tint: hero.tint,
      theme,
      threshold: hero.detail / 100,
    };
    return ascii ? toAscii(mountain.dots, opts) : toBraille(mountain.dots, opts);
  }, [
    pixels,
    ascii,
    cells,
    fit,
    mountain,
    user,
    columns,
    rows,
    hero.minRows,
    hero.tint,
    hero.detail,
    theme,
  ]);
  // While the landing rests the room is followed both ways; while it moves the artwork only gives way.
  const measure = (event: DirectLayoutEvent): void => {
    const { width, height } = event.contentRect;
    setRoom((now) => {
      const next =
        opacity < 1 && now !== undefined
          ? {
              columns: Math.min(now.columns, width),
              rows: Math.min(now.rows, height),
            }
          : { columns: width, rows: height };
      return now?.columns === next.columns && now.rows === next.rows ? now : next;
    });
  };
  const frame = (child: ReactElement | null): ReactElement => (
    <div
      className={`flex flex-col flex-1 w-full items-center pointer-events-none ${top ? "justify-start" : "justify-end"}`}
      onLayoutChange={measure}
    >
      {child}
    </div>
  );
  if (!wanted || room === undefined || rows < hero.minRows) return frame(null);
  if (user !== undefined) {
    if ("error" in user) return frame(null);
    return frame(
      <UserArtView art={user} opacity={opacity} columns={columns} rows={rows} pixels={pixels} />,
    );
  }
  if (png !== undefined) {
    // Faded out: nothing to draw (a picture with no visible pixel reads as a failed one).
    if (step === 0) return frame(null);
    const box = fitBox(DRAWING, {
      columns,
      rows,
      ratio: config.images.cellRatio,
    });
    return frame(
      <Image
        key={step}
        alt={hero.alt}
        bounds={box}
        // Under load the cell route shows first: keep the reserved slot blank where pixels are coming.
        {...(graphics ? { cellFallback: <></> } : {})}
        source={{ mimeType: "image/png", data: png, ...DRAWING }}
      />,
    );
  }
  if (cellArt === undefined) return frame(null);
  return frame(
    <Lines lines={cellArt} canvas={theme.colors.canvas} opacity={opacity} ascii={ascii} />,
  );
}

function UserArtView({
  art,
  opacity,
  columns,
  rows,
  pixels,
}: {
  art: UserArt;
  opacity: number;
  columns: number;
  rows: number;
  pixels: boolean;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  if (art.kind === "image") {
    // A picture of the user's own cannot be dimmed: it stays until half way, then goes.
    if (!pixels || opacity < 0.5) return null;
    const box = fitBox(pngSize(art.data) ?? {}, {
      columns,
      rows,
      ratio: config.images.cellRatio,
    });
    return (
      <Image
        alt={config.hero.alt}
        bounds={box}
        cellFallback={<></>}
        source={{
          mimeType: art.mimeType,
          data: art.data,
          ...pngSize(art.data),
        }}
      />
    );
  }
  return (
    <Lines
      lines={toRuns(art.cells.slice(0, rows).map((cells) => cells.slice(0, columns)))}
      canvas={theme.colors.canvas}
      opacity={opacity}
    />
  );
}
