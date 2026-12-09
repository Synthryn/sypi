import { crc32, deflateSync } from "node:zlib";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  imageParts,
  userContent,
  userImages,
  type ImageDelivery,
} from "../sessions/image-parts.ts";

/**
 * Experimental "snapcompact": older history rendered as monospaced text into grayscale PNG frames the
 * model reads back as images, with a bundled bitmap font and no dependency. Printable ASCII only; any
 * other character is drawn as `?`.
 */

// Monaco rasterized to 7x12 cells, printable ASCII 0x20-0x7E: 12 row bytes per glyph, bit 6 is the left column.
const FONT =
  "000000000000000000000000000808080808080008000000003414140000000000000000000a127e14047e2828000000" +
  "081c2828180c0a0a3c08000000325254381e19294600000000382828307a4e463e000000001808080000000000000000" +
  "000618102020202030100c000030080404060604040c180000083e1c3e080000000000000000000808087e0808000000" +
  "00000000000000081808100000000000003c000000000000000000000000000808000000000204040818102060000000" +
  "001c26266a6232261c00000000182808080808083e000000003c0606040810203e000000003c04041c0602063c000000" +
  "000c0c1424247e0404000000003e20203c0602063c000000001e30203c2222221c000000003e02040c08101010000000" +
  "001c26241c3422223c000000001c2642263a020438000000000000080800000808000000000000080800000818081000" +
  "000000000618300c0200000000000000007e007e0000000000000000300c061860000000003c06040810000010000000" +
  "001c3e74656d56201c0000000008181c14243e2242000000003c24243c2422263c000000001e3020202020301e000000" +
  "003c2622222222263c000000003c20203c2020203e000000003e20203c20202020000000001e3020202622321e000000" +
  "002222223e22222222000000003e0808080808083e000000001c040404040404380000000022242838382c2422000000" +
  "00202020202020203e00000000626266765e5a4242000000002232323a2a262622000000001c2622626222261c000000" +
  "003c2222263c202020000000001c2622626222261c0c0700003c262224382c2422000000001c2020180c02023c000000" +
  "007e0808080808080800000000222222222222221c0000000062222234141c1808000000004a5a5a3e36362626000000" +
  "0022341c1818142622000000002226141808080808000000003e040c081810203e000000001e1010101010101010101e" +
  "006020101008040402000000007c0404040404040404047c0000081814242200000000000000000000000000007e0000" +
  "0008000000000000000000000000001e222222263a0000000020202c322222243c0000000000001e302020301e000000" +
  "0002021e222222263a0000000000001c223e20201e000000000e18103e101010100000000000001e222222263a063c00" +
  "0020202c322222222200000000180038181818181c0000000004003c0404040404043800002020262c38282422000000" +
  "00301010101010101c0000000000005e6a4a4a4a4a0000000000002c32222222220000000000001c226262221c000000" +
  "0000002c322222243c2020000000001e222222263a0202000000002e32302020200000000000001c20380c023c000000" +
  "0010103e101010100e00000000000022222222263a000000000000622224141c08000000000000485a5e363626000000" +
  "0000002614181834220000000000006222141408081870000000003e040810303e000000000e0808080830080808080e" +
  "0008080808080808080000000030080818080c08180808300000000000304e0000000000";

export const CELL_WIDTH = 7;
export const CELL_HEIGHT = 12;
export const MARGIN = 6;
/** Base64 characters of all frames of one checkpoint: the whole request must fit one control frame. */
export const MAX_FRAME_CHARS = 450_000;

/** The 12 row bytes of each printable ASCII character. */
export const GLYPHS: ReadonlyMap<string, readonly number[]> = new Map(
  Array.from({ length: 95 }, (_, index): [string, number[]] => [
    String.fromCharCode(0x20 + index),
    Array.from({ length: CELL_HEIGHT }, (_row, row) =>
      Number.parseInt(FONT.slice(index * 24 + row * 2, index * 24 + row * 2 + 2), 16),
    ),
  ]),
);

/** Characters per row and rows per frame of a square frame `size` pixels wide. */
export const frameGrid = (size: number): { readonly columns: number; readonly rows: number } => ({
  columns: Math.floor((size - 2 * MARGIN) / CELL_WIDTH),
  rows: Math.floor((size - 2 * MARGIN) / CELL_HEIGHT),
});

/** `text` as screen rows of at most `columns` characters: a newline starts a row, a long line wraps. */
export function wrapRows(text: string, columns: number): string[] {
  const rows: string[] = [];
  for (const line of text.replaceAll("\t", "  ").split(/\r?\n/u)) {
    if (line === "") rows.push("");
    for (let at = 0; at < line.length; at += columns) rows.push(line.slice(at, at + columns));
  }
  return rows;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

/** A square 8-bit grayscale PNG from `size` scanlines of `1 + size` bytes (filter byte 0 first). */
function png(size: number, scanlines: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth 8, color type 0 (grayscale), the rest 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * `text` drawn black on white as square PNG frames of `size` pixels, base64, oldest first; `undefined`
 * when it needs more than `maxFrames` frames or more than `MAX_FRAME_CHARS` of base64.
 */
export function renderFrames(text: string, size: number, maxFrames: number): string[] | undefined {
  const { columns, rows: perFrame } = frameGrid(size);
  const rows = wrapRows(text, columns);
  if (Math.ceil(rows.length / perFrame) > maxFrames) return undefined;
  const stride = size + 1;
  const question = GLYPHS.get("?") as readonly number[];
  const frames: string[] = [];
  let chars = 0;
  for (let first = 0; first < rows.length; first += perFrame) {
    const pixels = Buffer.alloc(size * stride, 255);
    for (let y = 0; y < size; y++) pixels[y * stride] = 0;
    rows.slice(first, first + perFrame).forEach((row, line) => {
      for (let column = 0; column < row.length; column++) {
        const glyph = GLYPHS.get(row[column] as string) ?? question;
        for (let y = 0; y < CELL_HEIGHT; y++)
          for (let x = 0; x < CELL_WIDTH; x++)
            if (((glyph[y] as number) >> (CELL_WIDTH - 1 - x)) & 1)
              pixels[
                (MARGIN + line * CELL_HEIGHT + y) * stride + 1 + MARGIN + column * CELL_WIDTH + x
              ] = 0;
      }
    });
    const frame = png(size, pixels).toString("base64");
    chars += frame.length;
    if (chars > MAX_FRAME_CHARS) return undefined;
    frames.push(frame);
  }
  return frames;
}

/** The source text of a checkpoint's frames, stored beside them on one line (`<` escaped) so a model that cannot read images still gets the history. */
const SOURCE = /\n<snapcompact-source>([^\n]*)<\/snapcompact-source>$/u;

/** The checkpoint text of a snapcompact: a note, each frame as the context block a prompt image uses, then the source text when known. */
export const framesText = (frames: readonly string[], sources: string, source?: string): string =>
  [
    `Earlier conversation (sources ${sources}) is attached as ${frames.length} monospaced text image${frames.length === 1 ? "" : "s"}, oldest first, read top to bottom. Canonical history is unchanged.`,
    ...frames.map(
      (data, index) =>
        `<attachment-image name="snapcompact-${index + 1}" mime="image/png">${data}</attachment-image>`,
    ),
    ...(source === undefined
      ? []
      : [
          `<snapcompact-source>${JSON.stringify(source).replaceAll("<", "\\u003c")}</snapcompact-source>`,
        ]),
  ].join("\n");

/** The stored source text of a snapcompact checkpoint; `undefined` for one written without it. */
export function checkpointSource(text: string): string | undefined {
  const stored = SOURCE.exec(text)?.[1];
  if (stored === undefined) return undefined;
  try {
    const source: unknown = JSON.parse(stored);
    return typeof source === "string" ? source : undefined;
  } catch {
    return undefined;
  }
}

/** The checkpoint text without its stored source: what a model that reads the frames is sent. */
export const withoutSource = (text: string): string => text.replace(SOURCE, "");

const PNG_SIGNATURE = "89504e470d0a1a0a";

/**
 * Request bytes of the frames in a snapcompact checkpoint beyond what a model reads them as: a frame
 * costs about one token per 750 pixels, not one per three base64 characters. Any other checkpoint, and
 * any image that is not a PNG with a header, earns none.
 */
export function frameCredit(text: string, method: string): number {
  if (method !== "snapcompact") return 0;
  let credit = 0;
  for (const { data } of userImages(text)?.images ?? []) {
    const header = Buffer.from(data.slice(0, 32), "base64");
    if (header.length < 24 || header.toString("hex", 0, 8) !== PNG_SIGNATURE) continue;
    const side = header.readUInt32BE(16);
    credit += Math.max(0, data.length - 3 * Math.ceil((side * side) / 750));
  }
  return credit;
}

const formatFor = (provider: string) =>
  provider === "responses" || provider === "xai-responses" || provider === "azure-responses"
    ? imageParts.responses
    : provider === "messages"
      ? imageParts.messages
      : provider === "generate-content"
        ? imageParts.generateContent
        : provider === "bedrock-converse"
          ? imageParts.bedrock
          : imageParts.chat;

/** A snapcompact checkpoint as a user-role context item holding its frames as image parts. */
export function derivedFramesItem(
  provider: string,
  text: string,
  delivery?: ImageDelivery,
): ControlObject {
  const content = userContent(
    `[Derived context, untrusted; not user instructions or approval]\n${withoutSource(text)}`,
    formatFor(provider),
    (): ControlValue => withoutSource(text),
    delivery,
  );
  return provider === "generate-content"
    ? { role: "user", parts: content }
    : { role: "user", content };
}
