import { describe, expect, it } from "vitest";
import { callTree, functions, frame, finish, Tree } from "../src/model.ts";

const at = (...names: string[]) => names.map((name) => ({ name, where: "" }));

describe("functions", () => {
  it("counts a recursive function's total once per stack", () => {
    const tree = new Tree();
    tree.add(at("main", "walk", "walk", "walk", "leaf"), 10);
    tree.add(at("main", "walk", "other"), 5);
    const rows = functions(tree.finish("us"));
    expect(rows.find((row) => row.name === "walk")).toMatchObject({ self: 0, total: 15 });
    expect(rows[0]?.name).toBe("leaf");
  });

  it("orders by self value, then total", () => {
    const tree = new Tree();
    tree.add(at("a"), 3);
    tree.add(at("b", "c"), 3);
    expect(functions(tree.finish("us")).map((row) => row.name)).toEqual(["a", "c", "b"]);
  });
});

describe("callTree", () => {
  const limits = { depth: 10, minTenths: 0, lines: 50 };
  const profile = () => {
    const tree = new Tree();
    tree.add(at("main", "run", "work", "hot"), 60);
    tree.add(at("main", "run", "work"), 10);
    tree.add(at("main", "run", "cold"), 20);
    tree.add(at("main", "setup"), 10);
    return tree.finish("us");
  };

  it("indents children sorted by total and shows a frame's own share when it has one", () => {
    expect(callTree(profile(), limits)).toBe(
      [
        "main  100.0%",
        "  run  90.0%",
        "    work  70.0% (self 10.0%)",
        "      hot  60.0%",
        "    cold  20.0%",
        "  setup  10.0%",
      ].join("\n"),
    );
  });

  it("joins a chain of single-child frames with no time of their own on one line", () => {
    const tree = new Tree();
    tree.add(at("a", "b", "c", "d"), 5);
    expect(callTree(tree.finish("us"), limits)).toBe("a > b > c > d  100.0%");
  });

  it("leaves out small frames, and frames below the depth limit, and cuts at the line limit", () => {
    expect(callTree(profile(), { ...limits, minTenths: 150 })).not.toContain("setup");
    expect(callTree(profile(), { ...limits, depth: 2 })).not.toContain("work");
    expect(callTree(profile(), { ...limits, lines: 2 })).toBe("main  100.0%\n  run  90.0%\n...");
  });
});

describe("finish", () => {
  it("rejects a tree with nothing in it", () => {
    expect(() => finish(frame("(root)"), "us")).toThrow("no samples");
  });
});
