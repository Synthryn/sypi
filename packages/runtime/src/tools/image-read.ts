// A tool result is one conversation record, capped at 1 MiB; base64 adds a third, and the record
// holds the rest of the result around it.
const IMAGE_BYTES = { min: 16 * 1024, max: 675_000 } as const;
let maxBytes = 600_000;

/** The largest image file a read returns to the model; set once at start. */
export function setImageMaxBytes(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < IMAGE_BYTES.min || bytes > IMAGE_BYTES.max)
    throw new RangeError(`image size limit must be ${IMAGE_BYTES.min} to ${IMAGE_BYTES.max} bytes`);
  maxBytes = bytes;
}

export const imageMaxBytes = (): number => maxBytes;

const TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** The media type of an image file extension a read can return, or undefined. */
export const imageMimeType = (extension: string): string | undefined =>
  TYPES[extension.toLowerCase()];

/** Whether the bytes start like the claimed image type, so a renamed file is not sent as an image. */
export function imageMatchesType(bytes: Uint8Array, mimeType: string): boolean {
  const at = (offset: number, ...values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  if (mimeType === "image/png") return at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (mimeType === "image/jpeg") return at(0, 0xff, 0xd8, 0xff);
  // RIFF....WEBP
  return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50);
}

/** Whether a `read` of this path names an image file by extension. */
export function isImagePath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  return dot !== -1 && imageMimeType(path.slice(dot)) !== undefined;
}
