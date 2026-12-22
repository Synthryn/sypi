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

describe("images read through the terminal", () => {
  it("are read up to less than local files, which need no transfer", async () => {
    const limits: number[] = [];
    const made = createImageIntake({
      config: createStore(testConfig({ images: { autoResize: true } })),
      source: {
        read: (_path, maxBytes) => {
          limits.push(maxBytes);
          return Promise.resolve({ ok: false, reason: "missing" });
        },
      },
      remoteHost: () => "devbox",
    });
    const receive = (_pasted: string, maxBytes: number) => {
      limits.push(maxBytes);
      return Promise.resolve({ ok: true as const, source: "clipboard" as const, files: [] });
    };
    await made.load("/tmp/a.png", "/tmp");
    await made.pasteClipboard("s", receive);
    await made.paste("s", "/tmp", "/Users/me/a.png", receive);
    expect(limits).toEqual([25_000_000, 8 * 1024 * 1024, 8 * 1024 * 1024]);
  });

  it("an image the terminal finds too large is not called an empty clipboard", async () => {
    const { made } = intake({ autoResize: true }, undefined);
    const said = await made.pasteClipboard("s", () =>
      Promise.resolve({ ok: false, code: "SYTUI_CLIPBOARD_TOO_LARGE", message: "too large" }),
    );
    expect(said).toBe("The image from your terminal is over the 8.0 MiB limit.");
  });

  it("a too-large drop over SSH says so instead of claiming nothing was sent", async () => {
    const made = createImageIntake({
      config: createStore(testConfig({ images: { autoResize: true } })),
      source: noFiles,
      remoteHost: () => "devbox",
    });
    const outcome = await made.paste("s", "/tmp", "/Users/me/a.png", () =>
      Promise.resolve({ ok: false, code: "SYTUI_CLIPBOARD_TOO_LARGE", message: "too large" }),
    );
    expect(outcome?.notice).toBe("The image from your terminal is over the 8.0 MiB limit.");
  });

  it("a local file over the read limit is told that limit", async () => {
    const made = createImageIntake({
      config: createStore(testConfig({ images: { autoResize: true } })),
      source: {
        read: () => Promise.resolve({ ok: false, reason: "too-large", size: 30 * 1024 * 1024 }),
      },
    });
    const loaded = await made.load("/tmp/a.png", "/tmp");
    expect(loaded).toEqual({ ok: false, reason: "a.png is 30.0 MiB; the limit is 23.8 MiB." });
  });
});
