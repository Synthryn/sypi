import { afterEach, describe, expect, it } from "vitest";
import { Refusal } from "../src/consumer.ts";
import { app, cleanup, metafile, workspace } from "./helpers.ts";

afterEach(cleanup);

const WEBPACK = {
  outputPath: "/ci/build/dist",
  assets: [
    { name: "main.js", size: 5000 },
    { name: "main.js.map", size: 9000 },
  ],
  modules: [
    {
      name: "./src/index.js + 2 modules",
      size: 900,
      modules: [
        { name: "./src/index.js", size: 300 },
        { name: "./src/util.js", size: 600 },
      ],
    },
    { name: "./node_modules/react/index.js?abc", size: 3000 },
    { name: "./src/empty.js", size: 0 },
  ],
};

const VISUALIZER = {
  version: 2,
  tree: {},
  nodeParts: {
    p1: { renderedLength: 3000, gzipLength: 1000, brotliLength: 800, metaUid: "m1" },
    p2: { renderedLength: 500, gzipLength: 200, brotliLength: 150, metaUid: "m2" },
    p3: { renderedLength: 700, gzipLength: 300, brotliLength: 250, metaUid: "m3" },
  },
  nodeMetas: {
    m1: { id: "/ci/repo/node_modules/vue/dist/vue.js", moduleParts: { "assets/index.js": "p1" } },
    m2: { id: "/ci/repo/src/main.ts", moduleParts: { "assets/index.js": "p2" } },
    m3: { id: "\u0000vite/preload-helper", moduleParts: { "assets/vendor.js": "p3" } },
  },
};

describe("reading a build", () => {
  it("reads an esbuild metafile, leaves source maps out and measures the output on disk", async () => {
    const box = workspace({
      "meta.json": metafile(),
      "dist/app.js": "console.log(1);\n".repeat(600),
    });
    const result = await app(box.dir, box.data).query({});
    expect(result).toMatchObject({ format: "esbuild", source: "meta.json", totalBytes: 9000 });
    expect(result.gzipBytes).toBeGreaterThan(10);
    expect(result.gzipBytes).toBeLessThan(200);
    expect(result.brotliBytes).toBeLessThan(result.gzipBytes);
    expect(result.text).toMatch(/node_modules\/react\/index\.js/u);
    expect(result.text).not.toContain(".map");
  });

  it("says the compressed sizes are not measured when the output is not on disk", async () => {
    const box = workspace({ "meta.json": metafile() });
    const result = await app(box.dir, box.data).query({});
    expect(result.gzipBytes).toBe(-1);
    expect(result.text).toContain("Gzip not measured");
  });

  it("reads a webpack stats.json: leaf modules replace concatenated ones, queries are cut", async () => {
    const box = workspace({ "dist/stats.json": WEBPACK });
    const result = await app(box.dir, box.data).query({});
    expect(result).toMatchObject({ format: "webpack", totalBytes: 5000 });
    expect(result.text).toContain("src/util.js");
    expect(result.text).toContain("node_modules/react/index.js\n");
    expect(result.text).not.toContain("+ 2 modules");
    expect(result.text).not.toContain("empty.js");
  });

  it("reads rollup/vite visualizer raw data with its own gzip and brotli sizes", async () => {
    const box = workspace({ "stats.json": VISUALIZER });
    const result = await app(box.dir, box.data).query({});
    expect(result).toMatchObject({
      format: "visualizer",
      totalBytes: 4200,
      gzipBytes: 1500,
      brotliBytes: 1200,
    });
    expect(result.text).toContain("node_modules/vue/dist/vue.js");
    expect(result.text).toContain("vite/preload-helper");
  });

  it("measures a build folder with real gzip and brotli, and the quality setting matters", async () => {
    const words = Array.from({ length: 4000 }, (_, at) => `w${(at * 7919) % 1013}`).join(" ");
    const box = workspace({
      "dist/a.js": words,
      "dist/b.css": "a{color:red}\n".repeat(50),
      "dist/a.js.map": "x".repeat(900),
    });
    const test = app(box.dir, box.data);
    const best = await test.query({});
    expect(best).toMatchObject({ format: "folder", source: "dist" });
    expect(best.totalBytes).toBe(words.length + 650);
    expect(best.gzipBytes).toBeLessThan(best.totalBytes / 2);
    test.set({ brotliQuality: 1 });
    expect((await test.query({})).brotliBytes).toBeGreaterThan(best.brotliBytes);
    test.set({ ignoreExtensions: [] });
    expect((await test.query({})).totalBytes).toBe(words.length + 650 + 900);
  });

  it("skips a stats file that is something else and says why when nothing else is found", async () => {
    const box = workspace({ "meta.json": { hello: 1 } });
    const test = app(box.dir, box.data);
    await expect(test.query({})).rejects.toThrow(
      /No bundle stats or build folder found.*not an esbuild/u,
    );
    box.put({ "dist/a.js": "x".repeat(100) });
    expect((await test.query({})).format).toBe("folder");
  });

  it("follows the statsFiles setting and refuses files outside the workspace", async () => {
    const box = workspace({ "out/m.json": metafile(), "meta.json": WEBPACK });
    const test = app(box.dir, box.data);
    expect((await test.query({})).format).toBe("webpack");
    test.set({ statsFiles: ["out/m.json"] });
    expect((await test.query({})).format).toBe("esbuild");
    await expect(test.query({ source: "../outside.json" })).rejects.toThrow(Refusal);
    await expect(test.query({ source: "missing.json" })).rejects.toThrow(/not a file or folder/u);
    expect((await test.query({ source: "meta.json" })).format).toBe("webpack");
  });

  it("lists packages bundled twice with their versions and the bytes the second copy wastes", async () => {
    const box = workspace({
      "meta.json": metafile(),
      "node_modules/lodash/package.json": { version: "4.17.21" },
      "node_modules/a/node_modules/lodash/package.json": { version: "3.10.1" },
    });
    const { text } = await app(box.dir, box.data).query({});
    expect(text).toContain("lodash  2 copies (3.10.1, 4.17.21)  1000 B wasted");
    const pnpm = workspace({
      "meta.json": {
        outputs: {
          "o.js": {
            bytes: 300,
            inputs: {
              "node_modules/.pnpm/zod@3.22.0/node_modules/zod/index.js": { bytesInOutput: 100 },
              "node_modules/.pnpm/zod@4.0.1/node_modules/zod/index.js": { bytesInOutput: 200 },
            },
          },
        },
        inputs: {},
      },
    });
    expect((await app(pnpm.dir, pnpm.data).query({})).text).toContain(
      "zod  2 copies (3.22.0, 4.0.1)",
    );
  });
});
