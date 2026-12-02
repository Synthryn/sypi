import { useEffect, useState, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { localImageSource } from "./intake.ts";
import type { ImagesConfig } from "../../config/domains/images.ts";
import { absolutePath, describeImage, extensionSet, isImagePath, type ImageData } from "./media.ts";
import { imageFilesInOutput, imagesInOutput, type ImageResult } from "./result.ts";
import { ImageView } from "./view.tsx";
import { basename } from "node:path";
import { fill } from "../../text/template.ts";

/** Reading a file for display only; a bigger file is drawn as a card without reading its bytes. */
const DISPLAY_BYTES = 8 * 1024 * 1024;

/** Whether the picture at `index` of one result is drawn under `images.maxInline` (0: no cap). */
const withinCap = (t: ImagesConfig, index: number): boolean =>
  t.maxInline === 0 || index < t.maxInline;

/** The pictures of a tool result, one below the other, with the text the tool sent beside them. */
export function ImageResults({ result }: { readonly result: ImageResult }): ReactElement {
  const { config } = useEnvironment();
  return (
    <div className="flex flex-col">
      {result.text !== "" && <p className="text-ink break-words">{result.text}</p>}
      {result.images.map((image, index) => (
        <ImageView
          key={`${index}:${image.bytes}`}
          image={image}
          drawn={withinCap(config.images, index)}
        />
      ))}
    </div>
  );
}

type Loaded =
  | { readonly state: "pending" }
  | { readonly state: "ready"; readonly image: ImageData }
  | { readonly state: "failed"; readonly reason: string };

/**
 * The picture a `read` call names, read from disk by the client. A relative path is taken from the
 * client's working directory.
 */
export function FileImage({
  path,
  columns,
  rows,
  drawn = true,
}: {
  readonly path: string;
  readonly columns?: number;
  readonly rows?: number;
  readonly drawn?: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const t = config.images;
  const [loaded, setLoaded] = useState<Loaded>({ state: "pending" });
  const absolute = absolutePath(path, process.cwd());
  useEffect(() => {
    let current = true;
    const load = async (): Promise<void> => {
      const read = await localImageSource.read(absolute, DISPLAY_BYTES);
      if (!current) return;
      const name = basename(absolute);
      if (!read.ok) {
        setLoaded({
          state: "failed",
          reason: fill(read.reason === "missing" ? t.notFound : t.unsupported, { path, name }),
        });
        return;
      }
      const described = describeImage(name, read.bytes, DISPLAY_BYTES);
      setLoaded(
        described.ok
          ? { state: "ready", image: described.image }
          : { state: "failed", reason: fill(t.unsupported, { name }) },
      );
    };
    void load();
    return () => {
      current = false;
    };
  }, [absolute, path, t.notFound, t.unsupported]);
  if (loaded.state === "ready")
    return (
      <ImageView
        image={loaded.image}
        path={absolute}
        drawn={drawn}
        {...(columns === undefined ? {} : { columns })}
        {...(rows === undefined ? {} : { rows })}
      />
    );
  return <span className="text-subtle">{loaded.state === "pending" ? "" : loaded.reason}</span>;
}

const filesIn = (t: ImagesConfig, output: string): string[] | undefined => {
  const extensions = extensionSet(t.extensions);
  return imageFilesInOutput(output, (path) => isImagePath(path, extensions));
};

/** Whether a call produced pictures: some in its output, files it saved, or a `read` of an image file. */
export function hasPicture(t: ImagesConfig, reads: boolean, path: string, output: string): boolean {
  return (
    imagesInOutput(output, t.resultName) !== undefined ||
    filesIn(t, output) !== undefined ||
    (reads && path !== "" && isImagePath(path, extensionSet(t.extensions)))
  );
}

/**
 * What a tool card shows instead of its text body when the call produced pictures: the images in
 * its output, the files it saved, or the file a `read` of an image path names. `undefined` for any
 * other call.
 */
export function pictureOf(
  t: ImagesConfig,
  reads: boolean,
  path: string,
  output: string,
): ReactElement | undefined {
  if (!hasPicture(t, reads, path, output)) return undefined;
  const found = imagesInOutput(output, t.resultName);
  if (found !== undefined) return <ImageResults result={found} />;
  const files = filesIn(t, output);
  if (files === undefined) return <FileImage path={path} />;
  return (
    <div className="flex flex-col">
      {files.map((file, index) => (
        <FileImage key={file} path={file} drawn={withinCap(t, index)} />
      ))}
    </div>
  );
}
