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
    expect(ambiguous.content[0]?.text).toContain("anchor matches 2 lines");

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
    expect(result.content[0]?.text).toContain("brackets unbalanced after edit");
  });

  it("does not warn on a balanced edit", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;",
      text: "const a = 100;",
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).not.toContain("brackets unbalanced");
  });

  // T-394: the imbalance warning names a signed per-kind delta so a weak model
  // knows exactly what is off, and it never blocks the edit.
  it("reports a signed close-delta and still applies (T-394)", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;",
      text: "}}",
    });
    expect(result.isError).not.toBe(true);
    expect(readFileSync(file, "utf8").split("\n")[0]).toBe("}}");
    expect(result.content[0]?.text).toContain("+2 close }");
    expect(result.content[0]?.text).toContain("verify structure");
  });

  // T-391: an anchor differing only in leading whitespace, when it matches
  // exactly one line, auto-resolves and the receipt discloses the relaxation.
  it("auto-resolves a unique whitespace-relaxed anchor and discloses it (T-391)", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "      const a = 1;",
      text: "const a = 7;",
    });
    expect(result.isError).not.toBe(true);
    expect(readFileSync(file, "utf8")).toContain("const a = 7;");
    expect(result.content[0]?.text).toContain("matched L1 (whitespace relaxed)");
  });

  // T-391: relaxation that is ambiguous (>1 line) never mutates — hard-fail with
  // a candidate table carrying line + hash + snippet.
  it("refuses an ambiguous whitespace-relaxed anchor, file untouched (T-391)", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "   const b = 2;",
      text: "x",
    });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("match ignoring whitespace");
    expect(text).toContain("L2");
    expect(text).toContain("L4");
    expect(text).toContain(lineHash("const b = 2;"));
    expect(readFileSync(file, "utf8")).toBe(`${FIXTURE}\n`);
  });

  // T-391: an exact match still wins outright — relaxation is only a fallback.
  it("keeps exact-match behavior when an exact line exists (T-391)", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;",
      text: "const a = 8;",
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).not.toContain("whitespace relaxed");
  });

  // T-392: an ambiguous anchor with no occurrence hard-fails with a candidate
  // table (line + hash + snippet) and never edits — reproduces the wrong-
  // occurrence corruption from the Jul 24 transcript.
  it("hard-fails an ambiguous anchor with a candidate table, no edit (T-392)", async () => {
    const result = await h.callTool("edit", {
      op: "delete",
      path: "fixture.ts",
      anchor: "const b = 2;",
    });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("anchor matches 2 lines");
    expect(text).toContain("L2");
    expect(text).toContain("L4");
    expect(text).toContain(lineHash("const b = 2;"));
    expect(text).toContain("const b = 2;");
    expect(readFileSync(file, "utf8")).toBe(`${FIXTURE}\n`);
  });

  // T-392: occurrence:N is deterministic top-to-bottom — :1 hits the first
  // match, never a distant one.
  it("resolves occurrence deterministically top-to-bottom (T-392)", async () => {
    const first = await h.callTool("edit", {
      op: "delete",
      path: "fixture.ts",
      anchor: "const b = 2;",
      occurrence: 1,
    });
    expect(first.isError).not.toBe(true);
    // deleting the FIRST occurrence (L2) leaves the L4 one in place
    expect(readFileSync(file, "utf8")).toBe(
      ["const a = 1;", "const c = 3;", "const b = 2;", "export {};", ""].join("\n"),
    );
  });

  // T-393: a range replace with both anchors replaces the FULL inclusive range,
  // leaving no old body behind, and the receipt names both anchor resolutions.
  it("replaces the full startAnchor..endAnchor range and discloses both (T-393)", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;",
      endAnchor: "const c = 3;",
      text: "A\nB",
    });
    expect(result.isError).not.toBe(true);
    // L1-L3 gone (3 lines) -> 2 new lines; the old body must not survive
    expect(readFileSync(file, "utf8")).toBe(
      ["A", "B", "const b = 2;", "export {};", ""].join("\n"),
    );
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("replaced L1-L3");
    expect(text).toContain(`anchor ${lineHash("const a = 1;")}`);
    expect(text).toContain(`endAnchor ${lineHash("const c = 3;")}`);
  });

  // T-393: endAnchor with no match at/after start is a hard error with ZERO
  // mutation — never degrade to a single-line replace.
  it("aborts with zero mutation when endAnchor is unresolvable (T-393)", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const c = 3;",
      endAnchor: "const a = 1;",
      text: "x",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("end anchor not found at or after");
    expect(readFileSync(file, "utf8")).toBe(`${FIXTURE}\n`);
  });

  // T-395: a newline in an anchor is rejected immediately with the range remedy.
  it("rejects a multi-line anchor with a clear range remedy (T-395)", async () => {
    const result = await h.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor: "const a = 1;\nconst b = 2;",
      text: "x",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("anchors are single-line");
    expect(result.content[0]?.text).toContain("endAnchor");
    expect(readFileSync(file, "utf8")).toBe(`${FIXTURE}\n`);
  });

  it("rejects a multi-line endAnchor too (T-395)", async () => {
    const result = await h.callTool("edit", {
      op: "delete",
      path: "fixture.ts",
      anchor: "const a = 1;",
      endAnchor: "const b = 2;\nconst c = 3;",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("anchors are single-line");
    expect(readFileSync(file, "utf8")).toBe(`${FIXTURE}\n`);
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
