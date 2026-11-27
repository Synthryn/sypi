import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { configuration, SETUP } from "../src/config.ts";
import { ensureFolder, saveNew, sniff, stemOf } from "../src/images.ts";
import { writeMultipart } from "../src/multipart.ts";

const generations = { destinationId: "images", destinationRevision: "r1" };

it("settings default sensibly, reject unknown keys and refuse a folder outside the workspace", () => {
  expect(() => configuration(null)).toThrow(SETUP);
  expect(configuration({ generations })).toMatchObject({
    model: "gpt-image-1",
    size: "1024x1024",
    folder: "generated-images",
    responseFormat: "b64_json",
    edits: undefined,
  });
  for (const bad of [
    { generations, extra: 1 },
    { generations, folder: "../out" },
    { generations, folder: "/tmp/out" },
    { generations, folder: "a//b" },
    { generations, size: "big" },
    { generations, responseFormat: "url" },
    { generations: { destinationId: "images" } },
  ])
    expect(() => configuration(bad)).toThrow("Invalid image-gen configuration");
  expect(configuration({ generations, folder: "art/ai", size: "auto" })).toMatchObject({
    folder: "art/ai",
    size: "auto",
  });
});

it("names files from the prompt, never overwrites and keeps the folder inside the workspace", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-image-units-")));
  try {
    const workspace = join(root, "ws");
    mkdirSync(workspace);
    const folder = ensureFolder(workspace, "pics/ai");
    expect(folder).toBe(join(workspace, "pics", "ai"));
    const first = saveNew(folder, stemOf("A red fox!!"), "png", Buffer.from("one"));
    const second = saveNew(folder, stemOf("A red fox!!"), "png", Buffer.from("two"));
    expect([first, second].map((path) => path.slice(folder.length + 1))).toEqual([
      "a-red-fox.png",
      "a-red-fox-2.png",
    ]);
    expect(readFileSync(first, "utf8")).toBe("one");
    expect(stemOf("???")).toBe("image");
    expect(stemOf("x".repeat(100))).toHaveLength(40);
    symlinkSync(root, join(workspace, "escape"));
    expect(() => ensureFolder(workspace, "escape")).toThrow("leaves the workspace");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("recognises pictures by signature and builds a multipart body with the file intact", () => {
  expect(sniff(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]))).toBe("png");
  expect(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
  expect(sniff(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
  expect(sniff(Buffer.from("<html>"))).toBeUndefined();
  const root = mkdtempSync(join(tmpdir(), "sypi-image-multipart-"));
  try {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 13, 10]);
    const path = join(root, "body");
    const { contentType } = writeMultipart(
      path,
      { prompt: "blue" },
      { name: "image", filename: 'a"b.png', type: "image/png", bytes },
    );
    const body = readFileSync(path);
    const boundary = contentType.split("boundary=")[1] ?? "";
    expect(body.toString("latin1")).toContain(`--${boundary}--\r\n`);
    expect(body.toString("latin1")).toContain('name="prompt"\r\n\r\nblue');
    expect(body.toString("latin1")).toContain('filename="a_b.png"');
    expect(body.includes(bytes)).toBe(true);
    expect(() =>
      writeMultipart(path, {}, { name: "image", filename: "x", type: "t", bytes }),
    ).toThrow("EEXIST");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
