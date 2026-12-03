import { sniff, type ImageData } from "./media.ts";

/** The pictures a tool result carries, and the text around them. */
export interface ImageResult {
  readonly images: readonly ImageData[];
  readonly text: string;
}

const MIME = /^image\/(png|jpeg|gif|webp)$/u;
const DATA_URL = /data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})/gu;
/** Enough of the encoded bytes to read any header from. */
const HEADER_CHARS = 8192;

type Json = Record<string, unknown>;

const object = (value: unknown): Json | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;

/** A picture from base64 `data` the tool said has type `mimeType`; the header wins over the claim. */
function fromBase64(name: string, mimeType: string, data: string): ImageData | undefined {
  if (!MIME.test(mimeType) || data === "") return undefined;
  const header = sniff(Buffer.from(data.slice(0, HEADER_CHARS), "base64"));
  if (header === undefined) return undefined;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return { name, bytes: Math.floor((data.length * 3) / 4) - padding, data, ...header };
}

/** Image and text items of MCP-style content: `[...]`, `{ content: [...] }` or one item. */
function itemsOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const record = object(value);
  if (record === undefined) return [];
  if (Array.isArray(record["content"])) return record["content"];
  if (typeof record["result"] === "string") return itemsOf(parseJson(record["result"]));
  return [record];
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The pictures in a tool's output: MCP image content (`{ "type": "image", "data", "mimeType" }`,
 * alone, in a list or under `content`) or `data:image/...;base64,` addresses. `undefined` when
 * there are none, so every other output is drawn as before.
 */
export function imagesInOutput(output: string, label: string): ImageResult | undefined {
  // Cheap test first: this runs on every output of every card.
  if (!output.includes("image") && !output.includes("data:image/")) return undefined;
  const images: ImageData[] = [];
  const texts: string[] = [];
  const items = itemsOf(parseJson(output.trim()));
  for (const item of items) {
    const record = object(item);
    if (record === undefined) continue;
    const mime = record["mimeType"] ?? record["mime_type"];
    const data = record["data"];
    // The read tool's own result names its operation instead of a content type.
    const isImage = record["type"] === "image" || record["operation"] === "read-image";
    if (isImage && typeof mime === "string" && typeof data === "string") {
      const image = fromBase64(`${label} ${images.length + 1}`, mime, data);
      if (image !== undefined) images.push(image);
    } else if (record["type"] === "text" && typeof record["text"] === "string") {
      texts.push(record["text"]);
    }
  }
  if (images.length > 0) return { images, text: texts.join("\n") };
  const found = [...output.matchAll(DATA_URL)].flatMap((match, index) => {
    const image = fromBase64(`${label} ${index + 1}`, match[1] ?? "", match[2] ?? "");
    return image === undefined ? [] : [image];
  });
  return found.length === 0
    ? undefined
    : { images: found, text: output.replace(DATA_URL, "").trim() };
}

/**
 * The picture files a tool saved: a JSON object whose `paths` list names image files
 * (`{ "paths": ["out/cat.png"] }`). `undefined` for any other output.
 */
export function imageFilesInOutput(
  output: string,
  isImage: (path: string) => boolean,
): string[] | undefined {
  if (!output.includes('"paths"')) return undefined;
  const paths = object(parseJson(output.trim()))?.["paths"];
  if (!Array.isArray(paths)) return undefined;
  const files = paths.filter((path): path is string => typeof path === "string" && isImage(path));
  return files.length === 0 ? undefined : files;
}
