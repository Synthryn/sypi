import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_DRAWN,
  app,
  byId,
  cleanup,
  flat,
  metafile,
  NO_DRAWN,
  scope,
  str,
  textOf,
  workspace,
  type Node,
} from "./helpers.ts";
import { decode } from "./png.ts";

afterEach(cleanup);

const open = async (test: ReturnType<typeof app>, words = "") => {
  await test.view.command("occ", scope, words);
  return flat(test.panel()?.root.children);
};
const act = (test: ReturnType<typeof app>, nodeId: string, value: object) =>
  test.view.action({ occurrenceId: "occ", scope, nodeId, value } as never);
const badges = (nodes: Node[]) =>
  (byId(nodes, "summary") as unknown as { items: { label: string; tone: string }[] }).items;
const table = (nodes: Node[], id: string) =>
  (byId(nodes, id) as unknown as { rows: string[][] }).rows;
const picture = (nodes: Node[]) => {
  const path = str(byId(nodes, "image")?.["path"]);
  return existsSync(path) ? decode(readFileSync(path)) : undefined;
};
/** Whether any pixel of the picture is exactly `hex`. */
function has(image: NonNullable<ReturnType<typeof picture>>, hex: string): boolean {
  const want = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  for (let y = 0; y < image.height; y += 1)
    for (let x = 0; x < image.width; x += 1) {
      const [r, g, b] = image.pixel(x, y);
      if (r === want[0] && g === want[1] && b === want[2]) return true;
    }
  return false;
}
const FILES = { "meta.json": metafile(), "dist/app.js": "console.log(1);\n".repeat(600) };

describe("the /bundle panel", () => {
  it("shows sizes, the treemap, the largest modules, duplicates and the output files", async () => {
    const box = workspace(FILES);
    const test = app(box.dir, box.data);
    const nodes = await open(test);
    expect(badges(nodes).map((item) => item.label)).toEqual(
      expect.arrayContaining([
        "esbuild",
        expect.stringMatching(/^Total 8\.79 KiB/u),
        expect.stringMatching(/^Gzip /u),
      ]),
    );
    const image = picture(nodes);
    expect(image?.width).toBe(880);
    expect(str(byId(nodes, "image")?.["path"]).startsWith(join(box.data, "treemap"))).toBe(true);
    expect(table(nodes, "largest-table")[0]?.slice(0, 3)).toEqual([
      "node_modules/react/index.js",
      "3.91 KiB",
      "44.4%",
    ]);
    expect(table(nodes, "duplicates-table")[0]?.slice(0, 2)).toEqual(["lodash", "2"]);
    expect(table(nodes, "files-table")[0]?.[0]).toBe("dist/app.js");
    expect(byId(nodes, "no-baseline")).toBeDefined();
    expect(test.panel()?.requiredInteractions).toEqual(
      expect.arrayContaining(["image", "table", "badges", "input", "button"]),
    );
  });

  it("saves a baseline and then shows what grew, flagged against the growth limit", async () => {
    const box = workspace(FILES);
    const test = app(box.dir, box.data);
    await open(test, "baseline");
    expect(existsSync(join(box.data, "baseline", "baseline.json"))).toBe(true);
    let nodes = flat(test.panel()?.root.children);
    expect(byId(nodes, "notice")?.["text"]).toContain("Baseline saved: 8.79 KiB from meta.json");
    expect(textOf(nodes, "changes-none")).toBe("No module changed size.");
    box.put({ "meta.json": metafile(600) });
    nodes = await open(test);
    expect(table(nodes, "changes-table")[0]).toEqual([
      "src/main.ts",
      "1.17 KiB",
      "1.76 KiB",
      "+600 B",
    ]);
    expect(badges(nodes).find((item) => item.label.includes("vs baseline"))).toMatchObject({
      label: "+6.7% vs baseline",
      tone: "danger",
    });
    expect(textOf(nodes, "budget-lines")).toContain(
      "OVER: Growth since the baseline +6.7% (limit +5%)",
    );
    test.set({ maxGrowthPercent: 10 });
    nodes = await open(test);
    expect(textOf(nodes, "budget-lines")).toContain("ok: Growth since the baseline");
    expect(badges(nodes).find((item) => item.label.includes("vs baseline"))?.tone).toBe("warning");
    test.set({ maxGrowthPercent: 0 });
    expect(byId(await open(test), "budgets")).toBeUndefined();
  });

  it("checks the budgets: total, gzip, brotli and one module", async () => {
    const box = workspace(FILES);
    const test = app(box.dir, box.data, {
      budgetTotalKiB: 8,
      budgetModuleKiB: 3,
      budgetGzipKiB: 5,
    });
    const lines = textOf(await open(test), "budget-lines");
    expect(lines).toContain("OVER: Total size 8.79 KiB (budget 8.00 KiB)");
    expect(lines).toContain("OVER: node_modules/react/index.js 3.91 KiB (budget 3.00 KiB)");
    expect(lines).toContain("ok: Gzip size");
    expect(badges(await open(test)).at(-1)).toEqual({ label: "2 over budget", tone: "danger" });
    test.set({ budgetTotalKiB: 20, budgetModuleKiB: 9 });
    const nodes = await open(test);
    expect(badges(nodes).at(-1)).toEqual({ label: "within budgets", tone: "success" });
    expect(textOf(nodes, "budget-lines")).toContain(
      "ok: Largest module 3.91 KiB (budget 9.00 KiB)",
    );
  });

  it("follows the settings: units, rows, labels and which lists show", async () => {
    const box = workspace(FILES);
    const test = app(box.dir, box.data);
    await open(test, "baseline");
    test.set({
      units: "decimal",
      topModules: 2,
      topDuplicates: 0,
      topFiles: 0,
      saveLabel: "Keep this build",
    });
    const nodes = await open(test);
    expect(badges(nodes)[1]?.label).toBe("Total 9.00 kB");
    expect(table(nodes, "largest-table")).toHaveLength(2);
    expect(byId(nodes, "duplicates")).toBeUndefined();
    expect(byId(nodes, "files")).toBeUndefined();
    expect(
      nodes.some((node) => node.kind === "button" && node["label"] === "Keep this build"),
    ).toBe(true);
    expect(nodes.some((node) => node.nodeId === "baseline-clear")).toBe(true);
  });

  it("draws the treemap from the settings: size, colours, outlines of grown modules", async () => {
    const box = workspace(FILES);
    const test = app(box.dir, box.data);
    const plain = picture(await open(test));
    expect(plain && has(plain, "#4f9cf9")).toBe(true);
    test.set({ imageWidth: 600, imageHeight: 300, palette: ["#102030", "#405060"] });
    const small = picture(await open(test));
    expect([small?.width, small?.height]).toEqual([600, 300]);
    expect(small && has(small, "#4f9cf9")).toBe(false);
    test.set({});
    await open(test, "baseline");
    box.put({ "meta.json": metafile(900) });
    const grown = picture(await open(test));
    expect(grown && has(grown, "#ff4d4d")).toBe(true);
    test.set({ regressionColor: "#123456" });
    const recoloured = picture(await open(test));
    expect(recoloured && has(recoloured, "#123456") && !has(recoloured, "#ff4d4d")).toBe(true);
    test.set({ image: false });
    const text = await open(test);
    expect(byId(text, "image")).toBeUndefined();
    expect(textOf(text, "groups")).toContain("react");
  });

  it("keeps only the newest pictures in the data folder", async () => {
    const box = workspace(FILES);
    const test = app(box.dir, box.data, { keepImages: 2 });
    for (let at = 0; at < 5; at += 1) await open(test);
    expect(readdirSync(join(box.data, "treemap"))).toHaveLength(2);
  });

  it("clears the baseline and takes a typed source", async () => {
    const box = workspace({
      ...FILES,
      "other/stats.json": {
        assets: [{ name: "x.js", size: 77 }],
        modules: [{ name: "./a.js", size: 70 }],
      },
    });
    const test = app(box.dir, box.data);
    await open(test, "baseline");
    await act(test, "baseline-clear", { kind: "press" });
    let nodes = flat(test.panel()?.root.children);
    expect(byId(nodes, "notice")?.["text"]).toBe("Baseline cleared.");
    expect(nodes.some((node) => node.nodeId === "baseline-clear")).toBe(false);
    await act(test, "source", { kind: "input", text: "other/stats.json" });
    nodes = flat(test.panel()?.root.children);
    expect(badges(nodes)[0]?.label).toBe("webpack");
    await act(test, "source", { kind: "input", text: "nothing.json" });
    expect(str(byId(flat(test.panel()?.root.children), "notice")?.["text"])).toContain(
      "not a file or folder",
    );
    await expect(open(test, "baseline sideways")).rejects.toThrow(/Use \/bundle/u);
  });

  it("falls back to plainer nodes when the client draws no images, tables, code or badges", async () => {
    const box = workspace(FILES);
    const test = app(box.dir, box.data, { budgetTotalKiB: 1 }, NO_DRAWN);
    const nodes = await open(test);
    expect(byId(nodes, "image")).toBeUndefined();
    expect(byId(nodes, "largest-table")).toMatchObject({ kind: "text" });
    expect(byId(nodes, "summary")).toMatchObject({ kind: "text" });
    expect(test.panel()?.requiredInteractions.toSorted()).toEqual([
      "button",
      "group",
      "input",
      "text",
    ]);
    const some = app(box.dir, box.data, null, { ...ALL_DRAWN, table: false });
    expect(byId(await open(some), "largest-table")).toMatchObject({ kind: "code" });
  });

  it("says so when there is no build, and when the report is off", async () => {
    const box = workspace({ "readme.md": "hi\n" });
    const test = app(box.dir, box.data);
    expect(str(byId(await open(test), "notice")?.["text"])).toContain(
      "No bundle stats or build folder found",
    );
    test.set({ enabled: false });
    expect(str(byId(await open(test), "notice")?.["text"])).toContain("turned off");
  });
});
