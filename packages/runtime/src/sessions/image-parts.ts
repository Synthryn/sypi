import { createHash } from "node:crypto";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { quote } from "./user-context.ts";

/** An image the user attached to a prompt: the bytes as base64 and what they are. */
export interface PromptImage {
  readonly name: string;
  readonly mimeType: string;
  readonly data: string;
}

const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
const MAX_IMAGES = 8;
/**
 * Base64 characters of all images of one prompt. A control frame is 1 MiB, so the submit that
 * carries the images must fit in it with the prompt text around them.
 */
export const MAX_IMAGE_DATA_CHARS = 900_000;
const MAX_NAME_LENGTH = 256;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;

/** The wire value as images, or a reason it is not a well-formed list. */
export function parsePromptImages(
  value: unknown,
): { readonly ok: true; readonly images: PromptImage[] } | { readonly ok: false; reason: string } {
  if (!Array.isArray(value) || value.length > MAX_IMAGES)
    return { ok: false, reason: `a prompt takes at most ${MAX_IMAGES} images` };
  const images: PromptImage[] = [];
  let chars = 0;
  for (const item of value) {
    if (item === null || typeof item !== "object" || Array.isArray(item))
      return { ok: false, reason: "invalid image" };
    const { name, mimeType, data, ...extra } = item as Record<string, unknown>;
    if (
      Object.keys(extra).length > 0 ||
      typeof name !== "string" ||
      name === "" ||
      name.length > MAX_NAME_LENGTH ||
      ["\0", "\r", "\n"].some((control) => name.includes(control)) ||
      typeof mimeType !== "string" ||
      !(IMAGE_MIME_TYPES as readonly string[]).includes(mimeType) ||
      typeof data !== "string" ||
      !BASE64.test(data)
    )
      return { ok: false, reason: "invalid image" };
    chars += data.length;
    images.push({ name, mimeType, data });
  }
  if (chars > MAX_IMAGE_DATA_CHARS) return { ok: false, reason: "the images are too large" };
  return { ok: true, images };
}

/** The image as a context block; the provider turn lifts it back out as an image part. */
export function imageBlock(image: PromptImage): string {
  return `<attachment-image name="${quote(image.name)}" mime="${image.mimeType}">${image.data}</attachment-image>`;
}

const BLOCK =
  /<attachment-image name="([^"\n]*)" mime="(image\/(?:png|jpeg|gif|webp))">([A-Za-z0-9+/]+={0,2})<\/attachment-image>/gu;

/** The message with each image block replaced by a note that it was left out of this request. */
export const dropImages = (text: string): string =>
  text.replace(BLOCK, (_block, name: string) => `[image left out to fit the request: ${name}]`);

/** A user message split into its text and its images; `undefined` when it holds no image. */
export function userImages(
  text: string,
): { readonly text: string; readonly images: readonly PromptImage[] } | undefined {
  const images: PromptImage[] = [];
  const stripped = text.replace(BLOCK, (_block, name: string, mimeType: string, data: string) => {
    images.push({ name: name.replaceAll("&quot;", '"'), mimeType, data });
    return `<attachment-image name="${name}"/>`;
  });
  return images.length === 0 ? undefined : { text: stripped, images };
}

/** Identifies an image by its content, for a cache of what the provider already holds. */
export const imageKey = (image: PromptImage): string =>
  createHash("sha256").update(image.mimeType).update("\0").update(image.data).digest("hex");

/** How the images of one request reach the provider. */
export interface ImageDelivery {
  /** Send no image: each becomes a text note. */
  readonly withhold: boolean;
  /** Provider file ids by `imageKey`; an image listed here goes by reference instead of inline. */
  readonly files?: ReadonlyMap<string, string>;
}

export interface PartFormat {
  readonly text: (text: string) => ControlObject;
  readonly image: (image: PromptImage, fileId?: string) => ControlObject;
}

const PLACEHOLDER = /<attachment-image name="([^"\n]*)"\/>/gu;

/** Content of one user message for a provider: `plain()` when it holds no image, else text plus image parts. */
export function userContent(
  text: string,
  format: PartFormat,
  plain: () => ControlValue,
  delivery?: ImageDelivery,
): ControlValue {
  const split = userImages(text);
  if (split === undefined) return plain();
  if (delivery?.withhold === true)
    return [
      format.text(
        split.text.replace(PLACEHOLDER, (_tag, name: string) => `[image not sent: ${name}]`),
      ),
    ];
  return [
    format.text(split.text),
    ...split.images.map((image) => format.image(image, delivery?.files?.get(imageKey(image)))),
  ];
}

const dataUrl = (image: PromptImage): string => `data:${image.mimeType};base64,${image.data}`;

export const imageParts = {
  responses: {
    text: (text: string): ControlObject => ({ type: "input_text", text }),
    image: (image: PromptImage): ControlObject => ({
      type: "input_image",
      image_url: dataUrl(image),
    }),
  },
  messages: {
    text: (text: string): ControlObject => ({ type: "text", text }),
    image: (image: PromptImage, fileId?: string): ControlObject => ({
      type: "image",
      source:
        fileId === undefined
          ? { type: "base64", media_type: image.mimeType, data: image.data }
          : { type: "file", file_id: fileId },
    }),
  },
  bedrock: {
    text: (text: string): ControlObject => ({ text }),
    image: (image: PromptImage): ControlObject => ({
      image: { format: image.mimeType.slice("image/".length), source: { bytes: image.data } },
    }),
  },
  generateContent: {
    text: (text: string): ControlObject => ({ text }),
    image: (image: PromptImage): ControlObject => ({
      inlineData: { mimeType: image.mimeType, data: image.data },
    }),
  },
  chat: {
    text: (text: string): ControlObject => ({ type: "text", text }),
    image: (image: PromptImage): ControlObject => ({
      type: "image_url",
      image_url: { url: dataUrl(image) },
    }),
  },
} as const;
