import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_DRAWN, app, cleanup, flat, NO_DRAWN, scope, workspace, type Node } from "./helpers.ts";
import { decode } from "./png.ts";

afterEach(cleanup);

const REPO = {
  "src/main.ts": 'import "./app";\n',
  "src/app.ts": 'import "./core";\nimport "./cli";\n',
  "src/core.ts": 'import "./util";\nimport "./store";\n',
  "src/store.ts": 'import "./core";\n',
  "src/cli.ts": 'import "./util";\n',
  "src/util.ts": "export {};\n",
  "src/lone.ts": "export {};\n",
};

const open = async (test: ReturnType<typeof app>, words = "") => {
  await test.view.command("occ", scope, words);
  return flat(test.panel()?.root.children);
};
const byId = (nodes: Node[], id: string) => nodes.find((node) => node.nodeId === id);
const picture = (nodes: Node[]) => {
  const path = (byId(nodes, "image") as unknown as { path?: string } | undefined)?.path ?? "";
  return existsSync(path) ? decode(readFileSync(path)) : undefined;
};
const act = (test: ReturnType<typeof app>, nodeId: string, value: object) =>
  test.view.action({ occurrenceId: "occ", scope, nodeId, value } as never);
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

describe("the /imports panel", () => {
  it("draws the busiest file's neighbourhood, what breaks, the busiest table, cycles and orphans", async () => {
    const box = workspace(REPO);
    const test = app(box.dir, box.data);
    const nodes = await open(test);
    expect(byId(nodes, "focus-note")).toMatchObject({
      text: expect.stringContaining("src/core.ts"),
    });
    const image = picture(nodes);
    expect(image?.width).toBeGreaterThan(400);
    expect(
      (byId(nodes, "image") as unknown as { path: string }).path.startsWith(
        join(box.data, "graph"),
      ),
    ).toBe(true);
    const table = byId(nodes, "busiest") as unknown as { rows: string[][] };
    expect(table.rows[0]).toEqual(["src/core.ts", "2", "2"]);
    expect((byId(nodes, "impact-lines") as unknown as { text: string }).text).toContain(
      "src/main.ts",
    );
    expect((byId(nodes, "cycles-lines") as unknown as { text: string }).text).toContain(
      "src/core.ts -> src/store.ts -> src/core.ts",
    );
    expect((byId(nodes, "orphan-lines") as unknown as { text: string }).text).toBe("src/lone.ts");
    expect(test.panel()?.requiredInteractions).toEqual(
      expect.arrayContaining(["image", "table", "code", "badges", "input", "choice"]),
    );
  });

  it("focuses the file typed in /imports or the box, and says when it is not in the graph", async () => {
    const box = workspace(REPO);
    const test = app(box.dir, box.data);
    let nodes = await open(test, "util.ts in 1");
    expect((byId(nodes, "focus-note") as unknown as { text: string }).text).toContain(
      "src/util.ts: 2 files within 1 level",
    );
    await act(test, "file", { kind: "input", text: "store.ts" });
    nodes = flat(test.panel()?.root.children);
    expect((byId(nodes, "focus-note") as unknown as { text: string }).text).toContain(
      "src/store.ts",
    );
    await act(test, "file", { kind: "input", text: "nothing.ts" });
    nodes = flat(test.panel()?.root.children);
    expect((byId(nodes, "notice") as unknown as { text: string }).text).toContain(
      "not in the import graph",
    );
    await expect(open(test, "util.ts 99")).rejects.toThrow(/1 to 6/u);
  });

  it("changes the picture with the direction and depth choices", async () => {
    const box = workspace(REPO);
    const test = app(box.dir, box.data);
    await open(test, "core.ts");
    const both = picture(flat(test.panel()?.root.children));
    await act(test, "direction", { kind: "choice", optionId: "out" });
    const out = picture(flat(test.panel()?.root.children));
    expect(out && both && out.width < both.width).toBe(true);
    await act(test, "direction", { kind: "choice", optionId: "in" });
    await act(test, "depth", { kind: "choice", optionId: "1" });
    const into = picture(flat(test.panel()?.root.children));
    expect(into && out && into.width <= out.width).toBe(true);
  });

  it("follows the settings: column width, colours and the labels change what is drawn", async () => {
    const box = workspace(REPO);
    const test = app(box.dir, box.data);
    const normal = picture(await open(test, "core.ts"));
    expect(normal && has(normal, "#e0a030")).toBe(true);
    test.set({ columnWidth: 310, focusColor: "#112233", impactLabel: "Why it matters" });
    const nodes = await open(test, "core.ts");
    const wide = picture(nodes);
    expect(wide && normal && wide.width - normal.width).toBe(4 * 100);
    expect(wide && has(wide, "#112233")).toBe(true);
    expect(wide && has(wide, "#e0a030")).toBe(false);
    expect(nodes.some((node) => node.kind === "button" && node["label"] === "Why it matters")).toBe(
      true,
    );
    test.set({ cycleRows: 0, orphanRows: 0, topRows: 1 });
    const slim = await open(test, "core.ts");
    expect(byId(slim, "cycles")).toBeUndefined();
    expect(byId(slim, "orphans")).toBeUndefined();
    expect((byId(slim, "busiest") as unknown as { rows: string[][] }).rows).toHaveLength(1);
    test.set({ image: false });
    const plain = await open(test, "core.ts");
    expect(byId(plain, "image")).toBeUndefined();
    expect((byId(plain, "lines") as unknown as { text: string }).text).toContain("Imported by");
  });

  it("keeps only the newest pictures in the data folder", async () => {
    const box = workspace(REPO);
    const test = app(box.dir, box.data, { keepImages: 2 });
    for (let at = 0; at < 5; at += 1) await open(test, "core.ts");
    expect(readdirSync(join(box.data, "graph"))).toHaveLength(2);
  });

  it("falls back to plainer nodes when the client draws no images, tables or code", async () => {
    const box = workspace(REPO);
    const test = app(box.dir, box.data, null, NO_DRAWN);
    const nodes = await open(test, "core.ts");
    expect(byId(nodes, "image")).toBeUndefined();
    expect(byId(nodes, "busiest")).toMatchObject({ kind: "text" });
    expect(byId(nodes, "summary")).toMatchObject({ kind: "text" });
    expect(test.panel()?.requiredInteractions.toSorted()).toEqual([
      "button",
      "choice",
      "group",
      "input",
      "text",
    ]);
    const some = app(box.dir, box.data, null, { ...ALL_DRAWN, table: false });
    expect(byId(await open(some, "core.ts"), "busiest")).toMatchObject({ kind: "code" });
  });

  it("picks a focus from the most imported files", async () => {
    const box = workspace(REPO);
    const test = app(box.dir, box.data);
    await open(test);
    const pick = byId(flat(test.panel()?.root.children), "pick") as unknown as {
      options: { id: string; label: string }[];
    };
    expect(pick.options[1]?.label).toContain("src/util.ts");
    await act(test, "pick", { kind: "choice", optionId: pick.options[1]?.id });
    expect(
      (byId(flat(test.panel()?.root.children), "focus-note") as unknown as { text: string }).text,
    ).toContain("src/util.ts");
  });

  it("says so when the workspace has no source files, and when the graph is off", async () => {
    const box = workspace({ "readme.md": "hi\n" });
    const test = app(box.dir, box.data);
    expect(byId(await open(test), "none")).toBeDefined();
    test.set({ enabled: false });
    expect((byId(await open(test), "notice") as unknown as { text: string }).text).toContain(
      "turned off",
    );
  });
});
