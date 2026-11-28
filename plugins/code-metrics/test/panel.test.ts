import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { repo } from "./fixture.ts";
import { ALL_DRAWN, app, cleanup, flat, NO_DRAWN, scope, workspace, type Node } from "./helpers.ts";
import { decode } from "./png.ts";

afterEach(cleanup);

type Test = ReturnType<typeof app>;
const open = async (test: Test, words = "") => {
  await test.view.command("occ", scope, words);
  return flat(test.panel()?.root.children);
};
const byId = (nodes: Node[], id: string) => nodes.find((node) => node.nodeId === id);
const rows = (nodes: Node[], id: string) =>
  (byId(nodes, id) as unknown as { rows: string[][] }).rows;
const text = (nodes: Node[], id: string) => (byId(nodes, id) as unknown as { text: string }).text;
const labels = (nodes: Node[]) =>
  nodes.filter((node) => node.kind === "button").map((node) => String(node["label"]));
const picture = (nodes: Node[]) => {
  const path = (byId(nodes, "image") as unknown as { path?: string } | undefined)?.path ?? "";
  return existsSync(path) ? decode(readFileSync(path)) : undefined;
};
const act = (test: Test, nodeId: string, value: object) =>
  test.view.action({ occurrenceId: "occ", scope, nodeId, value } as never);
const pick = async (test: Test, nodeId: string, optionId: string) => {
  await act(test, nodeId, { kind: "choice", optionId });
  return flat(test.panel()?.root.children);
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
const badges = (nodes: Node[]) =>
  (byId(nodes, "summary") as unknown as { items: { label: string; tone: string }[] }).items;

describe("the /metrics panel", () => {
  it("shows the summary, a chart, hotspots, languages and the hottest file's functions", async () => {
    const box = repo();
    const test = app(box.dir, box.data);
    const nodes = await open(test);
    expect(badges(nodes).map((item) => item.label)).toEqual(
      expect.arrayContaining(["4 files", "3 hotspots", "highest complexity 9", "last 90 days"]),
    );
    expect(rows(nodes, "hotspots").map((row) => row[0])).toEqual([
      "src/hot.ts",
      "src/calm.ts",
      "src/busy.ts",
    ]);
    expect(rows(nodes, "hotspots")[0]).toEqual(["src/hot.ts", "9", "3", "5", "27"]);
    expect(rows(nodes, "languages")[0]?.slice(0, 3)).toEqual(["TypeScript", "3", "29"]);
    expect(rows(nodes, "functions")[0]).toEqual(["tangleHot", "1-10", "9"]);
    const image = picture(nodes);
    expect(image?.width).toBe(560);
    expect((byId(nodes, "image") as unknown as { path: string }).path).toContain(
      join(box.data, "charts"),
    );
    expect(test.panel()?.requiredInteractions).toEqual(
      expect.arrayContaining(["image", "table", "badges", "input", "choice", "button"]),
    );
  });

  it("opens the file or a function at its line, copies the path and asks for a refactor", async () => {
    const box = repo();
    const nodes = await open(app(box.dir, box.data));
    const ids = nodes.filter((node) => node.kind === "button").map((node) => node.nodeId);
    expect(ids).toEqual(
      expect.arrayContaining([
        "client:edit:src/hot.ts",
        "client:edit:src/hot.ts:1",
        "client:edit:src/hot.ts:11",
        "client:copy:src/hot.ts",
      ]),
    );
    expect(ids.find((id) => id.startsWith("client:insert:"))).toBe(
      "client:insert:Refactor tangleHot in src/hot.ts (line 1, cyclomatic complexity 9): split it into smaller functions without changing behaviour, and keep the tests passing.",
    );
  });

  it("follows the settings: size, colours, thresholds, labels and row counts change what is drawn", async () => {
    const box = repo();
    const test = app(box.dir, box.data);
    const normal = picture(await open(test));
    expect(normal && has(normal, "#58c08a")).toBe(true);
    expect(badges(await open(test)).find((item) => item.label.startsWith("highest"))?.tone).toBe(
      "success",
    );
    test.set({
      chartWidth: 500,
      warnAt: 5,
      dangerAt: 9,
      dangerColor: "#112233",
      openFunctionLabel: "Jump to {function}:{line}",
      refactorLabel: "Please untangle",
      topRows: 1,
    });
    const nodes = await open(test);
    const wide = picture(nodes);
    expect(wide?.width).toBe(500);
    expect(wide && has(wide, "#112233")).toBe(true);
    expect(badges(nodes).find((item) => item.label.startsWith("highest"))?.tone).toBe("danger");
    expect(labels(nodes)).toEqual(
      expect.arrayContaining(["Jump to tangleHot:1", "Please untangle"]),
    );
    expect(rows(nodes, "hotspots")).toHaveLength(1);
    test.set({ openButtons: 0, complexity: "total", churn: "lines" });
    const plain = await open(test);
    expect(labels(plain).some((label) => label.startsWith("Open tangleHot"))).toBe(false);
    expect(rows(plain, "hotspots")[0]?.[1]).toBe("10");
    test.set({ chart: "languages", image: false });
    const table = await open(test);
    expect(byId(table, "image")).toBeUndefined();
    expect(rows(table, "chart-table")[0]).toEqual(["TypeScript", "29 lines"]);
  });

  it("changes the chart, language, window, file and hotspot from the controls", async () => {
    const box = repo();
    const test = app(box.dir, box.data);
    await open(test);
    let nodes = await pick(test, "chart", "complexity");
    expect(byId(nodes, "chart-group")).toMatchObject({ label: "Complex functions" });
    nodes = await pick(test, "language", "py");
    expect(badges(nodes).map((item) => item.label)).toContain("1 files");
    expect(rows(nodes, "functions")[0]).toEqual(["old", "1-4", "2"]);
    nodes = await pick(test, "language", "all");
    expect(rows(nodes, "hotspots").map((row) => row[0])).not.toContain("lib/old.py");
    nodes = await pick(test, "days", "365");
    expect(rows(nodes, "hotspots").map((row) => row[0])).toContain("lib/old.py");
    await act(test, "file", { kind: "input", text: "calm.ts" });
    nodes = flat(test.panel()?.root.children);
    expect(byId(nodes, "detail")).toMatchObject({ label: "src/calm.ts" });
    await act(test, "file", { kind: "input", text: "calm.zz" });
    nodes = flat(test.panel()?.root.children);
    expect(text(nodes, "notice")).toContain("calm.zz is not measured");
    nodes = await pick(test, "pick", "p1");
    expect(byId(nodes, "detail")?.["label"]).not.toBe("src/hot.ts");
  });

  it("takes /metrics arguments: a file, a language and a window", async () => {
    const box = repo();
    const test = app(box.dir, box.data);
    const nodes = await open(test, "busy.ts lang:ts 365");
    expect(byId(nodes, "detail")).toMatchObject({ label: "src/busy.ts" });
    expect(badges(nodes).map((item) => item.label)).toContain("last 365 days");
    await expect(open(test, "lang:cobol")).rejects.toThrow(/Languages/u);
    await expect(open(test, "9999")).rejects.toThrow(/1 to 3650/u);
  });

  it("falls back to plainer nodes when the client draws no images, tables or badges", async () => {
    const box = repo();
    const test = app(box.dir, box.data, null, NO_DRAWN);
    const nodes = await open(test);
    expect(byId(nodes, "image")).toBeUndefined();
    expect(byId(nodes, "hotspots")).toMatchObject({ kind: "text" });
    expect(byId(nodes, "summary")).toMatchObject({ kind: "text" });
    expect(text(nodes, "hotspots")).toContain("src/hot.ts");
    expect(test.panel()?.requiredInteractions.toSorted()).toEqual([
      "button",
      "choice",
      "group",
      "input",
      "text",
    ]);
    const some = app(box.dir, box.data, null, { ...ALL_DRAWN, image: false });
    expect(byId(await open(some), "chart-table")).toMatchObject({ kind: "table" });
  });

  it("keeps only the newest pictures in the data folder", async () => {
    const box = repo();
    const test = app(box.dir, box.data, { keepImages: 2 });
    for (let at = 0; at < 5; at += 1) await open(test);
    expect(readdirSync(join(box.data, "charts"))).toHaveLength(2);
  });

  it("says so for a workspace without source and when the metrics are off", async () => {
    const box = workspace({ "readme.md": "hi\n" });
    const test = app(box.dir, box.data);
    expect(byId(await open(test), "none")).toBeDefined();
    test.set({ enabled: false });
    expect(text(await open(test), "notice")).toContain("turned off");
  });

  it("ranks by complexity when there is no git history, and warns in the summary", async () => {
    const box = workspace({ "a.py": "def a(x):\n    if x:\n        return 1\n    return 0\n" });
    const nodes = await open(app(box.dir, box.data));
    expect(badges(nodes).find((item) => item.label === "no git history")?.tone).toBe("warning");
    expect(byId(nodes, "hotspots-group")).toMatchObject({ label: "Most complex files" });
    expect(rows(nodes, "hotspots")[0]?.[0]).toBe("a.py");
  });
});
