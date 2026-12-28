import { useEffect, useState, type ReactElement } from "react";
import { Image } from "@synthryn/sytui";
import type { ImagesConfig } from "../../config/domains/images.ts";
import { useGraphics } from "../../shell/graphics.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { formatSize } from "../tool-cards/web-model.ts";
import { systemShrinker } from "./intake.ts";
import { describeImage, jpegName, type ImageData, type Shrinker } from "./media.ts";
import { openImage } from "./open.ts";
import { fill } from "../../text/template.ts";
import { Card } from "../../ui/surfaces.tsx";

/** The terminal's image decoder takes at most this many bytes of a picture. */
const DRAWABLE_BYTES = 1024 * 1024;
const DRAWABLE_TYPES = ["image/png", "image/jpeg"];
/** The longest side of a copy shrunk for drawing: 2048 square is exactly the pixel limit. */
const SHRUNK_SIDE = 2048;
/** Copies made, so a card that scrolls back in does not run the resize program again. */
const copies = new Map<string, Promise<ImageData | undefined>>();
const KEPT_COPIES = 8;

function shrunkCopy(
  image: ImageData,
  quality: number,
  shrink: Shrinker,
): Promise<ImageData | undefined> {
  let copy = copies.get(image.data);
  if (copy === undefined) {
    const longest = Math.max(image.width ?? 0, image.height ?? 0) || SHRUNK_SIDE;
    copy = shrink(Buffer.from(image.data, "base64"), Math.min(longest, SHRUNK_SIDE), quality)
      .then((bytes) => {
        if (bytes === undefined) return undefined;
        const small = describeImage(jpegName(image.name), bytes, DRAWABLE_BYTES);
        return small.ok ? small.image : undefined;
      })
      .catch(() => undefined);
    copies.set(image.data, copy);
    if (copies.size > KEPT_COPIES) copies.delete(copies.keys().next().value ?? "");
  }
  return copy;
}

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

export function undrawable(image: ImageData, t: ImagesConfig): string | undefined {
  if (!DRAWABLE_TYPES.includes(image.mimeType)) return t.whyFormat;
  if (image.bytes > DRAWABLE_BYTES) return fill(t.whySize, { limit: formatSize(DRAWABLE_BYTES) });
  const { width = 0, height = 0 } = image;
  if (width * height > 4 * 1024 * 1024) return fill(t.whySize, { limit: t.limitPixels });
  if (Math.max(width, height) > 4096) return fill(t.whySize, { limit: t.limitSide });
  return undefined;
}

const dimension = (value: number | undefined, t: ImagesConfig): string =>
  value === undefined ? t.unknownSize : String(value);

function PlaceholderCard({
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
  const label = fill(t.placeholder, {
    name: image.name,
    width: dimension(image.width, t),
    height: dimension(image.height, t),
    size: rawSize,
  });
  const openButton = (
    <Button
      label={opened ?? t.openLabel}
      size="compact"
      variant="quiet"
      iconOnly={false}
      testId="image-open"
      onPress={() => void show()}
    />
  );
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
          {openButton}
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
        {openButton}
      </div>
      {note !== undefined && <span className="text-subtle">{note}</span>}
      {failure !== undefined && <span className="text-danger">{failure}</span>}
    </Card>
  );
}

/**
 * A picture inline: drawn as pixels on a graphics terminal (Full and Zen), within the size
 * settings and the width of what holds it; a placeholder card on every other route or when it
 * cannot be drawn. A PNG or JPEG over the terminal's limits is drawn from a shrunk copy.
 */
export function ImageView({
  image,
  path,
  columns,
  rows,
  drawn = true,
  shrink = systemShrinker,
}: {
  readonly image: ImageData;
  readonly path?: string | undefined;
  /** Overrides the size settings, for a thumbnail. */
  readonly columns?: number;
  readonly rows?: number;
  /** False draws the placeholder card even where the picture could be drawn. */
  readonly drawn?: boolean;
  /** Makes the copy drawn for a picture over the limits; defaults to the machine's image program. */
  readonly shrink?: Shrinker;
}): ReactElement {
  const { config, graphics } = useEnvironment();
  const routeGraphics = useGraphics();
  const hasGraphics = graphics || routeGraphics;
  const t = config.images;
  // The width the card has, reported by the host on first layout and whenever the box changes.
  const [room, setRoom] = useState(0);
  const shown = hasGraphics && t.enabled && drawn;
  const reason = shown ? undrawable(image, t) : undefined;
  const tooLarge = reason !== undefined && DRAWABLE_TYPES.includes(image.mimeType);
  // `small` undefined: the copy for this picture could not be made.
  const [copy, setCopy] = useState<{ from: string; small: ImageData | undefined }>();
  const quality = t.resizeQuality;
  useEffect(() => {
    if (!tooLarge) return;
    let live = true;
    void shrunkCopy(image, quality, shrink).then((small) => {
      if (live)
        setCopy((last) =>
          last?.from === image.data && last.small === small ? last : { from: image.data, small },
        );
      return small;
    });
    return () => {
      live = false;
    };
  }, [tooLarge, image, quality, shrink]);
  if (!shown) return <PlaceholderCard image={image} path={path} />;
  const made = copy?.from === image.data ? copy : undefined;
  const source = reason === undefined ? image : made?.small;
  if (source === undefined) {
    const waiting = tooLarge && made === undefined;
    return (
      <PlaceholderCard
        image={image}
        path={path}
        note={waiting || reason === undefined ? undefined : fill(t.undrawable, { why: reason })}
      />
    );
  }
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
            mimeType: source.mimeType as "image/png" | "image/jpeg",
            data: source.data,
            ...(source.width === undefined ? {} : { width: source.width }),
            ...(source.height === undefined ? {} : { height: source.height }),
          }}
        />
      </div>
      {caption !== "" && <span className="text-subtle break-words">{caption}</span>}
    </div>
  );
}
