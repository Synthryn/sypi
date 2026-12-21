import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { openPdf, PdfError } from "./pdf.ts";

const run = promisify(execFile);

export const PDF_PAGE_IMAGES = ["off", "auto", "always"] as const;
export type PdfPageImages = (typeof PDF_PAGE_IMAGES)[number];

export interface PdfOptions {
  readonly pageImages: PdfPageImages;
  /** Most page images one read returns. */
  readonly maxImagePages: number;
  /** Page image size as a percentage of 72 dpi. */
  readonly imageScale: number;
}

let options: PdfOptions = { pageImages: "auto", maxImagePages: 4, imageScale: 150 };

/** The PDF choices a read uses; set once at start. */
export function setPdfOptions(next: Partial<PdfOptions>): void {
  options = { ...options, ...next };
}

/** Pages read when the path names no pages, and the most one read returns. */
const DEFAULT_PAGES = 10;
const MAX_PAGES = 50;
const TEXT_CHARS = 16_000;
/** A page with fewer characters of text than this is taken to be a scan. */
const SCANNED_CHARS = 1;

export interface PdfPageImage {
  readonly page: number;
  readonly mimeType: "image/png";
  /** Base64 PNG bytes. */
  readonly data: string;
}

export interface PdfRead {
  /** Pages in the file. */
  readonly pages: number;
  /** The pages whose text is in `text`. */
  readonly shown: readonly number[];
  readonly text: string;
  readonly truncated: boolean;
  readonly meta: Readonly<Record<string, string>>;
  readonly images: readonly PdfPageImage[];
  /** Why page images were not (all) attached, when they were wanted. */
  readonly imageNote?: string;
}

/** A selector's page list (`:3`, `:2-4`, `:5-`, `:-2` for the last two, comma lists) over `count` pages. */
export function selectPages(
  parts: readonly ({ from: number; to: number | null } | { tail: number })[],
  count: number,
): number[] {
  const wanted = new Set<number>();
  for (const part of parts) {
    const from = "tail" in part ? Math.max(1, count - part.tail + 1) : part.from;
    const to = "tail" in part ? count : (part.to ?? count);
    for (let page = from; page <= Math.min(to, count); page++) wanted.add(page);
  }
  if (wanted.size === 0) throw new PdfError(`The PDF has ${count} pages; none of those exist`);
  return [...wanted].toSorted((a, b) => a - b);
}

/** One page as PNG bytes through `pdftoppm` (poppler); undefined when the tool is missing or fails. */
async function renderPage(file: string, page: number, dpi: number): Promise<Buffer | undefined> {
  const dir = await mkdtemp(join(tmpdir(), "sypi-pdf-"));
  try {
    await run(
      "pdftoppm",
      [
        "-png",
        "-singlefile",
        "-r",
        String(dpi),
        "-f",
        String(page),
        "-l",
        String(page),
        file,
        join(dir, "p"),
      ],
      { timeout: 30_000 },
    );
    return await readFile(join(dir, "p.png"));
  } catch {
    return undefined;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The text of the wanted pages (the first ten when `parts` is undefined), and per `pdf.pageImages` the
 * pages as PNG images: none, only scanned pages (no text layer), or the first `pdf.maxImagePages`.
 * The images share `imageBudget` raw bytes with the text.
 */
export async function readPdf(
  file: string,
  bytes: Buffer,
  parts: Parameters<typeof selectPages>[0] | undefined,
  imageBudget: number,
): Promise<PdfRead> {
  const pdf = openPdf(bytes);
  const total = pdf.pages.length;
  const all = selectPages(parts ?? [{ from: 1, to: DEFAULT_PAGES }], total);
  const shown = all.slice(0, MAX_PAGES);
  const texts = shown.map((page) => pdf.text(page - 1));
  const joined = shown
    .map((page, i) => `--- page ${page} ---\n${texts[i] || "(no extractable text)"}`)
    .join("\n\n");
  const text = joined.slice(0, TEXT_CHARS);
  const truncated =
    joined.length > TEXT_CHARS ||
    all.length > shown.length ||
    (parts === undefined && total > shown.length);
  const meta = Object.fromEntries([["PDF version", pdf.version], ...pdf.info]);

  const wanted =
    options.pageImages === "off"
      ? []
      : shown
          .filter(
            (_, i) =>
              options.pageImages === "always" || (texts[i] ?? "").trim().length < SCANNED_CHARS,
          )
          .slice(0, options.maxImagePages);
  const images: PdfPageImage[] = [];
  let note: string | undefined;
  let left = imageBudget - Buffer.byteLength(text);
  for (const page of wanted) {
    let png = await renderPage(file, page, Math.round((72 * options.imageScale) / 100));
    if (png === undefined) {
      note = "page images unavailable: pdftoppm (poppler) is not installed or failed";
      break;
    }
    // One retry at half size before a page is left out for not fitting.
    if (png.length > left)
      png = await renderPage(file, page, Math.round((36 * options.imageScale) / 100));
    if (png === undefined || png.length > left) {
      note = `page ${page} and later left out: images exceed the ${imageBudget}-byte limit (read.imageMaxBytes)`;
      break;
    }
    left -= png.length;
    images.push({ page, mimeType: "image/png", data: png.toString("base64") });
  }
  return {
    pages: total,
    shown,
    text,
    truncated,
    meta,
    images,
    ...(note === undefined ? {} : { imageNote: note }),
  };
}

export { PdfError };
