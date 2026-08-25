/**
 * Process @file CLI arguments and @mentions into text content and image attachments
 */

import { access, readFile, stat } from "node:fs/promises";
import type { ImageContent } from "@synthryn/sypi-ai";
import chalk from "chalk";
import { resolve } from "node:path";
import { resolveReadPath } from "../core/tools/path-utils.ts";
import { processImage } from "../utils/image-process.ts";
import { detectSupportedImageMimeTypeFromFile } from "../utils/mime.ts";

export interface ProcessedFiles {
  text: string;
  images: ImageContent[];
}

export interface ProcessFileOptions {
  /** Whether to auto-resize images to 2000x2000 max. Default: true */
  autoResizeImages?: boolean;
}

/** Options for expanding @mentions in composer text */
export interface ExpandFileMentionsOptions extends ProcessFileOptions {
  /** Working directory used to resolve relative mention paths. Defaults to process.cwd(). */
  cwd?: string;
}

/** A single @mention found in composer text */
export interface FileMention {
  /** The mention exactly as typed, including the @ prefix and any quotes. */
  raw: string;
  /** The path inside the mention, with the @ prefix (and quotes) stripped. */
  path: string;
}

/** Why an @mention could not be pinned */
export interface FileMentionError {
  /** The mention exactly as typed (including the @ prefix). */
  mention: string;
  /** Human-readable reason the file could not be pinned. */
  message: string;
}

export type ExpandFileMentionsResult =
  | { ok: true; text: string; images: ImageContent[] }
  | { ok: false; errors: FileMentionError[] };

type FileReadResult =
  | { ok: true; text: string; images: ImageContent[] }
  | { ok: false; error: string };

/** Match @mentions at token start: bare @path or quoted @"path with spaces". */
const MENTION_PATTERN = /(^|\s)(@"[^"]*"|@[^\s"]+)/g;

/** Process @file arguments into text content and image attachments */
export async function processFileArguments(
  fileArgs: string[],
  options?: ProcessFileOptions,
): Promise<ProcessedFiles> {
  const autoResizeImages = options?.autoResizeImages ?? true;
  let text = "";
  const images: ImageContent[] = [];

  for (const fileArg of fileArgs) {
    const result = await processSingleFile(fileArg, process.cwd(), autoResizeImages);

    if (!result.ok) {
      process.stderr.write(chalk.red(`Error: ${result.error}\n`));
      process.exit(1);
    }

    text += result.text;
    images.push(...result.images);
  }

  return { text, images };
}

/**
 * Expand @mentions in composer text into pinned file context.
 * Text files are folded into `<file>` blocks prepended to the message; image
 * files become attachments. Any failing mention aborts the whole expansion so
 * the caller can block the send and surface the error.
 */
export async function expandFileMentions(
  message: string,
  options?: ExpandFileMentionsOptions,
): Promise<ExpandFileMentionsResult> {
  const mentions = extractFileMentions(message);
  if (mentions.length === 0) {
    return { ok: true, text: message, images: [] };
  }

  const cwd = options?.cwd ?? process.cwd();
  const autoResizeImages = options?.autoResizeImages ?? true;
  const blocks: string[] = [];
  const images: ImageContent[] = [];

  for (const mention of mentions) {
    const result = await processSingleFile(mention.path, cwd, autoResizeImages);

    if (!result.ok) {
      return { ok: false, errors: [{ mention: mention.raw, message: result.error }] };
    }

    if (result.text) {
      blocks.push(result.text);
    }
    images.push(...result.images);
  }

  return { ok: true, text: `${blocks.join("")}${message}`, images };
}

/** Extract @mentions from composer text (bare @path or quoted @"path with spaces"). */
export function extractFileMentions(message: string): FileMention[] {
  const mentions: FileMention[] = [];

  for (const match of message.matchAll(MENTION_PATTERN)) {
    const raw = match[2];
    if (raw === undefined) continue;
    mentions.push({ raw, path: stripMentionPrefix(raw) });
  }

  return mentions;
}

function stripMentionPrefix(raw: string): string {
  if (raw.startsWith('@"') && raw.endsWith('"')) {
    return raw.slice(2, -1);
  }
  return raw.slice(1);
}

/** Read one @file into a text block and/or image attachment without process exit. */
async function processSingleFile(
  filePath: string,
  cwd: string,
  autoResizeImages: boolean,
): Promise<FileReadResult> {
  // Expand and resolve path (handles ~ expansion and macOS screenshot Unicode spaces)
  const absolutePath = resolve(resolveReadPath(filePath, cwd));

  // Check if file exists
  try {
    await access(absolutePath);
  } catch {
    return { ok: false, error: `File not found: ${absolutePath}` };
  }

  // Check if file is empty
  const stats = await stat(absolutePath);
  if (stats.size === 0) {
    return { ok: true, text: "", images: [] };
  }

  const mimeType = await detectSupportedImageMimeTypeFromFile(absolutePath);

  if (mimeType) {
    // Handle image file
    const content = await readFile(absolutePath);
    const processed = await processImage(content, mimeType, { autoResizeImages });

    if (!processed.ok) {
      return {
        ok: true,
        text: `<file name="${absolutePath}">${processed.message}</file>\n`,
        images: [],
      };
    }

    const attachment: ImageContent = {
      type: "image",
      mimeType: processed.mimeType,
      data: processed.data,
    };

    // Add text reference to image with optional processing hints
    const hints = processed.hints.length > 0 ? processed.hints.join("\n") : "";
    return {
      ok: true,
      text: `<file name="${absolutePath}">${hints}</file>\n`,
      images: [attachment],
    };
  }

  // Handle text file
  try {
    const content = await readFile(absolutePath, "utf-8");
    return { ok: true, text: `<file name="${absolutePath}">\n${content}\n</file>\n`, images: [] };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Could not read file ${absolutePath}: ${message}` };
  }
}
