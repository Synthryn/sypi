import { afterEach, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { Refusal } from "../src/consumer.ts";
import { app, cleanup, metafile, workspace } from "./helpers.ts";

afterEach(cleanup);

describe("bundle.report", () => {
  it("answers sizes, largest modules, duplicates and output files, read-only", async () => {
    const box = workspace({ "meta.json": metafile() });
    const result = await app(box.dir, box.data).query({ top: 2 });
    expect(result.text).toContain("Total 8.79 KiB");
    expect(result.text).toContain("Largest modules (2 of 5):");
    expect(result.text).toMatch(/3\.91 KiB {2}44\.4% {2}node_modules\/react\/index\.js/u);
    expect(result.text).toContain("lodash  2 copies");
    expect(result.text).toContain("dist/app.js  8.79 KiB");
    expect(result).toMatchObject({ baseline: false, overBudget: false, truncated: false });
  });

  it("compares with the baseline and reports budgets; compare false leaves the baseline out", async () => {
    const box = workspace({ "meta.json": metafile() });
    const test = app(box.dir, box.data, { budgetTotalKiB: 9 });
    expect((await test.query({})).overBudget).toBe(false);
    test.bundles.baselines.save(
      test.bundles.sources.load(configuration({ budgetTotalKiB: 9 }), undefined),
      1,
    );
    box.put({ "meta.json": metafile(2048) });
    const grown = await test.query({});
    expect(grown).toMatchObject({ baseline: true, overBudget: true });
    expect(grown.text).toContain("(+2.00 KiB)");
    expect(grown.text).toContain("src/main.ts  +2.00 KiB, now 3.17 KiB");
    expect(grown.text).toContain("OVER: Total size 10.8 KiB (budget 9.00 KiB)");
    const plain = await test.query({ compare: false });
    expect(plain.baseline).toBe(false);
    expect(plain.text).not.toContain("Changed modules");
  });

  it("refuses bad input and a turned-off report", async () => {
    const box = workspace({ "meta.json": metafile() });
    const test = app(box.dir, box.data);
    await expect(test.query({ top: 0 })).rejects.toThrow(/1 to 50/u);
    await expect(test.query({ compare: "yes" })).rejects.toThrow(/true or false/u);
    await expect(test.query({ extra: 1 })).rejects.toThrow(Refusal);
    await expect(test.query({ source: 5 })).rejects.toThrow(/Invalid source/u);
    test.set({ enabled: false });
    await expect(test.query({})).rejects.toThrow(/turned off/u);
  });

  it("keeps an answer inside one host frame", async () => {
    const inputs: Record<string, { bytesInOutput: number }> = {};
    for (let at = 0; at < 2000; at += 1)
      inputs[`${"d".repeat(120)}/${"f".repeat(100)}${at}.ts`] = { bytesInOutput: 10 };
    const box = workspace({
      "meta.json": { inputs: {}, outputs: { "dist/a.js": { bytes: 20000, inputs } } },
    });
    const result = await app(box.dir, box.data, { topModules: 50 }).query({ top: 50 });
    expect(Buffer.byteLength(JSON.stringify(result.text))).toBeLessThan(52_000);
  });
});
