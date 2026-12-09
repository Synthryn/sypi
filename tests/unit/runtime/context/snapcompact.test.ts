import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { userImages } from "../../../../packages/runtime/src/sessions/image-parts.ts";
import {
  CELL_HEIGHT,
  CELL_WIDTH,
  GLYPHS,
  MARGIN,
  derivedFramesItem,
  frameCredit,
  frameGrid,
  framesText,
  renderFrames,
  wrapRows,
} from "../../../../packages/runtime/src/context/snapcompact.ts";

/** Reads a frame back by matching each cell against the glyph table: the stand-in for a vision model. */
function readFrame(base64: string): string[] {
  const png = Buffer.from(base64, "base64");
  const size = png.readUInt32BE(16);
  let at = 8;
  const data: Buffer[] = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const pixels = inflateSync(Buffer.concat(data));
  const { columns, rows } = frameGrid(size);
  const lines: string[] = [];
  for (let line = 0; line < rows; line++) {
    let text = "";
    for (let column = 0; column < columns; column++) {
      const cell = Array.from({ length: CELL_HEIGHT }, (_y, y) => {
        let bits = 0;
        for (let x = 0; x < CELL_WIDTH; x++)
          bits =
            (bits << 1) |
            (pixels[
              (MARGIN + line * CELL_HEIGHT + y) * (size + 1) + 1 + MARGIN + column * CELL_WIDTH + x
            ] === 0
              ? 1
              : 0);
        return bits;
      });
      text +=
        [...GLYPHS].find(([, glyph]) => glyph.every((row, y) => row === cell[y]))?.[0] ?? "\uFFFD";
    }
    lines.push(text.trimEnd());
  }
  return lines;
}

const facts = Array.from(
  { length: 120 },
  (_, i) =>
    `Fact ${i}: file src/mod${i}.ts exports fn_${i * 7}() returning "ok-${(i * 7919) % 10007}" {a:[1,2]} #${i}`,
);

it("recovers every stated fact from the rendered frames, in order", () => {
  const text = facts.join("\n");
  const frames = renderFrames(text, 768, 6);
  expect(frames).toBeDefined();
  const lines = (frames as string[]).flatMap(readFrame);
  const recovered = lines.join("\n");
  expect(facts.filter((fact) => recovered.includes(fact))).toHaveLength(facts.length);
  expect(lines.filter((line) => line.includes("\uFFFD"))).toEqual([]);
});

it("keeps long lines whole by wrapping and draws non-ASCII as a question mark", () => {
  const { columns } = frameGrid(512);
  const long = "x".repeat(columns * 2 + 5);
  expect(wrapRows(long, columns).map((row) => row.length)).toEqual([columns, columns, 5]);
  const frames = renderFrames("caf\u00e9 \u4e2d", 512, 1) as string[];
  expect(readFrame(frames[0] as string)[0]).toBe("caf? ?");
});

it("refuses text that needs more frames or bytes than allowed", () => {
  const { rows } = frameGrid(512);
  const lines = Array.from({ length: rows * 2 }, () => "a").join("\n");
  expect(renderFrames(lines, 512, 1)).toBeUndefined();
  expect(renderFrames(lines, 512, 2)).toHaveLength(2);
  // Dense pseudo-random text barely compresses: within the frame count, the byte cap still stops it.
  const big = frameGrid(2048);
  let seed = 1;
  const noise = Array.from({ length: big.rows * 8 }, () =>
    Array.from({ length: big.columns }, () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return String.fromCharCode(33 + (seed % 94));
    }).join(""),
  ).join("\n");
  expect(renderFrames(noise, 2048, 8)).toBeUndefined();
});

it("labels the frames as a prompt image block set and gives them user role", () => {
  const frames = renderFrames("hello", 256, 1) as string[];
  const text = framesText(frames, "1, 2");
  const split = userImages(text);
  expect(split?.images).toHaveLength(1);
  expect(split?.images[0]?.mimeType).toBe("image/png");
  const item = derivedFramesItem("messages", text);
  expect(item["role"]).toBe("user");
  expect(JSON.stringify(item)).toContain('"type":"image"');
  expect(derivedFramesItem("messages", text, { withhold: true })).not.toHaveProperty(
    "content.1.source",
  );
  expect(frameCredit(text, "snapcompact")).toBeGreaterThan(0);
  expect(frameCredit("no images", "snapcompact")).toBe(0);
});
