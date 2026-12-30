import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { eventually } from "../../../../helpers/eventually.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { mount, toggle, unmountCards } from "../tool-cards/harness.tsx";
import { fitBox } from "../../../../../apps/sypi/src/features/images/view.tsx";

afterEach(unmountCards);

const png = samplePng(160, 100);
const shot = JSON.stringify([
  { type: "text", text: "login page" },
  { type: "image", data: png.toString("base64"), mimeType: "image/png" },
]);
const tool = {
  id: "t1",
  name: "mcp__browser__screenshot",
  input: "screenshot login",
  output: shot,
  ok: true,
};

async function open(
  tools: Parameters<typeof mount>[0],
  settings: Parameters<typeof mount>[1] = {},
  graphics = false,
) {
  return mount(tools, settings, graphics);
}

/** The drawn picture's box, by the name a screen reader gets; the placeholder card has none. */
const picture = (m: Awaited<ReturnType<typeof mount>>) =>
  m.view.screen.queryByRole("region", { name: "image 1" });

/** Rows from the text above the picture to the caption under it: grows with the box. */
const boxRows = (m: Awaited<ReturnType<typeof mount>>): number =>
  (m.view.screen.getByText(/160x100/u).row ?? 0) - (m.view.screen.getByText("login page").row ?? 0);

describe("image tool results", () => {
  it("draw an image node on a graphics route and a placeholder card on the cell route", async () => {
    const drawn = await open([tool], {}, true);
    expect(picture(drawn)).not.toBeNull();
    expect(drawn.view.screen.queryByRole("button", { name: "open" })).toBeNull();
    expect(drawn.view.frame()).toContain("login page");
    await unmountCards();

    const cell = await open([tool], {}, false);
    expect(picture(cell)).toBeNull();
    expect(cell.view.frame()).toMatch(/image 1\s+\d+x\d+\s+29\.\d KiB/u);
    expect(cell.view.frame()).toContain("160x100");
    expect(cell.view.screen.queryByRole("button", { name: "open" })).not.toBeNull();
  });

  it("still draws inline images in zen mode, and boxes the placeholder in ASCII mode", async () => {
    const zenKitty = await open([tool], { ui: { mode: "zen" } }, true);
    expect(picture(zenKitty)).not.toBeNull();
    expect(zenKitty.view.screen.queryByRole("button", { name: "open" })).toBeNull();
    await unmountCards();

    const asciiFallback = await open([tool], { appearance: { ascii: true } }, false);
    const frame = asciiFallback.view.frame();
    expect(frame).toMatch(/image 1\s+\d+x\d+\s+29\.\d KiB/u);
    expect(frame).toContain("+---");
    expect(frame).toContain("|");
  });

  it("follow the settings: size limits, the off switch and the card's wording", async () => {
    const wide = await open([tool], {}, true);
    const tall = boxRows(wide);
    await unmountCards();
    const narrow = await open([tool], { images: { maxColumns: 16 } }, true);
    expect(boxRows(narrow)).toBeLessThan(tall);
    await unmountCards();
    const short = await open([tool], { images: { maxRows: 4 } }, true);
    expect(boxRows(short)).toBeLessThan(tall);
    await unmountCards();

    const off = await open([tool], { images: { enabled: false } }, true);
    expect(picture(off)).toBeNull();
    expect(off.view.screen.queryByRole("button", { name: "open" })).not.toBeNull();
    await unmountCards();

    const worded = await open(
      [tool],
      { images: { placeholder: "picture {name} ({width} by {height})", openLabel: "view" } },
      false,
    );
    expect(worded.view.frame()).toContain("picture image 1 (160 by 100)");
    expect(worded.view.screen.queryByRole("button", { name: "view" })).not.toBeNull();
  });

  it("write the image's name, size and weight under a drawn picture, in the caption's words", async () => {
    const drawn = await open([tool], {}, true);
    expect(drawn.view.frame()).toMatch(/image 1\s+160x100\s+29\.\d\sKiB/u);
    await unmountCards();
    const worded = await open([tool], { images: { caption: "pic: {name}" } }, true);
    expect(worded.view.frame()).toContain("pic: image 1");
    await unmountCards();
    const hidden = await open([tool], { images: { caption: "" } }, true);
    expect(hidden.view.frame()).toContain("login page");
    expect(hidden.view.frame()).not.toMatch(/160x100/u);
  });

  it("never leaves a size's unit alone on a caption's last row", async () => {
    for (const columns of [14, 16, 18, 20, 22, 24, 26, 28]) {
      const m = await mount([tool], {}, true, undefined, columns);
      const rows = m.view
        .frame()
        .split("\n")
        .map((row) => row.trim());
      expect(rows.some((row) => row.includes("image 1"))).toBe(true);
      expect(rows).not.toContain("KiB");
      await unmountCards();
    }
  });

  it("maxInline draws only the first pictures of one result and cards for the rest", async () => {
    const image = { type: "image", data: png.toString("base64"), mimeType: "image/png" };
    const output = JSON.stringify([image, image]);
    const all = await open([{ ...tool, output }], {}, true);
    expect(all.view.screen.queryByRole("button", { name: "open" })).toBeNull();
    await unmountCards();
    const capped = await open([{ ...tool, output }], { images: { maxInline: 1 } }, true);
    expect(picture(capped)).not.toBeNull(); // the first is still drawn
    expect(capped.view.screen.queryByRole("button", { name: "open" })).not.toBeNull();
  });

  it("a picture a graphics terminal cannot draw falls back to the card with the reason", async () => {
    const gif = Buffer.from("GIF89a\u0010\u0000\u0010\u0000", "latin1").toString("base64");
    const output = JSON.stringify([{ type: "image", data: gif, mimeType: "image/gif" }]);
    const m = await open([{ ...tool, output }], {}, true);
    expect(picture(m)).toBeNull();
    expect(m.view.frame()).toContain("not drawn: only PNG and JPEG are drawn");
  });

  it("read of an image file draws that file; data addresses in plain output draw too", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-read-"));
    try {
      const path = join(dir, "logo.png");
      writeFileSync(path, png);
      const read = await open(
        [{ id: "r1", name: "read", input: `read ${path}`, output: "binary", ok: true }],
        {},
        false,
      );
      await eventually(async () => {
        await read.settle();
        expect(read.view.frame()).toContain("logo.png");
      });
      expect(read.view.frame()).toMatch(/logo\.png\s+\d+x\d+\s+29\.\d KiB/u);
      expect(read.view.frame()).toContain("160x100");
      await unmountCards();

      const url = `data:image/png;base64,${png.toString("base64")}`;
      const inline = await open(
        [{ ...tool, name: "browser", output: `captured ${url}` }],
        {},
        false,
      );
      expect(inline.view.frame()).toMatch(/image 1\s+\d+x\d+\s+29\.\d KiB/u);
      expect(inline.view.frame()).toContain("160x100");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("other output stays a text body", async () => {
    const m = await open(
      [{ ...tool, output: "no pictures here, just an image of text" }],
      {},
      true,
    );
    await toggle(m, /screenshot/);
    expect(m.view.frame()).toContain("no pictures here");
    expect(picture(m)).toBeNull();
  });
});

describe("fitBox", () => {
  const limits = { columns: 48, rows: 16, ratio: 2 };

  it("keeps the aspect, within both limits", () => {
    expect(fitBox({ width: 160, height: 100 }, limits)).toEqual({ columns: 48, rows: 15 });
    expect(fitBox({ width: 100, height: 400 }, limits)).toEqual({ columns: 8, rows: 16 });
    expect(fitBox({ width: 160, height: 100 }, { ...limits, ratio: 1 })).toEqual({
      columns: 26,
      rows: 16,
    });
  });

  it("uses the whole box when the size is unknown", () => {
    expect(fitBox({}, limits)).toEqual({ columns: 48, rows: 16 });
  });
});

describe("image cards start open", () => {
  it("opens a collapsed kind when it returned a picture, unless the setting says not to", async () => {
    const started = await mount([tool], {}, false);
    expect(started.view.frame()).toMatch(/image 1\s+\d+x\d+\s+29\.\d KiB/u);
    await unmountCards();
    const shut = await mount([tool], { images: { startOpen: false } }, false);
    expect(shut.view.frame()).toContain("screenshot");
    expect(shut.view.frame()).not.toMatch(/160x100/u);
  });
});
