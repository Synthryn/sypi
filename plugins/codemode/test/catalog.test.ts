import { describe, expect, it } from "vitest";
import { inlineCatalog, search, signature, type ToolEntry } from "../src/catalog.ts";
import { checkInput, typeText } from "../src/schema.ts";
import { instructionText, RULES } from "../src/instructions.ts";

const entry = (
  name: string,
  description: string,
  schema: ToolEntry["schema"] = { type: "object", properties: {} },
): ToolEntry => ({ name, description, schema });
const READ = entry("read", "Read a file. More text.", {
  type: "object",
  properties: {
    path: { type: "string", description: "Path of the file" },
    range: {
      type: ["object", "null"],
      properties: { start: { type: "integer" }, end: { type: "integer" } },
      required: ["start"],
    },
  },
  required: ["path"],
});

describe("signatures", () => {
  it("renders JSON Schema as TypeScript-like text", () => {
    expect(signature(READ)).toBe(
      "tools.read(input: { path: string; range?: { start: number; end?: number } | null }): Promise<unknown>",
    );
    expect(typeText({ type: "array", items: { enum: ["a", 1] } })).toBe('("a" | 1)[]');
    expect(
      typeText({ type: "object", properties: { "a-b": { type: "boolean" } }, required: ["a-b"] }),
    ).toBe('{ "a-b": boolean }');
    expect(typeText({ anyOf: [{ type: "string" }, { type: "null" }] })).toBe("string | null");
    expect(typeText({ $ref: "#/x" })).toBe("unknown");
    expect(typeText(undefined)).toBe("unknown");
    expect(signature(entry("odd name", ""))).toContain('tools["odd name"]');
  });
  it("adds property descriptions only when asked", () => {
    expect(signature(READ, true)).toContain("/** Path of the file */ path: string");
    expect(signature(READ)).not.toContain("/**");
  });
});

describe("the inline catalog", () => {
  const many = (group: string, count: number) =>
    Array.from({ length: count }, (_x, i) =>
      entry(`${group}__t${i}`, `Does thing ${i} for ${group}.`, {
        type: "object",
        properties: { q: { type: "string" } },
        required: ["q"],
      }),
    );
  it("lists everything when the budget allows", () => {
    const { text, partial } = inlineCatalog([READ, ...many("gh", 2)], 2000);
    expect(partial).toBe(false);
    expect(text).toContain("// core (1)");
    expect(text).toContain(
      "tools.gh__t1(input: { q: string }): Promise<unknown> // Does thing 1 for gh.",
    );
  });
  it("spends a small budget round-robin so no group hides another, and names the rest", () => {
    const entries = [...many("big", 30), ...many("small", 2), READ];
    const { text, partial } = inlineCatalog(entries, 90);
    expect(partial).toBe(true);
    expect(text).toContain("// big (30)");
    expect(text).toContain("// small (2)");
    expect(text).toContain("tools.read(");
    expect(text).toContain("tools.small__t0(");
    expect(text).toContain("// also: big__");
    expect(text.length).toBeLessThan(90 * 4 * 6);
  });
  it("tells the model about search only when the catalog is partial", () => {
    expect(instructionText([READ], 1000)).not.toContain("$codemode.search");
    const partial = instructionText(many("big", 40), 80);
    expect(partial).toContain("$codemode.search");
    expect(partial.startsWith(RULES)).toBe(true);
    expect(partial.length).toBeLessThanOrEqual(8000);
  });
});

describe("search", () => {
  const entries = [
    READ,
    entry("docs__find", "Find pages in the docs"),
    entry("docs__get", "Get one docs page"),
    entry("web__fetch", "Fetch a URL"),
  ];
  it("finds an exact path, a group and words, in a stable order", () => {
    expect(search(entries, "tools.read", 10, 0).results[0]?.path).toBe("tools.read");
    expect(search(entries, "docs", 10, 0).results.map((r) => r.path)).toEqual([
      "tools.docs__find",
      "tools.docs__get",
    ]);
    expect(search(entries, "fetch a url", 10, 0).results[0]?.path).toBe("tools.web__fetch");
    expect(search(entries, "nothing like it", 10, 0)).toEqual({ total: 0, results: [] });
  });
  it("pages and returns full signatures", () => {
    const page = search(entries, "", 2, 1);
    expect(page.total).toBe(4);
    expect(page.results).toHaveLength(2);
    expect(search(entries, "read", 1, 0).results[0]?.signature).toContain(
      "/** Path of the file */",
    );
  });
});

describe("input checks", () => {
  it("names the first problem", () => {
    const schema = READ.schema;
    expect(checkInput(schema, { path: "a" })).toBeUndefined();
    expect(checkInput(schema, {})).toBe("input.path is required");
    expect(checkInput(schema, { path: 1 })).toBe("input.path must be string");
    expect(checkInput(schema, { path: "a", range: { end: 2 } })).toBe(
      "input.range.start is required",
    );
    expect(
      checkInput({ type: "object", properties: {}, additionalProperties: false }, { x: 1 }),
    ).toBe("input.x is not an accepted property");
    expect(checkInput({ type: "string", enum: ["a"] }, "b")).toContain('one of "a"');
    expect(checkInput({ type: "array", items: { type: "integer" } }, [1, 1.5])).toBe(
      "input[1] must be integer",
    );
    expect(checkInput(undefined, 1)).toBeUndefined();
  });
});
