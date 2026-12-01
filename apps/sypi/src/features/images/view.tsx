import { useEffect, useRef, useState, type ReactElement } from "react";
import { Image, type DirectHandle } from "sytui";
import type { ImagesConfig } from "../../config/domains/images.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { formatSize } from "../tool-cards/web-model.ts";
import type { ImageData } from "./media.ts";
import { openImage } from "./open.ts";
import { fill } from "../../text/template.ts";

/** The terminal's image decoder takes at most this many bytes of a picture. */
const DRAWABLE_BYTES = 1024 * 1024;
const DRAWABLE_TYPES = ["image/png", "image/jpeg"];

/** The box of `columns` x `rows` cells that holds a picture of `width` x `height` pixels within the limits. */
const MEASURE_TRIES = 20;

export function fitBox(
  image: Pick<ImageData, "width" | "height">,
  limits: { readonly columns: number; readonly rows: number; readonly ratio: number },
): { columns: number; rows: number } {
  const { width, height } = image;
  if (width === undefined || height === undefined || width === 0 || height === 0)
    return { columns: limits.columns, rows: limits.rows };
  // A row is `ratio` times taller than a column is wide.
  const wide = height / width / limits.ratio;
  const scale = Math.min(limits.columns, limits.rows / wide);
  return {
    columns: Math.max(1, Math.round(scale)),
    rows: Math.max(1, Math.round(scale * wide)),
  };
}

/** Why a graphics terminal does not draw `image`; `undefined` when it does. */
export function undrawable(image: ImageData, t: ImagesConfig): string | undefined {
  if (!DRAWABLE_TYPES.includes(image.mimeType)) return t.whyFormat;
  if (image.bytes > DRAWABLE_BYTES) return fill(t.whySize, { limit: formatSize(DRAWABLE_BYTES) });
  return undefined;
}

const dimension = (value: number | undefined, t: ImagesConfig): string =>
  value === undefined ? t.unknownSize : String(value);

/** The card drawn where a picture cannot be: its name, size and a button to open it. */
export function PlaceholderCard({
  image,
  path,
  note,
}: {
  readonly image: ImageData;
  readonly path?: string | undefined;
  readonly note?: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.images;
  const { gap, padCard } = theme.spacing[config.density];
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const show = async (): Promise<void> => {
    const result = await openImage(image, path);
    setOpened(result.ok ? t.openedLabel : undefined);
    setFailure(
      result.ok ? undefined : fill(t.openFailed, { name: image.name, reason: result.reason }),
    );
  };
  const label = fill(t.placeholder, {
    name: image.name,
    width: dimension(image.width, t),
    height: dimension(image.height, t),
    size: formatSize(image.bytes).replace(" ", "\u00a0"),
  });
  return (
    <div className={`flex flex-col border border-border ${theme.radius.card} ${padCard}`}>
      <div className={`flex flex-row ${gap}`}>
        <span className="flex-1 min-w-0 break-words text-ink">{label}</span>
        <button className="text-accent" onClick={() => void show()}>
          {opened ?? t.openLabel}
        </button>
      </div>
      {note !== undefined && <span className="text-subtle">{note}</span>}
      {failure !== undefined && <span className="text-danger">{failure}</span>}
    </div>
  );
}

/**
 * A picture inline: drawn as pixels on a graphics terminal, within the size settings and the width
 * of what holds it; a placeholder card on every other route or when it cannot be drawn.
 */
export function ImageView({
  image,
  path,
  columns,
  rows,
}: {
  readonly image: ImageData;
  readonly path?: string | undefined;
  /** Overrides the size settings, for a thumbnail. */
  readonly columns?: number;
  readonly rows?: number;
}): ReactElement {
  const { config, graphics } = useEnvironment();
  const t = config.images;
  const holder = useRef<DirectHandle>(null);
  const [room, setRoom] = useState(0);
  const [tries, again] = useState(0);
  // The host reports geometry some time after a commit, and nothing else may redraw a still screen:
  // until it has (a null rect) look again shortly, a bounded number of times so a picture the host
  // never lays out costs no timer at idle.
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- re-measures after every commit on purpose: a resize reaches this card only as a re-render
  useEffect(() => {
    const rect = holder.current?.getRect();
    if (rect === null || rect === undefined) {
      if (tries >= MEASURE_TRIES) return undefined;
      const retry = setTimeout(() => again((count) => count + 1), 30);
      return () => clearTimeout(retry);
    }
    if (rect.width !== room) setRoom(rect.width);
    return undefined;
  });
  if (!graphics || !t.enabled) return <PlaceholderCard image={image} path={path} />;
  const reason = undrawable(image, t);
  if (reason !== undefined)
    return <PlaceholderCard image={image} path={path} note={fill(t.undrawable, { why: reason })} />;
  const limit = columns ?? t.maxColumns;
  const box = fitBox(image, {
    columns: room > 0 ? Math.min(limit, room) : limit,
    rows: rows ?? t.maxRows,
    ratio: t.cellRatio,
  });
  const caption = fill(t.caption, {
    name: image.name,
    width: dimension(image.width, t),
    height: dimension(image.height, t),
    size: formatSize(image.bytes).replace(" ", "\u00a0"),
  });
  return (
    <div className="flex flex-col w-full">
      <div className="flex flex-row w-full" ref={holder}>
        <Image
          alt={fill(t.alt, { name: image.name })}
          bounds={box}
          source={{
            mimeType: image.mimeType as "image/png" | "image/jpeg",
            data: image.data,
            ...(image.width === undefined ? {} : { width: image.width }),
            ...(image.height === undefined ? {} : { height: image.height }),
          }}
        />
      </div>
      {caption !== "" && <span className="text-subtle break-words">{caption}</span>}
    </div>
  );
}
