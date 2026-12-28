import {
  appliesWhen,
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  textSetting,
  type ReadSetting,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";
import { DIAGRAMS_SETTINGS } from "./diagrams.ts";

const ui = (group: string, label: string) => ({ tab: "Interface", group, label });

/** Sizing only matters on a terminal that draws pictures; elsewhere the placeholder card shows. */
const NEEDS_GRAPHICS = { graphics: true } as const;

const imagesEnabled = boolSetting({
  id: "images.enabled",
  default: true,
  description: "Draw images in tool results inline; off always shows the placeholder card.",
  ui: ui("Images", "Inline images"),
});
const imagesStartOpen = boolSetting({
  id: "images.startOpen",
  default: true,
  description:
    "A tool card that returned pictures starts open even where its kind starts collapsed.",
  ui: ui("Images", "Open cards with images"),
});
const imagesMaxColumns = appliesWhen(
  intSetting({
    id: "images.maxColumns",
    default: 48,
    min: 4,
    max: 200,
    description:
      "Widest an image in the transcript is drawn, in cells; it shrinks to fit the bubble.",
    ui: ui("Images", "Maximum columns"),
  }),
  NEEDS_GRAPHICS,
);
const imagesMaxRows = appliesWhen(
  intSetting({
    id: "images.maxRows",
    default: 16,
    min: 2,
    max: 80,
    description: "Tallest an image in the transcript is drawn, in rows.",
    ui: ui("Images", "Maximum rows"),
  }),
  NEEDS_GRAPHICS,
);
const imagesMaxInline = appliesWhen(
  intSetting({
    id: "images.maxInline",
    default: 0,
    min: 0,
    max: 64,
    description:
      "Most pictures drawn inline from one tool result; the rest show as placeholder cards. 0 draws them all.",
    ui: ui("Images", "Most drawn per result"),
  }),
  NEEDS_GRAPHICS,
);
const imagesCellRatio = appliesWhen(
  intSetting({
    id: "images.cellRatio",
    default: 2,
    min: 1,
    max: 4,
    description:
      "How many times taller than wide a terminal cell is; sizes an image's box from its pixels.",
    ui: ui("Images", "Cell height / width"),
  }),
  NEEDS_GRAPHICS,
);
const imagesChipColumns = appliesWhen(
  intSetting({
    id: "images.chipColumns",
    default: 8,
    min: 2,
    max: 40,
    description: "Width of the thumbnail on an attached image's chip, in cells.",
    ui: ui("Attaching", "Thumbnail columns"),
  }),
  NEEDS_GRAPHICS,
);
const imagesChipRows = appliesWhen(
  intSetting({
    id: "images.chipRows",
    default: 4,
    min: 1,
    max: 20,
    description: "Height of the thumbnail on an attached image's chip, in rows.",
    ui: ui("Attaching", "Thumbnail rows"),
  }),
  NEEDS_GRAPHICS,
);
const imagesMaxBytes = intSetting({
  id: "images.maxBytes",
  default: 600_000,
  min: 1000,
  max: 700_000,
  description:
    "Largest image file that can be attached, in bytes. All images of a prompt travel in one message of about 1 MiB, so the runtime refuses more than 675 000 bytes in total.",
  ui: ui("Attaching", "Largest image"),
});
const imagesMaxPerPrompt = intSetting({
  id: "images.maxPerPrompt",
  default: 4,
  min: 1,
  max: 8,
  description: "Most images one prompt takes.",
  ui: ui("Attaching", "Images per prompt"),
});
const imagesAutoResize = sensitive(
  boolSetting({
    id: "images.autoResize",
    default: true,
    description:
      "Shrink an attached image whose longest side is over the maximum dimension, or whose file is over the largest image, to a JPEG before it is attached, using the machine's sips, magick or convert program. Off, or no such program, refuses an image over the limit; an animated GIF keeps only its first frame. Files up to 25 MB, and images sent by the terminal up to 8 MiB, are read for shrinking.",
    ui: ui("Attaching", "Shrink large images"),
  }),
);
const imagesResizeMaxDimension = intSetting({
  id: "images.resizeMaxDimension",
  default: 1568,
  min: 64,
  max: 8000,
  description:
    "Longest side, in pixels, an image keeps when it is shrunk; larger sides gain nothing for a model and cost request size.",
  ui: ui("Attaching", "Shrunk longest side"),
});
const imagesResizeQuality = intSetting({
  id: "images.resizeQuality",
  default: 80,
  min: 20,
  max: 95,
  description: "JPEG quality, from 20 to 95, of a shrunk image.",
  ui: ui("Attaching", "Shrunk quality"),
});
const imagesAttachOnPaste = boolSetting({
  id: "images.attachOnPaste",
  default: true,
  description:
    "A pasted or dropped path to an image file attaches the image instead of inserting the path.",
  ui: ui("Attaching", "Attach pasted paths"),
});
const imagesAttachMentions = boolSetting({
  id: "images.attachMentions",
  default: true,
  description: "An @path to an image file in a prompt attaches the image when the prompt is sent.",
  ui: ui("Attaching", "Attach @ mentions"),
});
const imagesExtensions = textSetting({
  id: "images.extensions",
  default: "png jpg jpeg gif webp",
  description: "File extensions, space separated, that count as images.",
  ui: ui("Attaching", "Image extensions"),
});
const imagesUnknownVision = choiceSetting({
  id: "images.unknownVision",
  default: "send",
  options: ["send", "refuse"] as const,
  description:
    "What to do when the provider does not say whether the model reads images: send them anyway or refuse.",
  ui: ui("Attaching", "Unknown vision support"),
});

const imagesBlock = boolSetting({
  id: "images.block",
  default: false,
  description:
    "Refuse every prompt that carries an image, whatever the model. Attached images stay attached until removed.",
  ui: ui("Attaching", "Block images"),
});

const IMAGES_TEXT = textTable(
  "images",
  { group: "Image text" },
  {
    placeholder: [
      "{name}  {width}x{height}  {size}",
      "Placeholder card",
      "The card drawn instead of an image; {name}, {width}, {height} and {size}.",
    ],
    unknownSize: [
      "?",
      "Unknown dimensions",
      "Written for {width} and {height} when the image is not decoded.",
    ],
    openLabel: ["open", "Open button", "Button on the placeholder card that opens the image."],
    openedLabel: ["opened", "Opened tag", "Shown after the image was handed to the system viewer."],
    openFailed: [
      "could not open {name}: {reason}",
      "Open failure",
      "Shown when the viewer could not be started.",
    ],
    alt: ["{name}", "Alternative text", "Accessible name of a drawn image; {name}."],
    caption: [
      "{name}  {width}x{height}  {size}",
      "Image caption",
      "Written under a drawn image; empty hides it. {name}, {width}, {height} and {size}.",
    ],
    chip: ["{name} {width}x{height}", "Chip label", "Label of an attached image's chip."],
    chipRemove: ["x", "Chip remove", "Button on a chip that detaches the image."],
    notFound: [
      "{path} does not exist on this machine.",
      "Missing path",
      "Shown when a pasted image path is not a file; {path}.",
    ],
    clipboardEmpty: [
      "No image on the clipboard, or your terminal did not send it (that needs the Kitty clipboard protocol).",
      "Empty clipboard",
      "Shown when Paste image finds no image on the clipboard.",
    ],
    clipboardRefused: [
      "The clipboard read was refused. Allow it at your terminal's prompt and paste again.",
      "Clipboard refused",
      "Shown when you or the terminal refuse Paste image's clipboard read.",
    ],
    clipboardTimedOut: [
      "The terminal did not answer the clipboard read in time. Answer its prompt and paste again.",
      "Clipboard timed out",
      "Shown when Paste image gets no answer from the terminal.",
    ],
    clipboardTooLarge: [
      "The image from your terminal is over the {limit} limit.",
      "Terminal image too large",
      "Shown when a pasted or clipboard image the terminal holds is larger than SyPi reads; {limit}.",
    ],
    remoteMissing: [
      "{path} is not on {host}, and your terminal did not send the file (that needs the Kitty clipboard protocol). Copy it over first (scp {path} {host}:) and paste the remote path.",
      "Missing over SSH",
      "Shown when a pasted image path does not exist on the machine SyPi runs on and the terminal could not send the file, over SSH; {path} and {host}.",
    ],
    tooLarge: [
      "{name} is {size}; the limit is {limit}.",
      "Too large",
      "Shown when an image is over the size limit; {name}, {size}, {limit}.",
    ],
    tooMany: [
      "A prompt takes at most {count} images.",
      "Too many",
      "Shown past the image count; {count}.",
    ],
    unsupported: [
      "{name} is not a readable image.",
      "Unsupported file",
      "Shown when a file with an image extension is not a PNG, JPEG, GIF or WebP.",
    ],
    resultName: [
      "image",
      "Result image name",
      "Name of a picture a tool returned, followed by its number.",
    ],
    emptyPrompt: [
      "Describe the attached image.",
      "Prompt for images alone",
      "The message sent when only images are attached and the box is empty.",
    ],
    blocked: [
      "Images are blocked (images.block). Remove the images or turn the setting off.",
      "Images blocked",
      "Refusal when image input is blocked.",
    ],
    noVision: [
      "{model} does not read images. Pick a model with vision (/model) or remove the images.",
      "No vision",
      "Refusal when the model takes no images; {model}.",
    ],
    undrawable: [
      "not drawn: {why}",
      "Not drawn note",
      "Added to the placeholder card of an image a graphics terminal cannot draw; {why} is the reason.",
    ],
    whyFormat: ["only PNG and JPEG are drawn", "Reason: format", "Why a GIF or WebP is not drawn."],
    whySize: ["over {limit}", "Reason: size", "Why a large image is not drawn; {limit}."],
    limitPixels: ["4 megapixels", "Pixel limit", "The area limit named in the size reason."],
    limitSide: ["4096 pixels a side", "Side limit", "The side limit named in the size reason."],
  },
);

export const IMAGES_SETTINGS = [
  imagesEnabled,
  imagesStartOpen,
  imagesMaxColumns,
  imagesMaxRows,
  imagesMaxInline,
  imagesCellRatio,
  imagesChipColumns,
  imagesChipRows,
  imagesMaxBytes,
  imagesMaxPerPrompt,
  imagesAutoResize,
  imagesResizeMaxDimension,
  imagesResizeQuality,
  imagesAttachOnPaste,
  imagesAttachMentions,
  imagesExtensions,
  imagesUnknownVision,
  imagesBlock,
  ...Object.values(IMAGES_TEXT),
  // Drawn diagrams are pictures too, so their settings register with this domain.
  ...DIAGRAMS_SETTINGS,
];

export interface ImagesConfig extends TextValues<typeof IMAGES_TEXT> {
  readonly enabled: boolean;
  readonly startOpen: boolean;
  readonly maxColumns: number;
  readonly maxRows: number;
  readonly maxInline: number;
  readonly cellRatio: number;
  readonly chipColumns: number;
  readonly chipRows: number;
  readonly maxBytes: number;
  readonly maxPerPrompt: number;
  readonly autoResize: boolean;
  readonly resizeMaxDimension: number;
  readonly resizeQuality: number;
  readonly attachOnPaste: boolean;
  readonly attachMentions: boolean;
  readonly extensions: string;
  readonly unknownVision: "send" | "refuse";
  readonly block: boolean;
}

export function imagesConfig(get: ReadSetting): ImagesConfig {
  return {
    ...textValues(IMAGES_TEXT, get),
    enabled: get(imagesEnabled),
    startOpen: get(imagesStartOpen),
    maxColumns: get(imagesMaxColumns),
    maxRows: get(imagesMaxRows),
    maxInline: get(imagesMaxInline),
    cellRatio: get(imagesCellRatio),
    chipColumns: get(imagesChipColumns),
    chipRows: get(imagesChipRows),
    maxBytes: get(imagesMaxBytes),
    maxPerPrompt: get(imagesMaxPerPrompt),
    autoResize: get(imagesAutoResize),
    resizeMaxDimension: get(imagesResizeMaxDimension),
    resizeQuality: get(imagesResizeQuality),
    attachOnPaste: get(imagesAttachOnPaste),
    attachMentions: get(imagesAttachMentions),
    extensions: get(imagesExtensions),
    unknownVision: get(imagesUnknownVision),
    block: get(imagesBlock),
  };
}
