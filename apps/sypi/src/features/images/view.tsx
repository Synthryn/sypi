import { useState, type ReactElement } from "react";
import { Image } from "sytui";
import type { ImagesConfig } from "../../config/domains/images.ts";
import { useGraphics } from "../../shell/graphics.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { formatSize } from "../tool-cards/web-model.ts";
import type { ImageData } from "./media.ts";
import { openImage } from "./open.ts";
import { fill } from "../../text/template.ts";
import { Card } from "../../ui/surfaces.tsx";

/** The terminal's image decoder takes at most this many bytes of a picture. */
const DRAWABLE_BYTES = 1024 * 1024;
const DRAWABLE_TYPES = ["image/png", "image/jpeg"];
/** Default `images.placeholder` setting value; formatted as `[image: <name> <size>]`. */
const DEFAULT_PLACEHOLDER = "{name}  {width}x{height}  {size}";

/** The box of `columns` x `rows` cells that holds a picture of `width` x `height` pixels within the limits. */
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

/** The card drawn where a picture cannot be: `[image: <name> <size>]` and a button to open it. */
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
  const ascii = config.appearance.ascii;
  const { gap } = theme.spacing[config.density];
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const show = async (): Promise<void> => {
    const result = await openImage(image, path);
    setOpened(result.ok ? t.openedLabel : undefined);
    setFailure(
      result.ok ? undefined : fill(t.openFailed, { name: image.name, reason: result.reason }),
    );
  };
  const rawSize = formatSize(image.bytes);
  const dims = `${dimension(image.width, t)}x${dimension(image.height, t)}`;
  const usingDefault = t.placeholder === DEFAULT_PLACEHOLDER;
  const label = usingDefault
    ? `[image: ${image.name} ${rawSize}]`
    : fill(t.placeholder, {
        name: image.name,
        width: dimension(image.width, t),
        height: dimension(image.height, t),
        size: ascii ? rawSize : rawSize.replace(" ", "\u00a0"),
      });
  if (ascii) {
    const rule = `+${"-".repeat(Math.max(12, label.length + 2))}+`;
    return (
      <div className="flex flex-col bg-surface px-col-1 text-ink">
        <span aria-hidden="true" className="text-subtle overflow-hidden whitespace-nowrap">
          {rule}
        </span>
        <div className={`flex flex-row items-center ${gap}`}>
          <span aria-hidden="true" className="text-subtle">
            |
          </span>
          <span className="flex-1 min-w-0 break-words text-ink">{label}</span>
          {usingDefault && <span className="shrink-0 text-subtle">{dims}</span>}
          <Button
            label={opened ?? t.openLabel}
            size="compact"
            variant="quiet"
            iconOnly={false}
            testId="image-open"
            onPress={() => void show()}
          />
          <span aria-hidden="true" className="text-subtle">
            |
          </span>
        </div>
        {note !== undefined && <span className="text-subtle">{`| ${note}`}</span>}
        {failure !== undefined && <span className="text-danger">{`| ${failure}`}</span>}
        <span aria-hidden="true" className="text-subtle overflow-hidden whitespace-nowrap">
          {rule}
        </span>
      </div>
    );
  }
  return (
    <Card fill="bg-surface" outline="border-hair">
      <div className={`flex flex-row items-center ${gap}`}>
        <span className="flex-1 min-w-0 break-words text-ink">{label}</span>
        {usingDefault && <span className="shrink-0 text-subtle">{dims}</span>}
        <Button
          label={opened ?? t.openLabel}
          size="compact"
          variant="quiet"
          iconOnly={false}
          testId="image-open"
          onPress={() => void show()}
        />
      </div>
      {note !== undefined && <span className="text-subtle">{note}</span>}
      {failure !== undefined && <span className="text-danger">{failure}</span>}
    </Card>
  );
}

/**
 * A picture inline: drawn as pixels on a graphics terminal (Full and Minimal), within the size
 * settings and the width of what holds it; a placeholder card on every other route or when it
 * cannot be drawn.
 */
export function ImageView({
  image,
  path,
  columns,
  rows,
  drawn = true,
}: {
  readonly image: ImageData;
  readonly path?: string | undefined;
  /** Overrides the size settings, for a thumbnail. */
  readonly columns?: number;
  readonly rows?: number;
  /** False draws the placeholder card even where the picture could be drawn. */
  readonly drawn?: boolean;
}): ReactElement {
  const { config, graphics } = useEnvironment();
  const routeGraphics = useGraphics();
  const hasGraphics = graphics || routeGraphics;
  const t = config.images;
  // The width the card has, reported by the host on first layout and whenever the box changes.
  const [room, setRoom] = useState(0);
  if (!hasGraphics || !t.enabled || !drawn) return <PlaceholderCard image={image} path={path} />;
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
      <div
        className="flex flex-row w-full"
        onLayoutChange={(event) => setRoom(event.contentRect.width)}
      >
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
