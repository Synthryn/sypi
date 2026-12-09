import { describe, expect, it } from "vitest";
import {
  createImageIntake,
  type ImageSource,
} from "../../../../../apps/sypi/src/features/images/intake.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

const noFiles: ImageSource = { read: () => Promise.resolve({ ok: false, reason: "missing" }) };

function intake(images: Record<string, unknown>, shrunk: Buffer | undefined) {
  const calls: { side: number; quality: number }[] = [];
  const made = createImageIntake({
    config: createStore(testConfig({ images })),
    source: noFiles,
    shrink: (_bytes, side, quality) => {
      calls.push({ side, quality });
      return Promise.resolve(shrunk);
    },
  });
  return { made, calls };
}

describe("shrinking attached images", () => {
  it("caps the longest side and keeps the shrunk copy", async () => {
    const { made, calls } = intake(
      { autoResize: true, resizeMaxDimension: 100, resizeQuality: 60 },
      samplePng(100, 60),
    );
    const loaded = await made.attachBytes("s", "wide.png", samplePng(400, 240));
    expect(calls).toEqual([{ side: 100, quality: 60 }]);
    expect(loaded).toMatchObject({ ok: true, image: { name: "wide.jpg", width: 100, height: 60 } });
  });

  it("leaves an image inside the caps alone", async () => {
    const { made, calls } = intake({ autoResize: true, resizeMaxDimension: 500 }, samplePng(8, 8));
    const loaded = await made.attachBytes("s", "small.png", samplePng(40, 30));
    expect(calls).toEqual([]);
    expect(loaded).toMatchObject({ ok: true, image: { name: "small.png", width: 40 } });
  });

  it("does nothing while the setting is off, so an oversize file is refused", async () => {
    const { made, calls } = intake({ autoResize: false, maxBytes: 2000 }, samplePng(8, 8));
    const loaded = await made.attachBytes("s", "big.png", samplePng(160, 100));
    expect(calls).toEqual([]);
    expect(loaded.ok).toBe(false);
  });

  it("an image the shrinker cannot reduce is still refused when over the file limit", async () => {
    const { made } = intake({ autoResize: true, maxBytes: 2000 }, undefined);
    const loaded = await made.attachBytes("s", "big.png", samplePng(160, 100));
    expect(loaded).toMatchObject({ ok: false, reason: expect.stringContaining("big.png") });
  });

  it("a file over the limit but within the caps shrinks at its own size", async () => {
    const { made, calls } = intake(
      { autoResize: true, maxBytes: 20_000, resizeMaxDimension: 1000 },
      samplePng(20, 12),
    );
    await made.attachBytes("s", "heavy.png", samplePng(160, 100));
    expect(calls[0]?.side).toBe(160);
  });
});
