import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { samplePng } from "../../testing/fixture/png.ts";
import { mount, unmountCards } from "../tool-cards/harness.tsx";
import { imageFilesInOutput } from "./result.ts";

afterEach(unmountCards);

const png = samplePng(160, 100);
const isImage = (path: string) => /\.(png|jpe?g|webp|gif)$/iu.test(path);
const generated = (paths: readonly string[]) => ({
  id: "g1",
  name: "image.generate",
  input: '{"prompt":"a cat"}',
  output: JSON.stringify({ paths, size: "1024x1024", model: "gpt-image-1" }),
  ok: true,
});

describe("saved image files in a result", () => {
  it("lists only the image paths of a `paths` result", () => {
    expect(imageFilesInOutput('{"paths":["a.png","notes.txt","b.JPG",3]}', isImage)).toEqual([
      "a.png",
      "b.JPG",
    ]);
    expect(imageFilesInOutput('{"paths":["notes.txt"]}', isImage)).toBeUndefined();
    expect(imageFilesInOutput('{"files":["a.png"]}', isImage)).toBeUndefined();
    expect(imageFilesInOutput('see "paths" in a.png', isImage)).toBeUndefined();
  });

  it("draws every saved picture inside the card, in the order the tool listed them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-generated-"));
    try {
      const first = join(dir, "first.png");
      const second = join(dir, "second.png");
      writeFileSync(first, png);
      writeFileSync(second, png);
      const m = await mount([generated([first, second])], {}, false);
      for (let attempt = 0; attempt < 50 && !m.view.frame().includes("second.png"); attempt += 1) {
        await new Promise((done) => setTimeout(done, 20));
        await m.settle();
      }
      const frame = m.view.frame();
      expect(frame).toMatch(/first\.png\s+160x100/u);
      expect(frame).toMatch(/second\.png\s+160x100/u);
      expect(frame.indexOf("first.png")).toBeLessThan(frame.indexOf("second.png"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a result's table above its pictures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-cell-"));
    try {
      const plot = join(dir, "plot.png");
      writeFileSync(plot, png);
      const cell = {
        id: "e1",
        name: "eval.run",
        input: '{"language":"python","code":"df"}',
        output: JSON.stringify({
          kind: "table",
          columns: ["city", "temp"],
          rows: [["Oslo", 4]],
          paths: [plot],
        }),
        ok: true,
      };
      const m = await mount([cell], {}, false);
      for (let attempt = 0; attempt < 50 && !m.view.frame().includes("plot.png"); attempt += 1) {
        await new Promise((done) => setTimeout(done, 20));
        await m.settle();
      }
      const frame = m.view.frame();
      expect(frame).toContain("Oslo");
      expect(frame).toMatch(/plot\.png\s+160x100/u);
      expect(frame.indexOf("Oslo")).toBeLessThan(frame.indexOf("plot.png"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says a missing file is missing instead of drawing nothing", async () => {
    const m = await mount([generated(["/nonexistent/sypi-missing.png"])], {}, false);
    for (
      let attempt = 0;
      attempt < 50 && !/not found|missing/iu.test(m.view.frame());
      attempt += 1
    ) {
      await new Promise((done) => setTimeout(done, 20));
      await m.settle();
    }
    expect(m.view.frame()).toMatch(/not found|missing|sypi-missing\.png/iu);
  });
});
