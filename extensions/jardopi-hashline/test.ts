import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { lineHash } from "./index.ts";

const FIXTURE = ["const a = 1;", "const b = 2;", "const c = 3;", "const b = 2;", "export {};"].join(
  "\n",
);

describe("jardopi-hashline", () => {
  let h: Harness;
  let file: string;

  beforeEach(async () => {
    h = createHarness();
    file = join(h.cwd, "fixture.ts");
    writeFileSync(file, `${FIXTURE}\n`);
    await h.load(extension);
  });

  it("registers exactly one tool", () => {
    expect([...h.tools.keys()]).toEqual(["edit"]);
  });

  it("lists anchors as hash L# text", async () => {
    const result = await h.callTool("edit", { op: "anchors", path: "fixture.ts" });
    const text = result.content[0]?.text ?? "";
    expect(text).toContain(`${lineHash("const a = 1;")}  L1  const a = 1;`);
    expect(text.split("\n").length).toBe(5);
    expect(result.isError).not.toBe(true);
  });

  it("replaces a line addressed by anchor hash", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: lineHash("const a = 1;"),
      text: "const a = 42;",
    });
    expect(result.isError).not.toBe(true);
    expect(readFileSync(file, "utf8")).toContain("const a = 42;");
    expect(readFileSync(file, "utf8")).not.toContain("const a = 1;");
    // fresh anchors for the touched region come back
    expect(result.content[0]?.text).toContain(lineHash("const a = 42;"));
  });

  it("replaces a multi-line region via endAnchor and by exact text", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;",
      endAnchor: "const c = 3;",
      text: "const merged = 6;",
    });
    expect(result.isError).not.toBe(true);
    const content = readFileSync(file, "utf8");
    expect(content).toBe(["const merged = 6;", "const b = 2;", "export {};", ""].join("\n"));
  });

  it("returns nearest candidates on a stale text anchor, file untouched", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 999;",
      text: "x",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("nearest candidates");
    expect(result.content[0]?.text).toContain("const a = 1;");
    expect(readFileSync(file, "utf8")).toBe(`${FIXTURE}\n`);
  });

  it("tells the agent to refresh on a stale hash anchor", async () => {
    const result = await h.callTool("edit", {
      op: "delete",
      path: "fixture.ts",
      anchor: "deadbeef",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("op:anchors");
  });

  it("requires occurrence for ambiguous anchors, then edits the right one", async () => {
    const ambiguous = await h.callTool("edit", {
      op: "delete",
      path: "fixture.ts",
      anchor: "const b = 2;",
    });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.content[0]?.text).toContain("ambiguous: 2");

    const result = await h.callTool("edit", {
      op: "delete",
      path: "fixture.ts",
      anchor: "const b = 2;",
      occurrence: 2,
    });
    expect(result.isError).not.toBe(true);
    const content = readFileSync(file, "utf8");
    expect(content).toBe(
      ["const a = 1;", "const b = 2;", "const c = 3;", "export {};", ""].join("\n"),
    );
  });

  it("inserts after an anchor and at @start/@end", async () => {
    await h.callTool("edit", {
      op: "insert",
      path: "fixture.ts",
      anchor: "const a = 1;",
      text: "const a2 = 1.5;",
    });
    await h.callTool("edit", {
      op: "insert",
      path: "fixture.ts",
      anchor: "@start",
      text: "// top",
    });
    await h.callTool("edit", {
      op: "insert",
      path: "fixture.ts",
      anchor: "@end",
      text: "// bottom",
    });
    const content = readFileSync(file, "utf8").split("\n");
    expect(content[0]).toBe("// top");
    expect(content[2]).toBe("const a2 = 1.5;");
    expect(content.at(-2)).toBe("// bottom");
  });

  it("binds endAnchor to the nearest match at or after start, no occurrence needed", async () => {
    // "const b = 2;" appears at L2 and L4; starting at L3 the end must resolve
    // to the L4 occurrence, not the earlier L2 one, with no occurrence param.
    const result = await h.callTool("edit", {
      op: "delete",
      path: "fixture.ts",
      anchor: "const c = 3;",
      endAnchor: "const b = 2;",
    });
    expect(result.isError).not.toBe(true);
    const content = readFileSync(file, "utf8");
    expect(content).toBe(["const a = 1;", "const b = 2;", "export {};", ""].join("\n"));
  });

  it("misses an endAnchor that has no match at or after start", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const c = 3;",
      endAnchor: "const a = 1;",
      text: "x",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("end anchor not found at or after");
  });

  it("warns (heuristically) when an edit unbalances a previously-balanced file", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;",
      text: "function f() {",
    });
    // still applied — the warning is a nudge, not an error
    expect(result.isError).not.toBe(true);
    expect(readFileSync(file, "utf8")).toContain("function f() {");
    expect(result.content[0]?.text).toContain("brackets look unbalanced");
  });

  it("does not warn on a balanced edit", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;",
      text: "const a = 100;",
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).not.toContain("brackets look unbalanced");
  });

  it("fails cleanly on unreadable paths and missing params", async () => {
    const missing = await h.callTool("edit", { op: "anchors", path: "nope.ts" });
    expect(missing.isError).toBe(true);
    const noAnchor = await h.callTool("edit", { op: "replace", path: "fixture.ts", text: "x" });
    expect(noAnchor.isError).toBe(true);
    const noText = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;",
    });
    expect(noText.isError).toBe(true);
  });
});
